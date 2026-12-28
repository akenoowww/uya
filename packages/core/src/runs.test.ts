import { execFileSync } from "node:child_process";
import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ApprovalDecision, ArenaSummary, BoardTask, ExecutionMode, Provider, RpcMethod, RunAttachmentSummary, RunSummary,
} from "@ide/protocol";
import { CapabilityHub } from "./capability-hub";
import { CapabilityMatrixEngine } from "./capability-matrix";
import { CheckpointManager } from "./checkpoints";
import { History } from "./history";
import { MissionCoordinator } from "./missions";
import { AdapterError, type AdapterRequest } from "./provider-adapter";
import { Providers } from "./providers";
import { Runs } from "./runs";
import { startServer } from "./server";
import { createStudioHandlers } from "./studio";
import { SynapseBroker } from "./synapse-broker";
import { runAutopilot } from "./tasks-autopilot";
import { VerifyManager } from "./verify";
import { Workspace } from "./workspace";
import { WorktreeArenaManager } from "./worktrees";

const provider: Provider = {
  id: "fixture", name: "Fixture", kind: "cli", available: true, structured: true, terminal: false,
  supportedModes: ["agent", "read-only", "isolated"], supportsImageInput: true,
};
const textProvider = { ...provider, id: "text", name: "Text only", supportsImageInput: false };
const picture = { name: "example.png", mimeType: "image/png", base64: "aW1hZ2U=", bytes: 5 };
const zipContents = Buffer.from("504b0506" + "00".repeat(18), "hex");

const permissionFixture = {
  title: "List project files", command: "git status", toolKind: "shell" as const, toolName: "Terminal",
  options: [
    { kind: "allow_once" as const, id: "yes", label: "Allow once" },
    { kind: "reject_once" as const, id: "no", label: "Reject" },
  ],
};

test("losing a duplex reply after submission cannot replay the task on a new session or fallback CLI", async () => {
  await withRuns(async ({ directory, workspace, providers, runs, requests }) => {
    const { path } = await workspace.open({ path: directory });
    providers.list = async () => [{ ...provider, supportsPersistentSession: true }, textProvider];
    providers.run = async (request) => {
      requests.push(request);
      if (requests.length === 1) {
        request.output.emit("text", "first reply");
        return { providerSessionId: "thread-first" };
      }
      request.output.submitted!();
      throw new AdapterError("Lost connection after submission");
    };
    const input = { conversationId: "duplex-test", providerId: provider.id, accessMode: "agent" as const, workspacePath: path };
    const first = await runs.startAndWait({ ...input, prompt: "prepare" });
    expect(first.run.providerSessionId).toBe("thread-first");
    const next = await runs.startAndWait({ ...input, prompt: "run this once", mode: "fallback", fallbackIds: [textProvider.id] });
    expect(next.run.status).toBe("failed");
    expect(requests).toHaveLength(2);
    expect(requests[1].providerSessionId).toBe("thread-first");
  });
});

test("approval resolution rejects unsupported scopes and acknowledges exactly one durable event", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    const arrived = Promise.withResolvers<void>();
    let result: ApprovalDecision | undefined;
    providers.run = async (request) => {
      const pending = request.requestApproval!(permissionFixture);
      arrived.resolve();
      result = await pending;
      request.output.emit("text", "ok");
      return {};
    };
    const run = await runs.start({ prompt: "check", providerId: provider.id, accessMode: "agent" });
    await arrived.promise;
    const event = history.events(run.id).find((e) => e.type === "approval_request");
    if (event?.type !== "approval_request") throw new Error("No pending prompt");
    const id = event.request.requestId;
    expect(() => runs.respondApproval("other", id, "allow_once")).toThrow();
    expect(() => runs.respondApproval(run.id, id, "allow_session")).toThrow();
    const ack = runs.respondApproval(run.id, id, "allow_once");
    expect(history.events(run.id).find((item) => item.seq === ack.seq)).toEqual(ack);
    expect(ack).toMatchObject({ type: "approval_resolved", requestId: id, decision: "allow_once" });
    expect(() => runs.respondApproval(run.id, id, "reject")).toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(result).toBe("allow_once");
  });
});

test("remembered choices require the exact pending option and an explicit human answer even under allow-all", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    const arrived = Promise.withResolvers<void>();
    let result: ApprovalDecision | undefined;
    providers.run = async (request) => {
      const pending = request.requestApproval!({ ...permissionFixture, options: [
        { kind: "allow_always", id: "current", label: "Allow in this project" },
        { kind: "allow_always", id: "other", label: "Allow everywhere" },
        { kind: "reject_always", id: "never", label: "Deny in this project" },
      ] });
      arrived.resolve();
      result = await pending;
      request.output.emit("text", "ok");
      return {};
    };
    const run = await runs.start({ prompt: "check", providerId: provider.id, accessMode: "agent", approvalPolicy: "allow-all" });
    await arrived.promise;
    const event = history.events(run.id).find((e) => e.type === "approval_request");
    if (event?.type !== "approval_request") throw new Error("No pending prompt");
    const id = event.request.requestId;
    const choice = { kind: "allow_always", optionId: "current" } as const;
    expect(history.events(run.id).some((e) => e.type === "approval_resolved")).toBe(false);
    expect(() => runs.respondApproval(run.id, id, "allow_once")).toThrow();
    expect(() => runs.respondApproval(run.id, id, { ...choice, optionId: "never" })).toThrow();
    expect(() => runs.respondApproval(run.id, id, choice, "agent")).toThrow();
    expect(() => runs.respondApproval(run.id, id, choice, "policy")).toThrow();
    const ack = runs.respondApproval(run.id, id, choice);
    expect(ack).toMatchObject({ type: "approval_resolved", requestId: id, decision: choice, source: "user" });
    expect(history.events(run.id).find((e) => e.seq === ack.seq)).toEqual(ack);
    await Promise.resolve();
    await Promise.resolve();
    expect(result).toEqual(choice);
  });
});

test("input is independent from access policy, validates answers, and never logs free text replies", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    const arrived = Promise.withResolvers<void>();
    let received: unknown;
    providers.run = async (request) => {
      const pending = request.requestInput!([
        { question: "Style?", options: [{ label: "light" }, { label: "dark" }] },
        { question: "What else?", allowCustom: true },
      ]);
      arrived.resolve();
      received = await pending;
      request.output.emit("text", "done");
      return {};
    };
    const result = runs.startAndWait({ prompt: "check", providerId: provider.id, accessMode: "agent", approvalPolicy: "allow-all" });
    await arrived.promise;
    const id = history.list(10).find((row) => row.status === "running")!.id;
    const req = history.liveDetails(id).inputs[0];
    expect(req.questions).toHaveLength(2);
    expect(() => runs.respondInput("other", req.requestId, null)).toThrow();
    expect(() => runs.respondInput(id, req.requestId, [["light"]])).toThrow();
    expect(() => runs.respondInput(id, req.requestId, [["other"], ["abc"]])).toThrow();
    expect(() => runs.respondInput(id, req.requestId, [["light", "dark"], ["abc"]])).toThrow();
    const values = [["light"], ["custom-answer"]];
    const ack = runs.respondInput(id, req.requestId, values);
    expect(ack).toMatchObject({ type: "input_resolved", answered: true });
    expect(() => runs.respondInput(id, req.requestId, null)).toThrow();
    expect((await result).run.status).toBe("succeeded");
    expect(received).toEqual(values);
    expect(history.liveDetails(id).inputs).toEqual([]);
    expect(JSON.stringify(history.events(id))).not.toContain("custom-answer");
  });
});

test("cancel and provider retraction release pending questions as skipped", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    for (const retract of [true, false]) {
      const prompt = new AbortController();
      const arrived = Promise.withResolvers<void>();
      let reply: unknown;
      providers.run = async (req) => {
        const pending = req.requestInput!([{ question: "Task name?" }], prompt.signal);
        arrived.resolve();
        reply = await pending;
        req.output.emit("text", "done");
        return {};
      };
      const result = runs.startAndWait({ prompt: "plan", providerId: provider.id, accessMode: "read-only", planMode: true });
      await arrived.promise;
      const id = history.list(10).find((row) => row.status === "running")!.id;
      if (retract) prompt.abort();
      else runs.cancel(id);
      await result;
      expect(reply).toBeNull();
      expect(history.liveDetails(id).inputs).toHaveLength(0);
      expect(history.events(id).filter((e) => e.type === "input_resolved")).toHaveLength(1);
    }
  });
});

test("an explicit all policy only approves single-use grants and plan mode clamps access", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    const seen: AdapterRequest[] = [];
    providers.run = async (request) => {
      seen.push(request);
      if (request.requestApproval) await request.requestApproval(permissionFixture);
      request.output.emit("text", "ok");
      return {};
    };
    const input = { prompt: "check", providerId: provider.id, accessMode: "agent" as const, approvalPolicy: "allow-all" as const };
    const { run } = await runs.startAndWait(input);
    const resolved = history.events(run.id).filter((e) => e.type === "approval_resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ decision: "allow_once", source: "policy" });
    await runs.startAndWait({ ...input, planMode: true });
    await runs.startAndWait({ ...input, accessMode: "isolated" });
    expect(seen.map((r) => [r.accessMode, r.approvalPolicy, !!r.requestApproval])).toEqual([
      ["agent", "allow-all", true], ["read-only", undefined, false], ["isolated", undefined, false],
    ]);
    expect(seen[1].prompt).toContain("Plan only");
  });
});

