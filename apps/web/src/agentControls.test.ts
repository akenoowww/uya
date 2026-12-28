import { expect, test } from "bun:test";
import type { ApprovalRequest, Provider, RunDetail, RunEvent, RunInput, RunSummary } from "@ide/protocol";
import { approvalText, pendingApprovalsFor } from "./approvals";
import { activeSpecialists, compactTranscript, latestUpdate, nativeCommandList, sessionUsage } from "./agentActivity";
import { type Bridge } from "./bridge";
import { resumeIdFor, terminalArgsFor } from "./nativeCli";
import { createRunStreams } from "./runStreams";
import {
  availableChatModes, buildWorkbenchSnapshot, chatAccess, currentChatMode, runPolicy, selectedApproval,
} from "./sessionControls";
import { createWorkbench, type ProjectConfirmRequest } from "./workbench";
import { conversationKey } from "./workbenchStore";

const cli: Provider = {
  id: "antigravity", name: "Antigravity", kind: "cli", structured: true, terminal: true,
  available: true, command: "agy", supportedModes: ["read-only", "agent", "isolated"],
};
const run: RunSummary = {
  id: "first", providerId: cli.id, status: "running", startedAt: 10, prompt: "Read docs", conversationId: "chat",
};
const request: ApprovalRequest = {
  requestId: "check", runId: run.id, title: "Get-ChildItem -Path src -File", detail: "List source files",
  toolName: "shell", toolKind: "shell", createdAt: 11,
  options: [{ id: "ok", kind: "allow_once", label: "OK" }, { id: "no", kind: "reject_once", label: "Cancel" }],
};
const pending: RunEvent = { runId: run.id, seq: 1, type: "approval_request", request };
const resolved: RunEvent = {
  runId: run.id, seq: 2, type: "approval_resolved", requestId: "check", decision: "allow_once", source: "user",
};
const finished = { ...run, status: "succeeded" } as const;

test("live specialists are keyed by call, not provider or the position of the last lead message", () => {
  const call = { kind: "consult" as const, target: "codex", status: "running" as const };
  const events: RunEvent[] = [
    { type: "synapse_call", runId: run.id, seq: 1, call: { ...call, id: "one", queued: true } },
    { type: "synapse_call", runId: run.id, seq: 2, call: { ...call, id: "two", childRunId: "b" } },
    { type: "synapse_call", runId: run.id, seq: 3, call: { ...call, id: "one", childRunId: "a" } },
    { type: "text", runId: run.id, seq: 4, text: "I am still working" },
  ];
  expect(activeSpecialists({ run, events }).map((c) => c.childRunId)).toEqual(["a", "b"]);
  events.push({ type: "synapse_call", runId: run.id, seq: 5, call: { ...call, id: "two", status: "error", cancelled: true } });
  expect(activeSpecialists({ run, events }).map((c) => c.childRunId)).toEqual(["a"]);
  expect(activeSpecialists({ run: finished, events })).toEqual([]);
});

test("CLI suggestions and pickers share metadata only, without sending the draft or crossing workspaces", async () => {
  const calls: unknown[] = [];
  const value = { commands: [{ name: "lint" }], skills: ["style"] };
  const bench = setup((method, params) => { calls.push([method, params]); return value; });
  bench.store.setState({ composer: "/style private draft" });
  const first = bench.refreshCliCatalog();
  const second = bench.refreshCliCatalog();
  bench.store.setState({ workspace: { path: "C:/Another", name: "Another" } });
  await Promise.all([first, second]);
  expect(calls).toEqual([["providers.catalog", { providerId: cli.id, workspacePath: "C:/Fixture" }]]);
  expect(bench.store.getState().cliCatalog).toBeUndefined();
  await bench.refreshCliCatalog();
  expect(bench.store.getState().cliCatalog).toEqual({ workspace: "C:/Another", providerId: cli.id, value });
  bench.store.setState({ permissionMode: "isolated" });
  await bench.refreshCliCatalog();
  bench.store.setState({ workMode: "race", permissionMode: "agent" });
  await bench.refreshCliCatalog();
  expect(calls).toHaveLength(2);
});

function setup(rpc: (method: string, params: RunInput & { id: string }) => unknown = () => undefined) {
  const bench = createWorkbench();
  bench.store.setState({
    bridge: { rpc: async (method: string, params: RunInput & { id: string }) => rpc(method, params) } as unknown as Bridge,
    activeConversationId: "chat", uiMode: "agent", workMode: "single",
    workspace: { path: "C:/Fixture", name: "Fixture" }, providers: [cli], leadProviderId: cli.id,
    permissionMode: "agent", permissionModeExplicit: true, details: { first: { run, events: [pending] } },
  });
  return bench;
}

test("a command supplied as the ACP title is visible and pending decisions are idempotent", () => {
  expect(approvalText(request)).toEqual({ command: request.title, title: "Запустить команду?", details: [request.detail!] });
  expect(approvalText({ ...request, command: request.title, path: request.detail }).details).toHaveLength(1);
  expect(pendingApprovalsFor({ run, events: [pending, pending] })).toEqual([request]);
  expect(pendingApprovalsFor({ run, events: [pending, resolved] })).toEqual([]);
  expect(pendingApprovalsFor({ run: finished, events: [pending] })).toEqual([]);
});

test("one approval in flight, conflicting answers blocked, immediate acknowledgment survives stale packets", async () => {
  const calls: string[] = [];
  const bench = setup((method) => { calls.push(method); return resolved; });
  const { core } = bench;
  const one = core.respondApproval("first", "check", "allow_once");
  expect(core.respondApproval("first", "check", "allow_once")).toBe(one);
  await expect(core.respondApproval("first", "check", "reject")).rejects.toThrow("уже");
  await one;
  core.recordDetail({ run, events: [pending] });
  await core.respondApproval("first", "check", "allow_once");
  expect(calls).toEqual(["runs.respondApproval"]);
  expect(bench.store.getState().details.first.events).toEqual([pending, resolved]);
});

test("a lost reply and a missing sequence use exactly one authoritative journal read", async () => {
  for (const lost of [true, false]) {
    const calls: string[] = [];
    const mid: RunEvent = { type: "text", runId: run.id, seq: 2, text: "before decision" };
    const ack = { ...resolved, seq: 3 };
    const bench = setup((method) => {
      if (method === "runs.respondApproval") {
        calls.push(method);
        if (lost) throw new Error("signal timed out");
        return ack;
      }
      if (method === "runs.get") {
        calls.push(method);
        return { run: finished, events: [pending, mid, ack] };
      }
      return [];
    });
    await bench.core.respondApproval("first", "check", "allow_once");
    bench.core.recordDetail({ run, events: [pending, mid, ack] });
    expect(calls).toEqual(["runs.respondApproval", "runs.get"]);
    expect(bench.store.getState().details.first).toEqual({ run: finished, events: [pending, mid, ack] });
  }
});

test("an unconfirmed approval times out in Russian, never grants twice and remains actionable", async () => {
  const calls: string[] = [];
  const bench = setup((method) => {
    calls.push(method);
    if (calls.length < 3) throw new Error("signal timed out");
    return resolved;
  });
  await expect(bench.core.respondApproval("first", "check", "allow_once")).rejects.toThrow("вовремя");
  expect(calls).toEqual(["runs.respondApproval", "runs.get"]);
  expect(pendingApprovalsFor(bench.store.getState().details.first)).toEqual([request]);
  await bench.core.respondApproval("first", "check", "allow_once");
  expect(pendingApprovalsFor(bench.store.getState().details.first)).toEqual([]);
});