test("agent review is isolated, separately metered, and never grants a persistent permission", async () => {
  await withRuns(async ({ workspace, directory, runs, providers, history }) => {
    await workspace.open({ path: directory });
    providers.list = async () => [{ ...provider, id: "antigravity" }];
    const seen: AdapterRequest[] = [];
    providers.run = async (request) => {
      seen.push(request);
      if (request.accessMode === "isolated") {
        request.output.emit("text", "ALLOW");
        return { inputTokens: 10, outputTokens: 2 };
      }
      const decision = await request.requestApproval!(permissionFixture);
      request.output.emit("text", typeof decision === "string" ? decision : decision.kind);
      return { inputTokens: 15, outputTokens: 4 };
    };
    const { run, text } = await runs.startAndWait({
      prompt: "check status", providerId: "antigravity", accessMode: "agent", approvalPolicy: "auto",
    });
    expect(text).toBe("allow_once");
    expect(run.inputTokens).toBe(25);
    expect(run.outputTokens).toBe(6);
    expect(seen).toHaveLength(2);
    for (const key of ["conversationKey", "messages", "requestApproval", "workspacePath", "workingDirectory", "mcpServers"]) {
      expect(seen[1]).not.toHaveProperty(key);
    }
    expect(history.events(run.id).find((e) => e.type === "approval_resolved")).toMatchObject({ source: "agent" });
  });
});

// Windows may keep a fixture open until the test callback and its spies
// have gone out of scope. A persistent lock must still fail the suite.
const busyFixtures: string[] = [];
const removeFixture = (directory: string) =>
  rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

afterAll(async () => {
  if (!busyFixtures.length) return;
  Bun.gc(true);
  await Promise.all(busyFixtures.map(removeFixture));
});

async function withRuns(check: (fixture: {
  runs: Runs; workspace: Workspace; history: History; arenas: WorktreeArenaManager; providers: Providers;
  enableSynapse: (mcpUrl?: string) => { broker: SynapseBroker; missions: MissionCoordinator };
  directory: string; requests: AdapterRequest[];
}) => Promise<void>, options: { checkpoints?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "uya-runs-fixture-"));
  const history = new History(join(directory, "history"));
  const providers = new Providers(history);
  const workspace = new Workspace({ globalPromptsDir: join(directory, "prompts") });
  const arenas = new WorktreeArenaManager(directory, history);
  const checkpoints = options.checkpoints ? new CheckpointManager(join(directory, "history"), history) : undefined;
  const runs = new Runs(history, providers, workspace, () => {}, checkpoints, arenas);
  const requests: AdapterRequest[] = [];
  providers.list = async () => [provider, textProvider];
  providers.run = async (request) => {
    requests.push(request);
    request.output.emit("text", "Fixture response");
    return {};
  };
  const enableSynapse = (mcpUrl?: string) => {
    const broker = new SynapseBroker();
    const unexpectedStep = async () => { throw new Error("Unexpected mission step."); };
    const missions = new MissionCoordinator(history, {
      recommendSpecialist: () => null, executeAgentStep: unexpectedStep,
      executeCapabilityStep: unexpectedStep, executeVerifyStep: unexpectedStep,
    });
    runs.attachSynapse({
      broker, missions, mcpUrl: () => mcpUrl,
      capabilities: new CapabilityHub(directory, history),
      matrix: new CapabilityMatrixEngine(history),
      verify: new VerifyManager(),
    });
    return { broker, missions };
  };
  try {
    await check({ runs, workspace, history, arenas, providers, directory, requests, enableSynapse });
  } finally {
    await runs.shutdown();
    history.close();
    if (process.platform === "win32") Bun.gc(true);
    try {
      await removeFixture(directory);
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
      busyFixtures.push(directory);
    }
  }
}

test("passes the live CLI default to the adapter and preserves explicit choices and failures", async () => {
  await withRuns(async ({ providers, runs, requests }) => {
    providers.list = async () => [{ ...provider, defaultModel: "live", models: ["live", "other"], unlistedConfiguredModel: "desktop" }];
    const input = { providerId: provider.id, prompt: "Fixture", accessMode: "isolated" as const };
    const auto = await runs.startAndWait(input);
    expect(auto.run.model).toBe("live");
    await runs.startAndWait({ ...input, model: "other" });
    expect(requests.map((req) => req.model)).toEqual(["live", "other"]);
    providers.run = async () => { throw new AdapterError("Unavailable", 1, "model-account"); };
    const failed = await runs.startAndWait(input);
    expect(failed.run).toMatchObject({ status: "failed", errorCode: "model-account", model: "live" });
  });
});

test("explicit search consent lasts for one turn and never applies to other commands", async () => {
  await withRuns(async ({ runs, workspace, directory, history, providers }) => {
    const { path } = await workspace.open({ path: directory });
    const search = { ...permissionFixture, command: "grep -n test .", options: [...permissionFixture.options,
      { kind: "allow_search" as const, id: "yes", label: "search" }] };
    const received: ApprovalDecision[] = [];
    for (let n = 0; n < 2; n++) {
      const ready = Promise.withResolvers<void>();
      const other = Promise.withResolvers<void>();
      let runId = "";
      providers.run = async (request) => {
        const first = request.requestApproval!(search);
        ready.resolve();
        received.push(await first);
        if (!n) received.push(await request.requestApproval!({ ...search, command: "rg next ." }));
        const second = request.requestApproval!(permissionFixture);
        other.resolve();
        received.push(await second);
        return {};
      };
      const run = runs.startAndWait({ providerId: provider.id, prompt: "search", workspacePath: path,
        accessMode: "agent", conversationId: "same-chat" }, undefined, { onStarted: (run) => { runId = run.id; } });
      const requestId = () => history.events(runId).findLast((e) => e.type === "approval_request")!.request.requestId;
      await ready.promise;
      runs.respondApproval(runId, requestId(), n ? "reject" : "allow_search");
      await other.promise;
      expect(() => runs.respondApproval(runId, requestId(), "allow_search")).toThrow();
      runs.respondApproval(runId, requestId(), "reject");
      await run;
    }
    expect(received).toEqual(["allow_search", "allow_once", "reject", "reject", "reject"]);
  });
});

test("reopening history corrects legacy Antigravity tool results without editing the original events", async () => {
  await withRuns(async ({ runs, history }) => {
    const { run } = await runs.startAndWait({ providerId: provider.id, prompt: "archived" });
    const emitted = history.append(run.id, { type: "tool", text: "Grep", meta: {
      name: "run_command", kind: "shell", status: "done",
      output: "partial output\nCommand exited with code 2.\nThere were sandbox errors.",
    } });
    history.append(run.id, { type: "tool", text: "Search", meta: {
      name: "search", kind: "search", status: "error", output: '{"output":""}',
    } });
    const saved = history.get(run.id)!.events.slice(-2);
    expect(saved[0]).toMatchObject({ meta: { status: "error", output: expect.stringContaining("sandbox errors") } });
    expect(saved[1]).toMatchObject({ meta: { status: "error", output: expect.stringContaining("не передал причину") } });
    expect(emitted).toMatchObject({ meta: { status: "done" } });
  });
});

test("live input is journaled only for its active run without starting another request", async () => {
  await withRuns(async ({ runs, providers, history, requests }) => {
    let received = "";
    const ready = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    providers.run = async (request) => {
      requests.push(request);
      request.output.setSteering?.((text) => { received = text; done.resolve(); });
      ready.resolve();
      await done.promise;
      request.output.emit("text", "revised");
      return {};
    };
    let id = "";
    const result = runs.startAndWait({ providerId: provider.id, prompt: "start" }, undefined,
      { onStarted: (run) => { id = run.id; } });
    await ready.promise;
    expect(() => runs.steer("wrong", "lost")).toThrow();
    expect(() => runs.steer(id, "lost", true)).toThrow();
    runs.steer(id, "change");
    const { run } = await result;
    expect(received).toBe("change");
    expect(history.get(run.id)?.events.filter((e) => e.type === "steer")).toMatchObject([{ text: "change" }]);
    expect(requests).toHaveLength(1);
    expect(() => runs.steer(run.id, "late")).toThrow();
  });
});

test("one-way providers only interrupt after an explicit continuation and preserve partial context", async () => {
  await withRuns(async ({ runs, providers, history, requests }) => {
    providers.list = async () => [{ ...provider, id: "gemini" }];
    const ready = Promise.withResolvers<void>();
    providers.run = async (request) => {
      requests.push(request);
      if (requests.length === 1) {
        request.output.emit("text", "partial");
        ready.resolve();
        await new Promise((resolve) => request.signal.addEventListener("abort", resolve, { once: true }));
        request.signal.throwIfAborted();
      }
      request.output.emit("text", "updated");
      return {};
    };
    let id = "";
    const result = runs.startAndWait({ providerId: "gemini", prompt: "original" }, undefined, { onStarted: (run) => { id = run.id; } });
    await ready.promise;
    expect(() => runs.steer(id, "no restart")).toThrow();
    runs.steer(id, "change course", true);
    const { run } = await result;
    expect(run.status).toBe("succeeded");
    expect(history.get(id)?.events.filter((e) => e.type === "steer")).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1].messages).toMatchObject([
      { role: "user", content: expect.stringContaining("original") },
      { role: "assistant", content: "partial" },
      { role: "user", content: expect.stringContaining("change course") },
    ]);
  });
});