test("a silent stream after an approval is recovered even when the socket never reports a disconnect", async () => {
  let closed = 0, reads = 0;
  const bridge = {
    subscribe(_id: string, _cursor: number, emit: (e: RunEvent) => void) {
      emit(pending);
      return () => { closed++; };
    },
    rpc: async () => { reads++; return { run: finished, events: [pending, resolved] }; },
  } as unknown as Bridge;
  const states: RunDetail[] = [];
  const ready = Promise.withResolvers<void>();
  const streams = createRunStreams((detail) => {
    states.push(detail);
    if (detail.run.status !== "running") ready.resolve();
  }, ready.reject, 15);
  streams.follow(bridge, run);
  try {
    await ready.promise;
    expect(states.map((s) => pendingApprovalsFor(s).length)).toEqual([1, 0]);
    expect([closed, reads]).toEqual([1, 1]);
  } finally { streams.stop(); }
});

test("elevated policy is opt-in, never leaks to another chat, provider, agent, project or plan", () => {
  for (const change of ["chat", "provider", "project", "plan", "mode", "agent"]) {
    const bench = setup();
    const state = bench.store.getState;
    const dialogs: ProjectConfirmRequest[] = [];
    bench.projectConfirm.current = (request) => dialogs.push(request);
    bench.setApprovalPolicy("allow-all");
    expect(selectedApproval(state())).toBe("ask");
    expect(dialogs[0].destructive).toBe(true);
    dialogs[0].onConfirm();
    expect(runPolicy(state(), "agent")).toEqual({ approvalPolicy: "allow-all" });
    expect(runPolicy(state(), "read-only")).toEqual({});
    bench.setApprovalPolicy("auto");
    if (change === "chat") bench.store.setState({ activeConversationId: "different" });
    if (change === "provider") bench.store.setState({ leadProviderId: "elsewhere" });
    if (change === "project") bench.store.setState({ workspace: { name: "Other", path: "C:/Other" } });
    if (change === "plan") bench.setPlanMode(true);
    if (change === "mode") bench.setPermissionMode("read-only");
    if (change === "agent") bench.setCliAgent("reviewer");
    dialogs[1].onConfirm();
    expect(selectedApproval(state())).toBe("ask");
    expect(state().approvals).toEqual({});
  }
});

test("the native edits shortcut only activates for supported recipients after confirmation", () => {
  const bench = setup();
  const dialogs: ProjectConfirmRequest[] = [];
  bench.projectConfirm.current = (dialog) => dialogs.push(dialog);
  expect(bench.executeSlashCommand("/permissions edits")).toBe(true);
  expect(selectedApproval(bench.store.getState())).toBe("ask");
  expect(dialogs[0].confirmLabel).toBe("Принимать правки");
  dialogs[0].onConfirm();
  expect(runPolicy(bench.store.getState(), "agent")).toEqual({ approvalPolicy: "accept-edits" });
  bench.store.setState({ providers: [{ ...cli, id: "codex" }], leadProviderId: "codex" });
  bench.executeSlashCommand("/permissions edits");
  expect(dialogs).toHaveLength(1);
  expect(selectedApproval(bench.store.getState())).toBe("ask");
});

function modeFixture() {
  const sent: RunInput[] = [];
  const dialogs: ProjectConfirmRequest[] = [];
  const bench = setup((method, params) => {
    if (method === "runs.start") {
      sent.push(params);
      return { ...finished, id: String(sent.length), conversationId: params.conversationId, prompt: params.prompt };
    }
    if (method === "runs.get") return { run: { ...finished, id: params.id }, events: [] };
    return [];
  });
  bench.projectConfirm.current = (dialog) => dialogs.push(dialog);
  const state = bench.store.getState;
  const mode = (id?: string) => currentChatMode(state(), id);
  return { bench, state, mode, sent, dialogs };
}

test("one mode is selected even for automatic defaults, restricted providers or a missing folder", () => {
  const { bench, state, mode, dialogs } = modeFixture();
  bench.setChatMode("default");
  expect(mode()).toBe("agent");
  expect(availableChatModes(state())).toEqual(["isolated", "plan", "read-only", "agent", "accept-edits", "auto", "allow-all"]);
  bench.store.setState({ workspace: null });
  expect(mode()).toBe("isolated");
  expect(availableChatModes(state())).toEqual(["isolated", "plan", "read-only", "agent"]);
  bench.setChatMode("allow-all");
  expect(dialogs).toHaveLength(0);
  bench.store.setState({ workspace: { path: "C:/Fixture", name: "Fixture" }, providers: [{ ...cli, supportedModes: ["read-only", "isolated"] }] });
  expect(mode()).toBe("read-only");
  expect(availableChatModes(state())).toEqual(["isolated", "plan", "read-only"]);
  bench.setChatMode("agent");
  expect(mode()).toBe("read-only");
  bench.store.setState({ providers: [{ ...cli, supportedModes: ["isolated"] }] });
  expect(mode()).toBe("isolated");
  expect(availableChatModes(state())).toEqual(["isolated", "plan"]);
});

test("each automatic mode is a single confirmed choice, scoped to the chat and never saved over read-only", async () => {
  for (const policy of ["accept-edits", "auto", "allow-all"] as const) {
    const { bench, state, mode, sent, dialogs } = modeFixture();
    bench.setChatMode("read-only");
    const saved = state().accessPreferences;
    bench.setChatMode(policy);
    expect(mode()).toBe("read-only");
    expect(chatAccess(state())).toBe("read-only");
    expect(state().approvals).toEqual({});
    expect(state().accessPreferences).toBe(saved);
    dialogs[0].onConfirm();
    expect(mode()).toBe(policy);
    expect(state().accessPreferences).toBe(saved);
    await bench.sendAgentMessage("Inspect");
    expect(sent[0]).toMatchObject({ accessMode: "agent", approvalPolicy: policy });
    bench.startNewThread();
    expect(mode()).toBe("read-only");
    expect(state().approvals).toEqual({});
    expect(state().accessPreferences).toBe(saved);
  }
});

test("a new selection supersedes a pending confirmation, including when planning was active", () => {
  const { bench, mode, dialogs, state } = modeFixture();
  bench.setChatMode("isolated");
  bench.setChatMode("plan");
  bench.setChatMode("auto");
  expect(mode()).toBe("plan");
  expect(chatAccess(state())).toBe("isolated");
  bench.setChatMode("read-only");
  dialogs[0].onConfirm();
  expect(mode()).toBe("read-only");
  bench.setChatMode("plan");
  bench.setChatMode("allow-all");
  dialogs[1].onConfirm();
  expect(mode()).toBe("allow-all");
  expect(state().planMode).toBe(false);
  bench.setChatMode("agent");
  expect(mode()).toBe("agent");
  expect(state().approvals).toEqual({});
  bench.setChatMode("auto");
  dialogs[2].onConfirm();
  bench.setChatMode("agent");
  expect(mode()).toBe("agent");
  expect(state().approvals).toEqual({});
});

test("mode commands and legacy aliases never silently restore approvals or widen an ask-only revocation", () => {
  const { bench, state, mode } = modeFixture();
  bench.projectConfirm.current = ({ onConfirm }) => onConfirm();
  for (const [command, expected] of [
    ["/mode explore", "read-only"], ["/permissions ask", "read-only"], ["/mode edits", "accept-edits"],
    ["/permissions ask", "read-only"], ["/mode auto", "auto"], ["/mode agent", "agent"],
    ["/mode all", "allow-all"], ["/mode plan", "plan"], ["/plan off", "agent"],
    ["/mode chat", "isolated"], ["/approvals auto", "auto"], ["/mode default", "agent"],
  ]) {
    expect(bench.executeSlashCommand(command)).toBe(true);
    expect(mode()).toBe(expected);
  }
  expect(state().permissionModeExplicit).toBe(false);
  expect(state().approvals).toEqual({});
});