test("a search in agent mode never claims another process's changes", async () => {
  await withRuns(async ({ directory, workspace, runs, providers, history }) => {
    const root = join(directory, "project");
    await mkdir(root);
    const { path } = await workspace.open({ path: root });
    providers.run = async ({ output }) => {
      await writeFile(join(root, "MarkdownView.tsx"), "parallel edit");
      output.emit("tool", "grep", { name: "grep", kind: "search", status: "done", path: "MarkdownView.tsx" });
      output.emit("tool", "edit", { name: "edit", kind: "edit", status: "error", path: "MarkdownView.tsx" });
      output.emit("text", "Found tests");
      return {};
    };
    const { run } = await runs.startAndWait({ workspacePath: path, providerId: provider.id, prompt: "Find tests", accessMode: "agent" });
    expect(run.changedFiles).toEqual([]);
    const checkpoints = new CheckpointManager(join(directory, "history"), history);
    expect((await checkpoints.restore(run.checkpointId!, path)).removedFiles).toEqual([]);
    expect(await readFile(join(root, "MarkdownView.tsx"), "utf8")).toBe("parallel edit");
  }, { checkpoints: true });
});

test("a failed run reports only its own file changes and keeps the same list in history", async () => {
  await withRuns(async ({ history, directory, workspace, runs, providers }) => {
    const root = join(directory, "project");
    await mkdir(root);
    await writeFile(join(root, "dirty.txt"), "already edited");
    const { path } = await workspace.open({ path: root });
    const input = { workspacePath: path, providerId: provider.id, prompt: "Check", accessMode: "agent" as const };
    providers.run = async () => { throw new AdapterError("Model unavailable"); };
    const failed = await runs.startAndWait(input);
    expect(failed.run).toMatchObject({ status: "failed", changedFiles: [] });
    providers.run = async ({ output }) => {
      await writeFile(join(root, "partial.txt"), "partial edit");
      output.emit("tool", "write", { name: "write", kind: "write", status: "done", path: "partial.txt" });
      throw new AdapterError("CLI stopped");
    };
    const partial = await runs.startAndWait(input);
    expect(partial.run).toMatchObject({ status: "failed", changedFiles: [{ path: "partial.txt", status: "added" }] });
    await writeFile(join(root, "newer.txt"), "later edit");
    expect(history.get(failed.run.id)?.run.changedFiles).toEqual([]);
    expect(history.get(partial.run.id)?.run.changedFiles).toEqual(partial.run.changedFiles);
  }, { checkpoints: true });
});

test("project memory respects the workspace, explicit opt-out, isolated providers and fallback routes", async () => {
  await withRuns(async ({ history, directory, workspace, runs, providers, requests }) => {
    const { path } = await workspace.open({ path: directory });
    const api = createStudioHandlers(history, (root) => root);
    api["memory.save"]({
      workspacePath: path, revision: 0, share: true,
      notes: { architecture: "scope-specific-reference", pitfalls: "", conventions: "", focus: "" },
    });
    const input = { workspacePath: path, providerId: provider.id, prompt: "Check", accessMode: "read-only" as const };
    await runs.startAndWait(input);
    await runs.startAndWait({ ...input, accessMode: "isolated" });
    await runs.startAndWait({ ...input, includeProjectRules: false });
    providers.list = async () => [provider, { ...textProvider, supportedModes: ["isolated"] }];
    await runs.startAndWait({ ...input, mode: "fallback", fallbackIds: [textProvider.id] });
    await runs.startAndWait({ ...input, providerId: textProvider.id });
    expect(requests.map(({ prompt }) => prompt.includes("scope-specific-reference"))).toEqual([true, false, false, false, false]);
  });
});

function action(tool: string, args: Record<string, unknown>): string {
  return "```uya-action\n" + JSON.stringify({ tool, arguments: args }) + "\n```";
}

function toolReply(requests: readonly AdapterRequest[], label: string): unknown {
  const prefix = `${label}: `;
  const line = requests.find(({ prompt }) => prompt.startsWith("Subagent / tool replies"))?.prompt
    .split("\n").find((text) => text.startsWith(prefix));
  if (!line) throw new Error(`Missing ${label} reply in the synthesis prompt.`);
  return JSON.parse(line.slice(prefix.length));
}

function fixtureArena(workspacePath: string, worktreePath: string): ArenaSummary {
  return {
    id: "fixture-arena", workspacePath, baseBranch: "main", baseCommit: "fixture", prompt: "check",
    status: "active", createdAt: 1,
    slots: [{
      id: "slot", arenaId: "fixture-arena", paneId: "pane", providerId: provider.id, providerName: provider.name,
      branch: "fixture/slot", worktreePath, status: "ready", filesChanged: 0, additions: 0, deletions: 0, files: [],
    }],
  };
}

test("attachment-only runs display an empty prompt and send context and a usable prompt to the provider", async () => {
  await withRuns(async ({ runs, workspace, history, requests, directory }) => {
    const root = join(directory, "project");
    await mkdir(join(root, "nested"), { recursive: true });
    await writeFile(join(root, "nested", "notes.txt"), "Project file");
    await writeFile(join(root, "selection.txt"), "Selected text");
    const { path } = await workspace.open({ path: root });
    const { revision } = await workspace.read({ path: "selection.txt" });
    const conversationId = "attachment-thread";
    const { run } = await runs.startAndWait({
      workspacePath: path, conversationId, prompt: "", contextPaths: ["nested/notes.txt"],
      attachments: [{ path: "notes.txt", text: "Extra context" }], mediaAttachments: [picture],
      selection: { path: "selection.txt", text: "Selected", revision },
    });
    expect(run).toMatchObject({ status: "succeeded", prompt: "" });
    expect(run.attachments).toEqual([
      { name: "notes.txt", path: "nested/notes.txt", kind: "file", bytes: 12 },
      { name: "notes.txt", kind: "context", bytes: 13 },
      { name: "example.png", kind: "image", mimeType: "image/png", bytes: 5 },
      { name: "selection.txt", kind: "context", bytes: 8 },
    ]);
    expect(history.get(run.id)?.run).toEqual(run);
    expect(requests[0].prompt).toStartWith("Analyze the attached files.");
    for (const text of ["Project file", "Extra context", "Selected"]) expect(requests[0].prompt).toContain(text);
    expect(requests[0].mediaAttachments).toEqual([picture]);
    await runs.startAndWait({ workspacePath: path, conversationId, prompt: "Follow up" });
    expect(requests[1].mediaAttachments).toBeUndefined();
    expect(requests[1].messages?.[0]).toMatchObject({ role: "user", content: expect.stringContaining("example.png") });
  });
});

test("local file attachments reach the provider and history by path on the submitted turn", async () => {
  await withRuns(async ({ runs, workspace, history, requests, directory }) => {
    const root = join(directory, "project");
    await mkdir(root);
    const { path: workspacePath } = await workspace.open({ path: root });
    const archivePath = join(await realpath(directory), "frontend-kit.zip");
    await writeFile(archivePath, zipContents);
    const archive = { name: "frontend-kit.zip", path: archivePath, bytes: zipContents.length, mimeType: "application/zip" };
    const log = { name: "notes.log", path: join(workspacePath, "notes.log"), bytes: 5 * 1024 * 1024 };
    await writeFile(log.path, "Synthetic log contents");
    await truncate(log.path, log.bytes);
    const conversationId = "file-attachment-thread";
    const { run } = await runs.startAndWait({
      workspacePath, conversationId, accessMode: "read-only", prompt: "", fileAttachments: [archive, log],
    });
    const summaries: RunAttachmentSummary[] = [{ ...archive, kind: "file" }, { ...log, kind: "file" }];
    expect(run).toMatchObject({ status: "succeeded", prompt: "", attachments: summaries });
    expect(history.get(run.id)?.run.attachments).toEqual(summaries);
    expect(history.conversations(10)[0].title).toBe(archive.name);
    expect(history.forkConversation(conversationId, workspacePath).runs[0].run.attachments).toEqual(summaries);
    const [request] = requests;
    expect(request.fileAttachments).toEqual([archive, log]);
    expect(request.prompt).toStartWith("Analyze the attached files.\n\n<attached_files>\n");
    expect(request.prompt).toContain(JSON.stringify({ name: archive.name, path: archive.path, size: "22 B" }));
    expect(request.prompt).toContain(JSON.stringify({ name: log.name, path: log.path, size: "5 MiB" }));
    expect(request.prompt).toEndWith("</attached_files>");
    expect(request.prompt).not.toContain("Synthetic log contents");
    await runs.startAndWait({ workspacePath, conversationId, prompt: "Follow up" });
    expect(requests[1].fileAttachments).toBeUndefined();
    expect(requests[1].messages?.[0]).toMatchObject({ role: "user", content: expect.stringContaining(archive.name) });
  });
});

test.each(["fallback", "rule"] as const)("media uses a compatible fallback on a %s route", async (mode) => {
  await withRuns(async ({ runs, history, requests }) => {
    if (mode === "rule") history.setRules([{ providerId: textProvider.id, tag: "image" }]);
    const { run } = await runs.startAndWait({
      mode, providerId: mode === "rule" ? provider.id : textProvider.id,
      fallbackIds: [provider.id], model: "primary-model", tags: ["image"],
      prompt: "Inspect the image", mediaAttachments: [picture],
    });
    expect(run).toMatchObject({ status: "succeeded", providerId: provider.id });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ provider: { id: provider.id }, mediaAttachments: [picture] });
    expect(requests[0].model).toBeUndefined();
  });
});