test("a mixed comparison only grants automatic approvals to recipients with Agent access", async () => {
  const { bench, state, sent, mode } = modeFixture();
  const limited: Provider = { ...cli, id: "limited", supportedModes: ["read-only", "isolated"] };
  bench.store.setState({ workMode: "race", providers: [limited, cli], raceProviderIds: [limited.id, cli.id] });
  expect(mode()).toBe("agent");
  expect(availableChatModes(state())).not.toContain("accept-edits");
  bench.projectConfirm.current = ({ onConfirm }) => onConfirm();
  bench.setChatMode("read-only");
  bench.setChatMode("auto");
  await bench.sendAgentMessage("Inspect");
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({ providerId: limited.id, accessMode: "read-only" });
  expect(sent[0].approvalPolicy).toBeUndefined();
  expect(sent[1]).toMatchObject({ providerId: cli.id, accessMode: "agent", approvalPolicy: "auto" });
  bench.store.setState({ providers: [cli] });
  expect(mode()).toBe("read-only");
});

test("classic panels can plan and edit independently in direct and broadcast runs", async () => {
  const { bench, state, sent, mode, dialogs } = modeFixture();
  const pane = (id: string) => ({ id, config: { providerId: cli.id, conversationId: id, accessMode: "read-only" as const } });
  bench.store.setState({ uiMode: "classic", dock: { activePaneId: "a", chatPanes: [pane("a"), pane("b")] } });
  bench.setChatMode("accept-edits", "a");
  dialogs[0].onConfirm();
  bench.setChatMode("plan", "b");
  expect(mode("a")).toBe("accept-edits");
  expect(mode("b")).toBe("plan");
  expect(state().dock.chatPanes[0].config.accessMode).toBe("read-only");
  expect(buildWorkbenchSnapshot(state()).splits.map((p) => p.accessMode)).toEqual(["agent", "read-only"]);
  await bench.sendToPane("b", "Draft");
  expect(sent[0]).toMatchObject({ accessMode: "read-only", planMode: true });
  bench.store.setState({ composer: "Inspect", broadcast: true, arenaEnabled: false });
  await bench.sendPrompt();
  expect(sent[1]).toMatchObject({ accessMode: "agent", approvalPolicy: "accept-edits" });
  expect(sent[2]).toMatchObject({ accessMode: "read-only", planMode: true });
  expect(sent[2].approvalPolicy).toBeUndefined();
  bench.setChatMode("plan", "a");
  expect(selectedApproval(state(), "a")).toBe("ask");
  bench.executeSlashCommand("/plan off", "a");
  expect(mode("a")).toBe("read-only");
  expect(mode("b")).toBe("plan");
  bench.store.setState({ dock: { activePaneId: "a", chatPanes: [pane("a")] } });
  expect(state().panePlans).toEqual({});
});

test("retry never restores previous write access or transient approvals after a downgrade", async () => {
  const { bench, sent } = modeFixture();
  const old = { ...finished, accessMode: "agent" as const, approvalPolicy: "allow-all" as const };
  bench.setChatMode("read-only");
  await bench.retryAgentRun(old);
  bench.setChatMode("isolated");
  await bench.retryAgentRun(old);
  bench.setChatMode("agent");
  await bench.retryAgentRun({ ...old, accessMode: "read-only", planMode: true });
  expect(sent.map((request) => request.accessMode)).toEqual(["read-only", "isolated", "read-only"]);
  expect(sent.every((request) => !request.approvalPolicy)).toBe(true);
  expect(sent[2].planMode).toBe(true);
});

test("plan mode, agent selection and decision policy reach the real run request without broadening permissions", async () => {
  const requests: RunInput[] = [];
  const bench = setup((method, params) => {
    if (method === "runs.start") {
      requests.push(params);
      return { ...finished, id: String(requests.length), prompt: params.prompt };
    }
    if (method === "runs.get") return { run: { ...finished, id: params.id }, events: [] };
    return [];
  });
  bench.projectConfirm.current = ({ onConfirm }) => onConfirm();
  expect(bench.setCliAgent("bad name --more")).toBe(false);
  expect(bench.setCliAgent("reviewer")).toBe(true);
  bench.setApprovalPolicy("auto");
  await bench.sendAgentMessage("inspect");
  expect(requests[0]).toMatchObject({ cliAgent: "reviewer", approvalPolicy: "auto", accessMode: "agent" });
  bench.setPlanMode(true);
  await bench.sendAgentMessage("write the plan");
  expect(requests[1]).toMatchObject({ accessMode: "read-only", planMode: true, cliAgent: "reviewer" });
  expect(requests[1].approvalPolicy).toBeUndefined();
  bench.setPlanMode(false);
  await bench.sendAgentMessage("continue");
  expect(requests[2].approvalPolicy).toBeUndefined();
});