test("isolated Gemini CLI media is rejected up front or routed to an eligible fallback", async () => {
  await withRuns(async ({ runs, providers, requests }) => {
    providers.list = async () => [{ ...provider, id: "gemini", name: "Gemini CLI" }, provider];
    const input = { providerId: "gemini", prompt: "Inspect the image", mediaAttachments: [picture] };
    await expect(runs.start(input)).rejects.toMatchObject({ code: -32602, message: expect.stringContaining("needs file reading") });
    expect(requests).toHaveLength(0);
    const fallback = await runs.startAndWait({ ...input, mode: "fallback", fallbackIds: [provider.id] });
    expect(fallback.run).toMatchObject({ status: "succeeded", providerId: provider.id });
    const gemini = await runs.startAndWait({ ...input, accessMode: "read-only" });
    expect(gemini.run).toMatchObject({ status: "succeeded", providerId: "gemini" });
    expect(requests.map((request) => request.provider.id)).toEqual([provider.id, "gemini"]);
  });
});

test("runs reject incompatible media before invoking a provider", async () => {
  await withRuns(async ({ runs, requests }) => {
    await expect(runs.start({ providerId: "text", prompt: "", mediaAttachments: [picture] }))
      .rejects.toThrow(/Text only does not support image attachments/);
    const pdf = { ...picture, name: "report.pdf", mimeType: "application/pdf", base64: "JVBERi0=" };
    await expect(runs.start({ providerId: provider.id, prompt: "", mediaAttachments: [pdf] }))
      .rejects.toThrow(/Fixture does not support PDF attachments/);
    expect(requests).toEqual([]);
  });
});

test("Arena honors explicit read-only and isolated permissions and defaults to agent", async () => {
  await withRuns(async ({ runs, workspace, history, arenas, directory, requests }) => {
    const { path } = await workspace.open({ path: directory });
    const worktreePath = join(path, "fixture-worktree");
    const arena = fixtureArena(path, worktreePath);
    history.saveArena(arena);
    const modes: (ExecutionMode | undefined)[] = ["read-only", "isolated", "agent", undefined];
    for (const accessMode of modes) {
      const { run } = await runs.startAndWait({
        workspacePath: path, arenaId: arena.id, arenaSlotId: "slot", prompt: "check", accessMode,
      });
      const mode = accessMode ?? "agent";
      expect(run).toMatchObject({ accessMode: mode, status: "succeeded" });
      // This fixture has no real Git checkout. A failed diff inspection must release the slot.
      expect((await arenas.get(arena.id, false)).slots[0].status).toBe("failed");
      const request = requests.at(-1)!;
      expect(request.accessMode).toBe(mode);
      expect(request.workingDirectory).toBe(mode === "isolated" ? undefined : worktreePath);
      expect(typeof request.requestApproval === "function").toBe(mode === "agent");
    }
  });
});

test("an isolated Arena reviewer receives the selected slot map instead of unrelated workspace filenames", async () => {
  await withRuns(async ({ runs, providers, workspace, history, arenas, directory, requests }) => {
    const project = join(directory, "project");
    const worktreePath = join(directory, "worktree");
    await Promise.all([mkdir(project), mkdir(worktreePath)]);
    await writeFile(join(project, "only-main.ts"), "main");
    await writeFile(join(worktreePath, "only-slot.ts"), "slot");
    const { path } = await workspace.open({ path: project });
    const arena = fixtureArena(path, worktreePath);
    history.saveArena(arena);
    arenas.refreshSlot = async () => arena;
    providers.list = async () => [{ ...textProvider, supportedModes: ["isolated"] }];
    const { run } = await runs.startAndWait({
      workspacePath: path, arenaId: arena.id, arenaSlotId: "slot", prompt: "review", accessMode: "read-only",
    });
    expect(run.status).toBe("succeeded");
    expect(requests[0].prompt).toContain("only-slot.ts");
    expect(requests[0].prompt).not.toContain("only-main.ts");
  });
});

async function arenaProject(workspace: Workspace, directory: string) {
  const root = join(directory, "project");
  await mkdir(root);
  const { path } = await workspace.open({ path: root });
  await writeFile(join(path, "notes.txt"), "Live project");
  for (const args of [["init"], ["add", "--", "notes.txt"], ["commit", "-m", "Fixture snapshot"]]) {
    execFileSync("git", ["-c", `core.hooksPath=${devNull}`, "-c", "user.name=Fixture", "-c", "user.email=test@example.test", ...args], {
      cwd: path, stdio: "ignore",
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(directory, "empty.gitconfig") },
    });
  }
  return path;
}

test("Studio keeps the actual Arena author across planning, review and a real worktree check", async () => {
  await withRuns(async ({ runs, providers, workspace, history, arenas, directory, requests }) => {
    const path = await arenaProject(workspace, directory);
    const arena = await arenas.create(path, {
      prompt: "Edit notes", includeDirty: false,
      slots: [
        { paneId: "lead", providerId: provider.id, providerName: provider.name },
        { paneId: "other", providerId: textProvider.id, providerName: textProvider.name },
      ],
    });
    const { id: slotId, worktreePath } = arena.slots[0];
    arenas.recordVerify(arena.id, slotId, { command: "old", status: "passed" });
    const verify = new VerifyManager();
    const card: BoardTask = {
      id: "task", revision: 1, updatedAt: Date.now(), title: "Edit notes", description: "", dependsOn: [],
      workflow: { providerId: textProvider.id, reviewerId: provider.id, plan: true, mode: "agent", minutes: 1,
        maxRepairs: 0, verifyCommand: "echo checked > check.txt", model: "new-model" },
      column: "doing", outcome: "running", steps: [], arena: { arenaId: arena.id, arenaSlotId: slotId },
    };
    const verificationAtStart: (string | undefined)[] = [];
    providers.run = async (request) => {
      requests.push(request);
      verificationAtStart.push(history.getArena(arena.id)?.slots[0].verify?.status);
      if (request.accessMode === "agent") await writeFile(join(request.workingDirectory!, "notes.txt"), "Studio edit");
      request.output.emit("text", request.provider.id === provider.id ? "PASS\nReviewed" : "Notes");
      return {};
    };
    try {
      await runAutopilot({ runs, providers, arenas, verify, requireRoot: () => path }, path, card, new AbortController(), () => {});
      expect(card.outcome).toBe("ready");
      expect(card.steps.map((s) => s.phase)).toEqual(["plan", "execute", "review", "verify"]);
      expect(verificationAtStart).toEqual(["passed", undefined, undefined]);
      expect(requests.every((r) => r.workingDirectory === worktreePath)).toBeTrue();
      expect(requests.at(-1)!.prompt).toContain("+Studio edit");
      expect(history.getArena(arena.id)?.slots[0]).toMatchObject({
        providerId: textProvider.id, providerName: textProvider.name, model: "new-model",
        runId: card.steps[1].runId, status: "succeeded", verify: { command: card.workflow.verifyCommand, status: "passed" },
      });
      expect((await readFile(join(worktreePath, "check.txt"), "utf8")).trim()).toBe("checked");
      expect(await readFile(join(path, "notes.txt"), "utf8")).toBe("Live project");
      await arenas.discard(arena.id);
    } finally {
      await verify.shutdown();
    }
  });
}, 15_000);

test("Arena subagents and reviewers use the lead worktree while the lead owns its lock", async () => {
  await withRuns(async ({ runs, providers, workspace, history, arenas, directory, requests, enableSynapse }) => {
    const { missions } = enableSynapse();
    const path = await arenaProject(workspace, directory);
    const arena = await arenas.create(path, {
      prompt: "Delegate worktree edits", includeDirty: false,
      slots: [
        { paneId: "lead", providerId: provider.id, providerName: provider.name },
        { paneId: "other", providerId: textProvider.id, providerName: textProvider.name },
      ],
    });
    const { id: arenaSlotId, worktreePath } = arena.slots[0];
    await writeFile(join(worktreePath, "notes.txt"), "Worktree context");
    const childStarted = Promise.withResolvers<AdapterRequest>();
    const finishChild = Promise.withResolvers<void>();
    providers.run = async (request) => {
      requests.push(request);
      if (request.prompt.endsWith(arena.prompt)) {
        request.output.emit("text", [
          action("uya_consult_specialist", {
            providerId: textProvider.id, domain: "code", task: "Edit notes", attachPaths: ["notes.txt"], accessMode: "agent",
          }),
          action("uya_red_team", { subject: "Review arena notes" }),
        ].join("\n"));
      } else if (request.provider.id === textProvider.id && request.accessMode === "agent") {
        childStarted.resolve(request);
        await finishChild.promise;
        await writeFile(join(request.workingDirectory!, "notes.txt"), "Edited by the specialist");
        request.output.emit("text", "Edited notes");
      } else {
        request.output.emit("text", "Fixture response");
      }
      return {};
    };
    const lead = runs.startAndWait({
      workspacePath: path, arenaId: arena.id, arenaSlotId, prompt: arena.prompt, teamProviderIds: [textProvider.id],
    });
    try {
      const child = await Promise.race([
        childStarted.promise, lead.then(() => { throw new Error("Arena lead finished before delegation."); }),
      ]);
      expect(child.workingDirectory).toBe(worktreePath);
      expect(child.prompt).toContain("Worktree context");
      expect(child.prompt).not.toContain("Live project");
      const during = history.getArena(arena.id)?.slots[0];
      const childRun = history.list(10).find((run) => run.originActor?.kind === "consult");
      expect(during).toMatchObject({ status: "running" });
      expect(during?.runId).not.toBe(childRun?.id);
      expect(childRun).toMatchObject({ arenaId: arena.id, arenaSlotId });

      let acquired = false;
      const contender = missions.workspaceLock.acquire(worktreePath).then((release) => {
        acquired = true;
        release();
      });
      await Promise.resolve();
      expect(acquired).toBe(false);
      finishChild.resolve();
      const { run } = await lead;
      await contender;
      expect(run.status).toBe("succeeded");
      expect(history.getArena(arena.id)?.slots[0]).toMatchObject({ runId: run.id, status: "succeeded" });
      expect(history.list(10).find((item) => item.originActor?.kind === "red_team")).toMatchObject({ arenaId: arena.id, arenaSlotId });
      expect(requests.find((item) => item.prompt.startsWith("Adversarial Red Team Review"))).toMatchObject({
        accessMode: "read-only", workingDirectory: worktreePath,
      });
      expect(await readFile(join(worktreePath, "notes.txt"), "utf8")).toBe("Edited by the specialist");
      expect(await readFile(join(path, "notes.txt"), "utf8")).toBe("Live project");
    } finally {
      finishChild.resolve();
    }
  });
});

test("team MCP yields two sequential launch calls immediately and resumes the lead on each completion", async () => {
  await withRuns(async ({ runs, providers, workspace, directory, history, enableSynapse }) => {
    const { path } = await workspace.open({ path: directory });
    const endpoint = "http://127.0.0.1:28193/mcp";
    const { broker } = enableSynapse(endpoint);
    const register = broker.registerSession.bind(broker);
    let invoke!: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    spyOn(broker, "registerSession").mockImplementation((ctx) => {
      const session = register(ctx);
      if (!ctx.depth) invoke = async (name, args) => {
        const res = await broker.handleHttp(new Request(endpoint, {
          method: "POST", headers: { "X-Uya-Mcp-Token": session.token },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        }));
        const data = await res.json() as { result: { content: Array<{ text: string }>; isError?: boolean } };
        if (data.result.isError) throw new Error(data.result.content[0].text);
        return JSON.parse(data.result.content[0].text);
      };
      return session;
    });
    providers.list = async () => [{ ...provider, supportsMcp: true, supportsPersistentSession: true }, textProvider];
    const started = Promise.withResolvers<void>();
    const yielded = Promise.withResolvers<void>();
    const left = Promise.withResolvers<void>();
    const right = Promise.withResolvers<void>();
    const leadPrompts: string[] = [];
    const children: AdapterRequest[] = [];
    const forwarded: string[] = [];
    const receipts: unknown[] = [];
    let runId = "";
    providers.run = async (request) => {
      if (request.provider.id === textProvider.id) {
        children.push(request);
        request.output.setSteering?.((text) => forwarded.push(text));
        if (children.length === 2) started.resolve();
        const first = request.prompt.endsWith("architecture");
        await (first ? left : right).promise;
        request.output.emit("text", first ? "architecture result" : "frontend result");
        return {};
      }
      leadPrompts.push(request.prompt);
      if (leadPrompts.length === 1) {
        for (const task of ["architecture", "frontend"]) {
          receipts.push(await invoke("uya_consult_specialist", { domain: "code", providerId: textProvider.id,
            task, title: task, subagentId: task }));
        }
        await started.promise;
        receipts.push(await invoke("uya_subagents", { action: "list" }));
        receipts.push(await invoke("uya_subagents", { action: "send", subagentId: "frontend", message: "Check menus" }));
        request.output.emit("text", "Independent lead work");
        yielded.resolve();
      } else if (leadPrompts.length === 2) {
        request.output.emit("text", "First result processed");
        right.resolve();
      } else request.output.emit("text", "Final synthesis");
      return { providerSessionId: "team-turn", inputTokens: 5, outputTokens: 2 };
    };
    const result = runs.startAndWait({ workspacePath: path, conversationId: "team-mcp", providerId: provider.id,
      prompt: "Review this project", accessMode: "agent", orchestratorMode: "team", teamProviderIds: [textProvider.id] },
      undefined, { onStarted: (run) => { runId = run.id; } });
    try {
      await Promise.race([yielded.promise, result.then(() => { throw new Error("lead ended too early"); }),
        Bun.sleep(1800).then(() => { throw new Error("second specialist was blocked"); })]);
      expect(history.events(runId).find((event) => event.type === "text")).toMatchObject({ text: "Independent lead work" });
      expect(history.summary(runId)?.status).toBe("running");
      expect(receipts).toMatchObject([
        { subagentId: "architecture" }, { subagentId: "frontend" },
        { agents: [{ status: "running" }, { status: "running" }] }, { delivery: "live" },
      ]);
      expect(forwarded).toEqual(["Check menus"]);
      expect(children.map((r) => r.accessMode)).toEqual(["read-only", "read-only"]);
      expect(new Set(children.map((r) => r.conversationKey)).size).toBe(2);
      expect(history.events(runId).filter((e) => e.type === "synapse_call" && e.call.childRunId && e.call.status === "running")).toHaveLength(2);
      left.resolve();
      const finished = await result;
      expect(finished.run).toMatchObject({ status: "succeeded", inputTokens: 15, outputTokens: 6 });
      expect(leadPrompts[1]).toContain("architecture result");
      expect(leadPrompts[1]).not.toContain("frontend result");
      expect(leadPrompts[2]).toContain("frontend result");
      expect(leadPrompts[2]).not.toContain("architecture result");
      expect(finished.text).toContain("Final synthesis");
      const events = history.events(runId);
      expect(events.filter((e) => e.type === "synapse_call" && e.call.status === "done")).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "status", run: { status: "succeeded" } });
    } finally {
      left.resolve();
      right.resolve();
    }
  });
});

test("a team lead can stop one running specialist and continue a different one in its own context", async () => {
  await withRuns(async ({ runs, providers, history, enableSynapse }) => {
    enableSynapse();
    const allStarted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const children: AdapterRequest[] = [];
    const prompts: string[] = [];
    providers.run = async (request) => {
      if (request.provider.id === textProvider.id) {
        children.push(request);
        if (children.length === 2) allStarted.resolve();
        if (request.prompt.endsWith("cancel-me")) {
          await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
          request.signal.throwIfAborted();
        } else {
          await release.promise;
          request.output.emit("text", request.prompt.endsWith("follow-up") ? "second pass" : "first pass");
        }
      } else {
        prompts.push(request.prompt);
        if (prompts.length === 1) {
          request.output.emit("text", ["keep", "cancel-me"].map((task) => action("uya_consult_specialist",
            { domain: "code", task, subagentId: task, providerId: textProvider.id })).join("\n"));
        } else if (prompts.length === 2) {
          await allStarted.promise;
          request.output.emit("text", [
            action("uya_subagents", { action: "cancel", subagentId: "cancel-me" }),
            action("uya_subagents", { action: "send", subagentId: "keep", message: "follow-up" }),
          ].join("\n"));
        } else {
          release.resolve();
          request.output.emit("text", "summary");
        }
      }
      return {};
    };
    const { run } = await runs.startAndWait({ providerId: provider.id, prompt: "check", accessMode: "isolated",
      synapseEnabled: true, orchestratorMode: "team" }, AbortSignal.timeout(3000));
    expect(run.status).toBe("succeeded");
    expect(children).toHaveLength(3);
    expect(children[2].messages).toMatchObject([{ role: "user" }, { role: "assistant", content: "first pass" }, { role: "user" }]);
    expect(prompts.some((p) => p.includes("second pass"))).toBe(true);
    expect(history.events(run.id)).toContainEqual(expect.objectContaining({ type: "synapse_call",
      call: expect.objectContaining({ subagentId: "cancel-me", cancelled: true, status: "error" }) }));
  });
});

test("cancelling the orchestrator stops readers, pending approvals and queued writers before releasing the lock", async () => {
  await withRuns(async ({ runs, workspace, directory, providers, history, enableSynapse }) => {
    const { missions } = enableSynapse();
    const { path } = await workspace.open({ path: directory });
    const started = Promise.withResolvers<void>();
    const children: string[] = [];
    let calls = 0;
    providers.run = async (request) => {
      if (request.provider.id === textProvider.id) {
        children.push(request.prompt.split("\n\n").at(-1)!);
        if (children.length === 2) started.resolve();
        if (request.requestApproval) await request.requestApproval(permissionFixture);
        else await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
        request.signal.throwIfAborted();
        return {};
      }
      if (++calls === 1) {
        request.output.emit("text", ["write-one", "write-two", "read"].map((task) => action("uya_consult_specialist", {
          task, title: task, providerId: textProvider.id, domain: "code", accessMode: task === "read" ? "read-only" : "agent",
        })).join("\n"));
      } else request.output.emit("text", "I can work while they run.");
      return {};
    };
    let id = "";
    const completed = runs.startAndWait({ prompt: "parallel", workspacePath: path, accessMode: "agent",
      providerId: provider.id, orchestratorMode: "team" }, AbortSignal.timeout(3500), { onStarted: (run) => { id = run.id; } });
    await Promise.race([started.promise, completed.then(() => { throw new Error("Workers did not start"); })]);
    let unlocked = false;
    const next = missions.workspaceLock.acquire(path).then((release) => { unlocked = true; release(); });
    await Promise.resolve();
    expect(unlocked).toBe(false);
    runs.cancel(id);
    expect((await completed).run.status).toBe("cancelled");
    await next;
    expect(children.sort()).toEqual(["read", "write-one"]);
    expect(history.list(10).filter((row) => row.originActor?.kind === "consult").map((row) => row.status))
      .toEqual(["cancelled", "cancelled"]);
    const events = history.events(id);
    expect(events.filter((e) => e.type === "synapse_call" && e.call.cancelled)).toHaveLength(3);
    expect(events.at(-1)?.type).toBe("status");
  });
});