test("implementing a plan prepares a draft, preserves access and user text, and never sends it automatically", () => {
  const calls: string[] = [];
  const bench = setup((method) => calls.push(method));
  bench.store.setState({ planMode: true, permissionMode: "read-only", composer: "Только для Windows." });
  const plan = { ...finished, conversationId: "chat", planMode: true };
  bench.prepareImplementation(plan, "1. Test\n2. Review");
  bench.prepareImplementation(plan, "1. Test\n2. Review");
  expect(bench.store.getState()).toMatchObject({
    planMode: false, permissionMode: "read-only",
    composer: "Только для Windows.\n\nРеализуй приложенный план и проверь результат.",
    attachments: [{ path: "План реализации.md", text: "1. Test\n2. Review" }],
  });
  expect(calls).not.toContain("runs.start");
  bench.startNewThread();
  bench.prepareImplementation(plan, "1. Test\n2. Review");
  expect(bench.store.getState().attachments).toEqual([]);
});

test("interactive terminal receives only structured arguments and an idle, validated session ID", () => {
  const history = [{ run: { ...finished, providerSessionId: "id-2" }, events: [] }];
  expect(resumeIdFor(cli, history)).toBe("id-2");
  expect(resumeIdFor(cli, [...history, { run, events: [] }])).toBeUndefined();
  expect(terminalArgsFor(cli, "gemini-test", "high", "reviewer", "id-2"))
    .toEqual(["--effort", "high", "--model", "gemini-test", "--agent", "reviewer", "--conversation", "id-2"]);
  expect(terminalArgsFor(cli, "--debug", undefined, "foo | do", "-x")).toBeUndefined();
  expect(terminalArgsFor({ ...cli, id: "codex" }, "gpt-test", undefined, undefined, "id"))
    .toEqual(["--model", "gpt-test", "resume", "id"]);
  expect(terminalArgsFor({ ...cli, id: "claude" }, undefined, undefined, "writer", "id"))
    .toEqual(["--agent", "writer", "--resume", "id"]);
});

test("context uses provider metrics, deduplicates skills and omits internal notes from a compact draft", () => {
  const details: RunDetail[] = [{
    run: { ...finished, inputTokens: 30, cachedInputTokens: 10, outputTokens: 12, estimatedCostUsd: 0.05 },
    events: [
      { type: "thinking", text: "internal", seq: 1, runId: run.id },
      { type: "tool", text: "tool log", seq: 2, runId: run.id },
      { type: "text", text: "response", seq: 3, runId: run.id },
      { type: "native_commands", commands: [{ name: "lint" }], skills: ["lint", "test"], seq: 4, runId: run.id },
    ],
  }, { run: { ...run, prompt: "other draft" }, events: [] }];
  expect(sessionUsage(details)).toMatchObject({ input: 30, output: 12, total: 42, cached: 10, amount: 0.05 });
  expect(latestUpdate(details, "native_commands", "codex")).toBeUndefined();
  expect(nativeCommandList(latestUpdate(details, "native_commands", cli.id)).map((c) => c.name)).toEqual(["lint", "test"]);
  expect(compactTranscript(details)).toBe("Запрос\nRead docs\nОтвет\nresponse");
});

const chatKey = conversationKey("C:/Fixture", "chat");