test("a team review returns separate handles before either reviewer finishes", async () => {
  await withRuns(async ({ runs, providers, enableSynapse, history }) => {
    enableSynapse();
    const release = Promise.withResolvers<void>();
    let reviewed = 0;
    const prompts: string[] = [];
    providers.run = async (request) => {
      if (request.prompt.startsWith("Subagent task")) {
        reviewed++;
        await release.promise;
        request.output.emit("text", "Review complete");
      } else {
        prompts.push(request.prompt);
        if (prompts.length === 1) request.output.emit("text", action("uya_red_team", { subject: "Check changes" }));
        else {
          release.resolve();
          request.output.emit("text", "Summary");
        }
      }
      return {};
    };
    const running = runs.startAndWait({ providerId: provider.id, accessMode: "read-only", prompt: "Review",
      orchestratorMode: "team", synapseEnabled: true });
    try {
      await Promise.race([release.promise, Bun.sleep(1800).then(() => { throw new Error("Review blocked the lead"); })]);
      const { run } = await running;
      expect(run.status).toBe("succeeded");
      expect(reviewed).toBe(2);
      expect(prompts[1]).toContain('"agents":[{');
      const jobs = history.events(run.id).flatMap((e) =>
        e.type === "synapse_call" && e.call.status === "done" ? [e.call] : []);
      expect(new Set(jobs.map((j) => j.subagentId)).size).toBe(2);
      expect(jobs.every((j) => j.accessMode === "read-only")).toBe(true);
    } finally {
      release.resolve();
    }
  });
});

test("the team reports a failed specialist and still delivers a sibling's successful result", async () => {
  await withRuns(async ({ runs, providers, enableSynapse }) => {
    enableSynapse();
    const prompts: string[] = [];
    let children = 0;
    providers.run = async ({ provider: actor, prompt, output }) => {
      if (actor.id === textProvider.id) {
        children++;
        if (prompt.endsWith("bad")) throw new AdapterError("fixture failed");
        output.emit("text", "good result");
      } else {
        prompts.push(prompt);
        output.emit("text", prompts.length === 1 ? ["bad", "good"].map((task) => action("uya_consult_specialist",
          { task, domain: "code", providerId: textProvider.id })).join("\n") : "lead");
      }
      return {};
    };
    const { run } = await runs.startAndWait({ providerId: provider.id, prompt: "check", orchestratorMode: "team",
      accessMode: "read-only", synapseEnabled: true });
    expect(run.status).toBe("succeeded");
    expect(children).toBe(2);
    expect(prompts.slice(1).join(" ")).toContain("fixture failed");
    expect(prompts.slice(1).join(" ")).toContain("good result");
  });
});

test("the Arena lead holds the worktree lock until an in-flight native consultation is cancelled", async () => {
  await withRuns(async ({ runs, providers, workspace, history, arenas, directory, enableSynapse }) => {
    const endpoint = "http://127.0.0.1:28193/mcp";
    const { broker, missions } = enableSynapse(endpoint);
    const register = broker.registerSession.bind(broker);
    let leadToken: string | undefined;
    spyOn(broker, "registerSession").mockImplementation((context) => {
      const session = register(context);
      if (context.depth === 0) leadToken = session.token;
      return session;
    });
    const { path } = await workspace.open({ path: directory });
    const worktreePath = join(path, "worktree");
    await mkdir(worktreePath);
    const arena = fixtureArena(path, worktreePath);
    history.saveArena(arena);
    arenas.refreshSlot = async () => arena;
    providers.list = async () => [{ ...provider, supportsMcp: true }, textProvider];
    const childStarted = Promise.withResolvers<void>();
    const childCancelled = Promise.withResolvers<void>();
    const finishChild = Promise.withResolvers<void>();
    providers.run = async (request) => {
      if (request.provider.id === textProvider.id) {
        childStarted.resolve();
        await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
        childCancelled.resolve();
        await finishChild.promise;
      } else {
        if (!leadToken || !request.mcpServers?.length) throw new Error("Expected the fixture MCP session.");
        const consultation = broker.handleHttp(new Request(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json", "X-Uya-Mcp-Token": leadToken },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "tools/call",
            params: {
              name: "uya_consult_specialist",
              arguments: { providerId: textProvider.id, domain: "code", task: "Review the fixture" },
            },
          }),
        }));
        const started = await Promise.race([childStarted.promise.then(() => true), consultation.then(() => false)]);
        if (!started) throw new Error("The fixture consultation did not start.");
        request.output.emit("text", "Lead finished");
      }
      return {};
    };
    const lead = runs.startAndWait({ workspacePath: path, arenaId: arena.id, arenaSlotId: "slot", prompt: "Consult" });
    try {
      await Promise.race([childCancelled.promise, lead.then(() => { throw new Error("The lead exited before child cleanup."); })]);
      let acquired = false;
      const contender = missions.workspaceLock.acquire(worktreePath).then((release) => {
        acquired = true;
        release();
      });
      await Promise.resolve();
      expect(acquired).toBe(false);
      finishChild.resolve();
      expect((await lead).run.status).toBe("succeeded");
      await contender;
      expect(history.list(10).find((run) => run.originActor?.kind === "consult")?.status).toBe("cancelled");
    } finally {
      finishChild.resolve();
    }
  });
});

test.each([
  [{ orchestratorMode: "direct", synapseEnabled: true }, undefined],
  [{ orchestratorMode: "direct", synapseEnabled: true }, "http://fixture.invalid/mcp"],
  [{ orchestratorMode: "team", synapseEnabled: false }, undefined],
  [{ orchestratorMode: "team", synapseEnabled: false }, "http://fixture.invalid/mcp"],
] as const)("Core disables Synapse for %p with MCP endpoint %p", async (settings, mcpUrl) => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    const { broker } = enableSynapse(mcpUrl);
    const register = spyOn(broker, "registerSession");
    providers.list = async () => [{ ...provider, supportsMcp: true }, textProvider];
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", action("uya_consult_specialist", {
        providerId: textProvider.id, domain: "code", task: "Review the fixture",
      }));
      return {};
    };
    const { run } = await runs.startAndWait({ prompt: "Run directly", accessMode: "read-only", ...settings });
    expect(run.status).toBe("succeeded");
    expect(register).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0].prompt).toBe("Run directly");
    expect(requests[0].mcpServers).toBeUndefined();
    expect(history.events(run.id).some((event) => event.type === "synapse_call")).toBe(false);
  });
});

test("consultations and Red Team reviews only run providers from an explicit team", async () => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    enableSynapse();
    const imageProvider: Provider = { ...provider, id: "codex", name: "Image specialist", nativeCapabilities: ["image"] };
    providers.list = async () => [provider, textProvider, imageProvider, { ...textProvider, id: "offline", available: false }];
    const actions = [
      action("uya_consult_specialist", { providerId: imageProvider.name, domain: "code", task: "Review this" }),
      action("uya_consult_specialist", { domain: "image", task: "Review this image task" }),
      action("uya_consult_specialist", { domain: "code", task: "Review the code" }),
      action("uya_red_team", { subject: "Review the plan" }),
    ].join("\n");
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Check the roster") ? actions : "Fixture response");
      return {};
    };
    const runWithTeam = async (teamProviderIds: string[]) => {
      const { run } = await runs.startAndWait({ prompt: "Check the roster", accessMode: "read-only", teamProviderIds });
      expect(run.status).toBe("succeeded");
      return history.events(run.id).flatMap((event) =>
        event.type === "synapse_call" && event.call.status !== "running" ? [event.call] : [],
      );
    };
    const calls = await runWithTeam([textProvider.id]);
    expect(calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "consult", status: "error", summary: "Provider codex is outside the selected team." }),
      expect.objectContaining({ kind: "consult", status: "error", summary: "No available specialist for this request in the selected team." }),
      expect.objectContaining({ kind: "consult", status: "done", providerId: textProvider.id }),
      expect.objectContaining({ kind: "red_team", status: "done", critiques: [expect.objectContaining({ providerId: textProvider.id })] }),
    ]));
    expect(requests.filter((request) => request.provider.id !== provider.id).map((request) => request.provider.id))
      .toEqual([textProvider.id, textProvider.id]);

    requests.length = 0;
    const offlineCalls = await runWithTeam(["offline"]);
    expect(offlineCalls).toHaveLength(4);
    expect(offlineCalls.every(({ status }) => status === "error")).toBe(true);
    expect(offlineCalls).toContainEqual(expect.objectContaining({
      kind: "red_team", status: "error", summary: "No available Red Team reviewers in the selected team.",
    }));
    expect(requests.every((request) => request.provider.id === provider.id)).toBe(true);
  });
});

test("an unavailable team specialist falls back to a ranked provider with its own model and effort", async () => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    enableSynapse();
    const offline: Provider = { ...textProvider, id: "offline", available: false, defaultModel: "offline-model" };
    const ranked: Provider = {
      ...textProvider, id: "ranked", models: ["ranked-model", "ranked-default"], defaultModel: "ranked-default",
      supportedEfforts: ["low", "high"], defaultEffort: "low",
    };
    providers.list = async () => [provider, offline, textProvider, ranked];
    history.setSynapseOverride("webdev", { providerId: ranked.id, model: "ranked-model", effort: "high" });
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Consult the team") ? [
        action("uya_get_workbench", { domain: "webdev" }),
        action("uya_consult_specialist", {
          providerId: offline.id, model: offline.defaultModel, effort: "low",
          domain: "webdev", task: "Review the fixture", accessMode: "agent",
        }),
      ].join("\n") : "Fixture response");
      return {};
    };
    const { run } = await runs.startAndWait({
      prompt: "Consult the team", accessMode: "read-only", teamProviderIds: [offline.id, textProvider.id, ranked.id],
    });

    const peers = requests.filter((request) => request.provider.id !== provider.id);
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ provider: { id: ranked.id }, model: "ranked-model", effort: "high", accessMode: "read-only" });
    expect(toolReply(requests, "uya_get_workbench")).toMatchObject({
      domain: "webdev", specialistCandidates: [{ providerId: ranked.id, model: "ranked-model", effort: "high" }, { providerId: textProvider.id }],
    });
    expect(toolReply(requests, "uya_consult_specialist")).toMatchObject({
      status: "succeeded", providerId: ranked.id, model: "ranked-model", effort: "high", fallbackFromProviderId: offline.id,
    });
    expect(history.events(run.id)).toContainEqual(expect.objectContaining({ type: "synapse_call", call: expect.objectContaining({
      kind: "consult", status: "done", providerId: ranked.id, fallbackFromProviderId: offline.id,
    }) }));
  });
});

test("a model-only consultation routes to a provider that lists the requested model", async () => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    enableSynapse();
    const modelProvider: Provider = { ...textProvider, id: "model-provider", models: ["only-this-model"] };
    providers.list = async () => [provider, textProvider, modelProvider];
    history.setSynapseOverride("code", { providerId: textProvider.id });
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Ask for the model") ? [
        action("uya_consult_specialist", { domain: "code", task: "Review", model: "only-this-model" }),
        action("uya_consult_specialist", { domain: "code", task: "Review", model: "missing-model" }),
      ].join("\n") : "Fixture response");
      return {};
    };
    await runs.startAndWait({
      prompt: "Ask for the model", accessMode: "read-only", teamProviderIds: [textProvider.id, modelProvider.id],
    });

    const peers = requests.filter((request) => request.provider.id !== provider.id);
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ provider: { id: modelProvider.id }, model: "only-this-model" });
    expect(toolReply(requests, "uya_consult_specialist error")).toMatchObject({
      status: "failed", error: expect.stringContaining("model missing-model"),
      alternatives: [{ providerId: textProvider.id }, { providerId: modelProvider.id, model: "only-this-model" }],
    });
  });
});

test("a continued specialist retains its provider when a caller omits it, requests a different one, or loses access", async () => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    enableSynapse();
    let assignedAvailable = true;
    const ranked: Provider = { ...textProvider, id: "higher-rank", models: ["higher-ranked-model"] };
    const assigned: Provider = {
      ...textProvider, id: "assigned", models: ["assigned-model"], supportedEfforts: ["low", "high"],
    };
    providers.list = async () => [provider, { ...assigned, available: assignedAvailable }, ranked];
    history.setSynapseOverride("code", { providerId: ranked.id });
    let options: Record<string, unknown> = { providerId: assigned.id, model: "assigned-model", effort: "low" };
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Consult again") ? action("uya_consult_specialist", {
        domain: "code", task: "Review", subagentId: "reviewer", ...options,
      }) : "Fixture response");
      return {};
    };
    const send = () => runs.startAndWait({
      conversationId: "shared-lead", prompt: "Consult again", accessMode: "read-only", teamProviderIds: [assigned.id, ranked.id],
    });
    await send();

    options = {};
    requests.length = 0;
    await send();
    const peer = requests.find((request) => request.provider.id !== provider.id);
    expect(peer).toMatchObject({ provider: { id: assigned.id }, model: "assigned-model", effort: "low" });
    expect(peer?.messages).toHaveLength(3);

    options = { providerId: ranked.id };
    requests.length = 0;
    await send();
    expect(requests.every((request) => request.provider.id === provider.id)).toBe(true);
    expect(toolReply(requests, "uya_consult_specialist error")).toMatchObject({
      status: "failed", providerId: assigned.id, subagentId: "reviewer", error: expect.stringContaining("assigned to assigned"),
    });

    assignedAvailable = false;
    options = {};
    requests.length = 0;
    await send();
    expect(requests.every((request) => request.provider.id === provider.id)).toBe(true);
    expect(toolReply(requests, "uya_consult_specialist error")).toMatchObject({
      status: "failed", providerId: assigned.id, subagentId: "reviewer", error: expect.stringContaining("unavailable"),
      alternatives: [{ providerId: ranked.id, model: "higher-ranked-model" }],
    });
  });
});

test("a failed child reports alternatives without replaying possible work", async () => {
  await withRuns(async ({ runs, providers, requests, history, enableSynapse }) => {
    enableSynapse();
    const alternative: Provider = { ...textProvider, id: "alternative", models: ["alternative-model"], supportedEfforts: ["low"] };
    providers.list = async () => [provider, textProvider, alternative];
    providers.run = async (request) => {
      requests.push(request);
      if (request.provider.id === textProvider.id) {
        request.output.emit("text", "Partial work. ".repeat(500));
        throw new AdapterError("The fixture CLI ended unexpectedly.");
      }
      request.output.emit("text", request.prompt.endsWith("Consult to edit") ? action("uya_consult_specialist", {
        providerId: textProvider.id, domain: "code", task: "Edit the fixture",
      }) : "Fixture synthesis");
      return {};
    };
    const { run } = await runs.startAndWait({
      prompt: "Consult to edit", accessMode: "agent", teamProviderIds: [textProvider.id, alternative.id],
    });

    expect(requests.filter((request) => request.provider.id !== provider.id).map((request) => request.provider.id))
      .toEqual([textProvider.id]);
    expect(toolReply(requests, "uya_consult_specialist error")).toMatchObject({
      status: "failed", error: "The fixture CLI ended unexpectedly.",
      alternatives: [{ providerId: alternative.id, model: "alternative-model", effort: "low" }],
    });
    expect(history.events(run.id)).toContainEqual(expect.objectContaining({ type: "synapse_call", call: expect.objectContaining({
      kind: "consult", status: "error", providerId: textProvider.id, childRunId: expect.any(String),
      reply: expect.stringContaining("Partial work."), summary: "The fixture CLI ended unexpectedly.",
    }) }));
  });
});

test("a provider disappearing before child start reports an available alternative", async () => {
  await withRuns(async ({ runs, providers, requests, enableSynapse }) => {
    enableSynapse();
    let available = true;
    const alternative = { ...textProvider, id: "alternative" };
    providers.list = async () => [provider, { ...textProvider, available }, alternative];
    const start = runs.start.bind(runs);
    spyOn(runs, "start").mockImplementation((input, internal, signal) => {
      if (input.originActor?.kind === "consult") available = false;
      return start(input, internal, signal);
    });
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Consult the fixture") ? action("uya_consult_specialist", {
        providerId: textProvider.id, domain: "code", task: "Review",
      }) : "Fixture synthesis");
      return {};
    };
    await runs.startAndWait({
      prompt: "Consult the fixture", accessMode: "read-only", teamProviderIds: [textProvider.id, alternative.id],
    });
    expect(requests.every((request) => request.provider.id === provider.id)).toBe(true);
    expect(toolReply(requests, "uya_consult_specialist error")).toMatchObject({
      status: "failed", providerId: textProvider.id, error: "The selected route has no available structured provider.",
      alternatives: [{ providerId: alternative.id }],
    });
  });
});

test("isolated team leads can consult peers without granting workspace access", async () => {
  await withRuns(async ({ runs, providers, workspace, directory, requests, history, enableSynapse }) => {
    enableSynapse();
    const { path } = await workspace.open({ path: directory });
    await writeFile(join(path, "notes.txt"), "Fixture notes");
    const isolatedLead: Provider = { ...provider, supportedModes: ["isolated"] };
    providers.list = async () => [isolatedLead, textProvider];
    providers.run = async (request) => {
      requests.push(request);
      const consult = { providerId: textProvider.id, domain: "code", task: "Review", accessMode: "agent" };
      request.output.emit("text", request.prompt.endsWith("Ask the team") ? [
        action("uya_consult_specialist", { ...consult, attachPaths: ["notes.txt"] }),
        action("uya_consult_specialist", consult),
        action("uya_red_team", { subject: "Review", includeGitDiff: true }),
      ].join("\n") : "Fixture response");
      return {};
    };
    const { run } = await runs.startAndWait({
      workspacePath: path, providerId: provider.id, accessMode: "agent", prompt: "Ask the team", synapseEnabled: true,
    });
    const peers = requests.filter((request) => request.provider.id === textProvider.id);
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ accessMode: "isolated", workingDirectory: undefined });
    expect(peers[0].prompt).not.toContain("Fixture notes");
    expect(history.events(run.id).filter((event) => event.type === "synapse_call" && event.call.status === "error")).toHaveLength(2);
  });
});

test("a failed team synthesis leaves the lead run failed", async () => {
  await withRuns(async ({ runs, providers, enableSynapse }) => {
    enableSynapse();
    providers.run = async (request) => {
      if (request.prompt.startsWith("Subagent / tool replies")) throw new AdapterError("The fixture synthesis failed.");
      request.output.emit("text", action("uya_get_workbench", {}));
      return {};
    };
    const { run } = await runs.startAndWait({ prompt: "Inspect the team", accessMode: "read-only" });
    expect(run).toMatchObject({ status: "failed", error: "The fixture synthesis failed." });
  });
});

test("specialist history resumes only for the same parent and explicit subagent ID", async () => {
  await withRuns(async ({ runs, providers, enableSynapse, requests }) => {
    enableSynapse();
    let subagentId: string | undefined;
    providers.run = async (request) => {
      requests.push(request);
      request.output.emit("text", request.prompt.endsWith("Consult this peer") ? action("uya_consult_specialist", {
        providerId: textProvider.id, domain: "code", task: "Review", subagentId,
      }) : "Fixture response");
      return {};
    };
    const consult = async (conversationId: string, id?: string) => {
      subagentId = id;
      requests.length = 0;
      await runs.startAndWait({ conversationId, prompt: "Consult this peer", accessMode: "read-only" });
      const peer = requests.find((request) => request.provider.id === textProvider.id);
      expect(peer).toBeDefined();
      return peer?.messages?.length;
    };
    const prefix = "project-conversation-with-identical-prefix";
    expect(await consult(prefix + "-a", "reviewer")).toBe(1);
    expect(await consult(prefix + "-b", "reviewer")).toBe(1);
    expect(await consult(prefix + "-a", "reviewer")).toBe(3);
    expect(await consult(prefix + "-a")).toBe(1);
    expect(await consult(prefix + "-a")).toBe(1);
  });
});