function queueFixture(fail = false) {
  const sent: RunInput[] = [];
  const bench = setup((method, params) => {
    if (method === "runs.start") {
      sent.push(params);
      if (fail) throw new Error("signal timed out");
      return { ...finished, id: "q" + sent.length, prompt: params.prompt };
    }
    if (method === "runs.get") return { run: { ...finished, id: params.id }, events: [] };
    return [];
  });
  bench.store.setState({
    composer: "first follow-up", attachments: [{ path: "doc", text: "original" }],
    paneRuns: { [chatKey]: [run.id] },
  });
  bench.followUps.enqueue();
  return { bench, sent, queue: () => bench.store.getState().followUps[chatKey] };
}

test("follow-ups run serially on success and never mix attachments or consume a new draft", async () => {
  const { bench, sent, queue } = queueFixture();
  expect(bench.store.getState().composer).toBe("");
  expect(bench.store.getState().attachments).toEqual([]);
  bench.store.setState({ composer: "second follow-up", contextPaths: ["src/example.ts"] });
  bench.followUps.enqueue();
  bench.store.setState({ composer: "still editing", attachments: [{ path: "private", text: "draft" }] });
  expect(sent).toHaveLength(0);
  expect(queue().items).toHaveLength(2);
  bench.core.recordDetail({ run: finished, events: [pending, resolved] });
  await Bun.sleep(0);
  expect(sent.map((s) => s.prompt)).toEqual(["first follow-up", "second follow-up"]);
  expect(sent[0].attachments).toEqual([{ path: "doc", text: "original" }]);
  expect(sent[1].attachments).toBeUndefined();
  expect(sent[1].contextPaths).toEqual(["src/example.ts"]);
  expect(bench.store.getState()).toMatchObject({ composer: "still editing", attachments: [{ path: "private", text: "draft" }] });
  expect(queue()).toBeUndefined();
});

test("editing and removing a queued message cannot overwrite a new draft or cause a later send", async () => {
  const { bench, sent, queue } = queueFixture();
  const id = queue().items[0].id;
  bench.store.setState({ composer: "other" });
  bench.followUps.take(id, true);
  expect(bench.store.getState().composer).toBe("other");
  bench.store.setState({ composer: "" });
  bench.followUps.take(id, true);
  expect(bench.store.getState()).toMatchObject({ composer: "first follow-up", attachments: [{ path: "doc", text: "original" }] });
  bench.followUps.enqueue();
  bench.followUps.take(queue().items[0].id, false);
  bench.core.recordDetail({ run: finished, events: [pending, resolved] });
  await Bun.sleep(0);
  expect(sent).toHaveLength(0);
  expect(queue()).toBeUndefined();
});

test("scope switches and cancelled or failed runs pause all follow-ups, even if the user switches back", async () => {
  for (const change of ["chat", "policy", "plan", "model", "failed", "cancelled"]) {
    const { bench, sent, queue } = queueFixture();
    if (change === "chat") {
      bench.store.setState({ activeConversationId: "another" });
      bench.store.setState({ activeConversationId: "chat" });
    } else if (change === "policy") {
      bench.projectConfirm.current = ({ onConfirm }) => onConfirm();
      bench.setApprovalPolicy("allow-all");
    } else if (change === "plan") bench.setPlanMode(true);
    else if (change === "model") bench.store.setState({ leadModel: "different" });
    const status = change === "failed" || change === "cancelled" ? change : "succeeded";
    bench.core.recordDetail({ run: { ...finished, status }, events: [pending, resolved] });
    await Bun.sleep(0);
    expect(sent).toHaveLength(0);
    expect(queue().paused).toBeTruthy();
    expect(queue().items[0].draft.composer).toBe("first follow-up");
  }
});

test("lost start reply does not replay a queued message", async () => {
  const { bench, sent, queue } = queueFixture(true);
  bench.core.recordDetail({ run: finished, events: [pending, resolved] });
  await Bun.sleep(0);
  bench.store.setState({ composer: "next draft" });
  await Bun.sleep(0);
  expect(sent).toHaveLength(1);
  expect(queue().paused).toBeTruthy();
  expect(queue().items).toHaveLength(1);
  expect(bench.store.getState().composer).toBe("next draft");
});