test("team room history is scoped to the workspace and cleared with a conversation", async () => {
  await withRuns(async ({ runs, providers, workspace, directory, enableSynapse }) => {
    enableSynapse();
    const roots = [join(directory, "first"), join(directory, "second")];
    await Promise.all(roots.map((root) => mkdir(root)));
    const conversationId = "shared-classic-thread";
    const childPrompts: string[] = [];
    const prompt = "Consult the fixture.";
    let task = "";
    providers.run = async (request) => {
      if (request.provider.id === textProvider.id) childPrompts.push(request.prompt);
      request.output.emit("text", request.prompt.endsWith(prompt)
        ? action("uya_consult_specialist", { providerId: textProvider.id, domain: "code", task })
        : "Fixture response");
      return {};
    };
    const runTurn = async (nextTask: string) => {
      task = nextTask;
      await runs.startAndWait({ conversationId, prompt, accessMode: "read-only" });
      expect(childPrompts.at(-1)).toContain(nextTask);
      return childPrompts.at(-1)!;
    };
    await workspace.open({ path: roots[0] });
    await runTurn("First workspace notes");
    expect(await runTurn("Follow up in first workspace")).toContain("First workspace notes");

    const { path } = await workspace.open({ path: roots[1] });
    expect(await runTurn("Second workspace notes")).not.toContain("First workspace notes");
    expect(await runs.deleteConversation(conversationId, path)).toBe(true);
    expect(await runTurn("New conversation in second workspace")).not.toContain("Second workspace notes");

    await workspace.open({ path: roots[0] });
    expect(await runTurn("Return to first workspace")).toContain("First workspace notes");
  });
});

function fixtureRpc() {
  const token = crypto.randomUUID();
  const transport: { dispatch?: (request: Request) => Promise<Response> } = {};
  const serve = spyOn(Bun, "serve").mockImplementation((options) => {
    expect(options.maxRequestBodySize).toBe(32 * 1024 * 1024);
    const listener = { port: 12345, stop: async () => {} } as ReturnType<typeof Bun.serve>;
    const handler = options.fetch;
    if (!handler) throw new Error("The RPC handler is missing.");
    transport.dispatch = async (request) => {
      const response = await handler.call(listener, request, listener);
      if (!response) throw new Error("The RPC handler did not respond.");
      return response;
    };
    return listener;
  });
  async function rpc(method: RpcMethod, params: unknown) {
    if (!transport.dispatch) throw new Error("The RPC handler is missing.");
    const response = await transport.dispatch(new Request("http://127.0.0.1/rpc", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "http://localhost:1420" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    expect(response.status).toBe(200);
    return await response.json() as { result?: unknown; error?: { code: number } };
  }
  return { token, serve, rpc };
}

test("both Arena check entry points clear the running badge on startup failure and allow a retry", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "uya-verify-rpc-")));
  const project = join(directory, "project");
  const dataDir = join(directory, "history");
  const missing = join(directory, "slot");
  await mkdir(project);
  const history = new History(dataDir);
  const arena = fixtureArena(project, missing);
  history.saveArena(arena);
  history.close();
  const { token, serve, rpc } = fixtureRpc();
  let server: ReturnType<typeof startServer> | undefined;
  try {
    server = startServer({
      token, dataDir, globalPromptsDir: join(directory, "prompts"),
      discoverCliModels: async () => ({ models: [] }), discoverLocalRuntimeModels: async () => [], discoverRuntimeModels: async () => [],
    });
    await rpc("workspace.open", { path: project });
    const command = "echo fixture";
    const params = { arenaId: arena.id, command };
    const slot = async () => ((await rpc("arena.list", {})).result as ArenaSummary[])[0].slots[0];
    expect((await rpc("arena.verify", { ...params, slotId: "slot" })).error?.code).toBe(-32004);
    expect((await slot()).verify).toMatchObject({ command, status: "failed" });
    expect((await rpc("verify.start", { ...params, workspacePath: project, arenaSlotId: "slot" })).error?.code).toBe(-32004);
    expect((await slot()).verify).toMatchObject({ command, status: "failed" });
    await mkdir(missing);
    expect((await rpc("arena.verify", { ...params, slotId: "slot" })).result)
      .toMatchObject({ verify: { command, status: "passed" } });
    await rpc("workspace.open", { path: directory });
    expect((await rpc("arena.get", { id: arena.id })).error?.code).toBe(-32009);
    expect((await rpc("arena.slotDiff", { arenaId: arena.id, slotId: "slot" })).error?.code).toBe(-32009);
    expect((await rpc("arena.apply", { arenaId: arena.id, slotId: "slot", mode: "workspace" })).error?.code).toBe(-32009);
    expect((await rpc("arena.discard", { arenaId: arena.id })).error?.code).toBe(-32009);
    await rpc("workspace.open", { path: project });
    expect((await slot()).verify?.status).toBe("passed");
  } finally {
    await server?.close();
    serve.mockRestore();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("RPC dispatches large media and local file paths, rejects protected paths, and can rename a conversation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "uya-media-rpc-"));
  const archive = {
    name: "frontend-kit.zip", path: join(await realpath(directory), "frontend-kit.zip"), bytes: zipContents.length,
  };
  await writeFile(archive.path, zipContents);
  const { token, serve, rpc } = fixtureRpc();
  const runProvider = spyOn(Providers.prototype, "run").mockImplementation(async (request) => {
    expect(request.prompt).toStartWith("Analyze the attached files.\n\n<attached_files>");
    expect(request.mediaAttachments?.[0].bytes).toBe(6 * 1024 * 1024);
    expect(request.fileAttachments).toEqual([archive]);
    request.output.emit("text", "Fixture response");
    return {};
  });
  const listProviders = spyOn(Providers.prototype, "list").mockResolvedValue([
    { ...provider, id: "ollama", name: "Ollama fixture", kind: "runtime", models: ["fixture"], supportedModes: ["isolated"] },
  ]);
  let server: ReturnType<typeof startServer> | undefined;
  try {
    server = startServer({
      token, dataDir: join(directory, "history"), globalPromptsDir: join(directory, "prompts"),
    });
    const id = "rpc-media";
    const first = join(directory, "first");
    const second = join(directory, "second");
    await Promise.all([mkdir(first), mkdir(second)]);
    const workspacePath = ((await rpc("workspace.open", { path: first })).result as { path: string }).path;
    const disallowed = [
      join(workspacePath, ".env"), join(workspacePath, "providers.local.json"),
      join(workspacePath, "var", "ai", "fixture.zip"), workspacePath,
    ];
    if (process.platform !== "win32") {
      const alias = join(workspacePath, "alias.zip");
      await symlink(archive.path, alias);
      const protectedDir = join(workspacePath, "secrets");
      await mkdir(protectedDir);
      await writeFile(join(protectedDir, archive.name), "Synthetic fixture");
      const folderAlias = join(workspacePath, "reference");
      await symlink(protectedDir, folderAlias);
      disallowed.push(alias, join(folderAlias, archive.name));
    }
    for (const path of disallowed) {
      const { error } = await rpc("runs.start", { prompt: "", fileAttachments: [{ ...archive, path }] });
      expect(error?.code).toBe(-32003);
    }
    expect(runProvider).not.toHaveBeenCalled();
    const bytes = 6 * 1024 * 1024;
    const { result } = await rpc("runs.start", {
      conversationId: id, workspacePath, providerId: "ollama", prompt: "",
      mediaAttachments: [{ ...picture, bytes, base64: Buffer.alloc(bytes).toString("base64") }],
      fileAttachments: [archive],
    });
    const run = result as RunSummary;
    expect(run).toMatchObject({ prompt: "", providerId: "ollama" });
    expect(run.attachments).toEqual([
      { name: "example.png", kind: "image", mimeType: picture.mimeType, bytes }, { ...archive, kind: "file" },
    ]);
    expect((await rpc("runs.get", { id: run.id })).result).toMatchObject({ run: { status: "succeeded" } });
    expect(runProvider).toHaveBeenCalledTimes(1);
    const activePath = ((await rpc("workspace.open", { path: second })).result as { path: string }).path;
    expect((await rpc("runs.renameConversation", { id, title: "  Media review  ", workspacePath })).result)
      .toEqual({ id, title: "Media review" });
    expect((await rpc("runs.conversations", {})).result)
      .toMatchObject([{ id, workspacePath, title: "Media review" }]);
    expect((await rpc("runs.renameConversation", { id, title: "Other", workspacePath: activePath })).error?.code).toBe(-32004);
    expect((await rpc("runs.renameConversation", { id: "missing", title: "Missing", workspacePath })).error?.code).toBe(-32004);
    expect((await rpc("workspace.close", { path: workspacePath })).error?.code).toBe(-32009);
    expect((await rpc("workspace.close", { path: activePath })).result).toBeNull();
    expect((await rpc("workspace.close", { path: activePath })).result).toBeNull();
  } finally {
    await server?.close();
    serve.mockRestore();
    runProvider.mockRestore();
    listProviders.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});
