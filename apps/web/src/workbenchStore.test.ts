import { expect, test } from "bun:test";
import type { Provider, RunDetail, RunInput, RunSummary } from "@ide/protocol";
import { parseAccessModeArg } from "./components/AccessModePicker";
import { parseEffortArg, resolveSupportedEfforts } from "./components/EffortPicker";
import { buildJudgePrompt, extractRunReplyText } from "./components/JudgeModal";
import { extractMentionQuery } from "./components/MentionMenu";
import { isEnterSubmit } from "./shortcuts";
import { activityAlerts } from "./studio/runtime";
import type { Bridge } from "./bridge";
import { createWorkbench } from "./workbench";
import { matchSlashSuggestions, parseSlashInvocation } from "./slashCommands";
import { clearTerminalSession, readLatestTerminalOutput, recordTerminalOutput, stripAnsi } from "./terminalBuffer";
import {
  estimateContextBudget, formatDurationCompact, isSubagentRunForConversation, paneDisplayTitle,
  resolveAccessMode, resolveLeadProvider, resolveModel, routingTargets, sortSidebarProjects, workspaceLabel,
} from "./workbenchStore";
import type { DockSnapshot } from "./workbenchStore";

test("project labels use only the folder name on Windows and Unix", () => {
  expect(workspaceLabel("C:\\Users\\example\\uya")).toBe("uya");
  expect(workspaceLabel("\\\\server\\share\\uya\\")).toBe("uya");
  expect(workspaceLabel("/work/uya/")).toBe("uya");
  expect(workspaceLabel("/")).toBe("/");
});

const codex: Provider = {
  id: "codex", name: "Codex", kind: "cli", structured: true, terminal: true, available: true,
  models: ["gpt-6.2-sol", "gpt-6.2-astra"], defaultModel: "gpt-6.2-sol",
};
const claude: Provider = {
  id: "claude", name: "Claude Code", kind: "cli", structured: true, terminal: true, available: true,
  models: ["claude-sonnet-4-6", "claude-opus-4-6"],
};
const ollama: Provider = {
  id: "ollama", name: "Ollama", kind: "runtime", structured: true, terminal: true, available: true,
  models: ["llama3.2:latest", "qwen2.5-coder:7b"],
};

test("studio opens globally before project selection, then targets tasks without changing drafts", () => {
  const workbench = createWorkbench();
  workbench.openStudio();
  expect(workbench.store.getState().studioPage).toBe("diagnostics");
  workbench.store.setState({ workspace: { path: "/app", name: "app" }, composer: "unfinished" });
  workbench.openStudio();
  expect(workbench.store.getState().studioPage).toBe("tasks");
  workbench.openStudio("memory");
  expect(workbench.store.getState().studioPage).toBe("memory");
  workbench.closeStudio();
  expect(workbench.store.getState()).toMatchObject({ studioPage: null, composer: "unfinished" });
});

test("studio alerts have stable keys without prompt, command or path content", () => {
  const run = { id: "a", provider: "Fixture", prompt: "hidden", startedAt: 1, status: "running" as const, approvals: [] };
  const request = {
    requestId: "r", runId: run.id, toolName: "shell", toolKind: "shell" as const,
    title: "hidden", command: "hidden", path: "hidden", options: [], createdAt: 2,
  };
  expect(activityAlerts([run])).toEqual([]);
  expect(activityAlerts([{ ...run, approvals: [request] }])).toEqual([{ key: "a/r", message: "Fixture ждёт подтверждения" }]);
  expect(activityAlerts([{ ...run, status: "succeeded" }])).toEqual([{ key: "a", message: "Fixture завершил работу" }]);
});

function workbenchWithRunRecorder() {
  const workbench = createWorkbench();
  const requests: RunInput[] = [];
  const runs: RunSummary[] = [];
  const bridge = {
    rpc: async (method: string, params: RunInput | { id: string }) => {
      if (method === "runs.start" && "providerId" in params) {
        requests.push(params);
        const run: RunSummary = {
          id: `run-${runs.length + 1}`, providerId: params.providerId, prompt: params.prompt,
          conversationId: params.conversationId, broadcastGroupId: params.broadcastGroupId,
          status: "succeeded", startedAt: 1,
        };
        runs.push(run);
        return run;
      }
      if (method === "runs.get" && "id" in params) {
        return { run: runs.find((run) => run.id === params.id), events: [] };
      }
      if (method === "runs.list" || method === "runs.conversations") return [];
      throw new Error(`Unexpected RPC ${method}`);
    },
  } as unknown as Bridge;
  workbench.store.setState({ bridge, workspace: null });
  return { workbench, requests, runs };
}

test("patch previews keep a single creation and never fall back to the open file for a broken diff", () => {
  const workbench = createWorkbench();
  workbench.store.setState({
    workspace: { name: "ide", path: "/ide" }, uiMode: "agent", inspectorFilePath: "open.txt",
  });
  const create = "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+hello\n";
  const remove = "--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n";
  workbench.previewDiffFromCode({ code: create + remove, language: "diff", suggestedPath: "new.txt" });
  expect(workbench.store.getState().inspectorDiffTarget).toBeNull();
  expect(workbench.store.getState().error).toContain("патч");
  workbench.previewDiffFromCode({ code: create, language: "diff", suggestedPath: "new.txt" });
  expect(workbench.store.getState().inspectorDiffTarget).toMatchObject({
    mode: "apply", path: "new.txt", multiFiles: [{ path: "new.txt", isNewFile: true }],
  });
});

test("an explicit lead requires an available structured provider while auto follows the priority", () => {
  const providers = [codex, claude, { ...ollama, structured: false }];
  expect(resolveLeadProvider(providers, "codex")).toBe(codex);
  expect(resolveLeadProvider(providers, "ollama")).toBeUndefined();
  expect(resolveLeadProvider(providers, "removed")).toBeUndefined();
  expect(resolveLeadProvider([{ ...codex, available: false }, claude], "codex")).toBeUndefined();
  expect(resolveLeadProvider(providers, null)).toBe(claude);
  expect(resolveLeadProvider([ollama], undefined)).toBe(ollama);
});

test.each(["single", "team"] as const)("an unavailable lead blocks a %s send and preserves the draft for recovery", async (workMode) => {
  const { workbench, requests } = workbenchWithRunRecorder();
  const contextPaths = ["src/example.ts"];
  workbench.store.setState({
    workMode, providers: [{ ...codex, available: false }, claude], leadProviderId: codex.id,
    leadModel: "gpt-6.2-sol", leadEffort: "max", composer: "Unsent draft", contextPaths,
  });

  await workbench.sendAgentMessage();
  expect(requests).toHaveLength(0);
  expect(workbench.store.getState()).toMatchObject({ composer: "Unsent draft", contextPaths, leadProviderId: codex.id });
  expect(workbench.store.getState().error).toContain("«Codex» недоступен");

  workbench.store.setState({ providers: [codex, claude] });
  await workbench.sendAgentMessage();
  expect(requests[0]).toMatchObject({
    providerId: codex.id, model: "gpt-6.2-sol", effort: "max", prompt: "Unsent draft", contextPaths,
  });
  expect(workbench.store.getState()).toMatchObject({ composer: "", contextPaths: [], error: "" });
});

test("automatic lead selection still routes a draft and changing team members keeps the lead preference", async () => {
  const { workbench, requests } = workbenchWithRunRecorder();
  workbench.store.setState({
    workMode: "team", providers: [{ ...codex, available: false }, claude, ollama],
    leadProviderId: codex.id, leadModel: "gpt-6.2-sol", leadEffort: "max", teamProviderIds: [claude.id, ollama.id],
  });
  workbench.toggleTeamProvider(ollama.id);
  expect(workbench.store.getState()).toMatchObject({
    leadProviderId: codex.id, leadModel: "gpt-6.2-sol", leadEffort: "max", teamProviderIds: [claude.id],
  });
  workbench.store.setState({ leadProviderId: null, composer: "Automatic selection" });
  workbench.toggleTeamProvider(ollama.id);
  expect(workbench.store.getState().leadProviderId).toBeNull();
  await workbench.sendAgentMessage();
  expect(requests[0]).toMatchObject({ providerId: claude.id, model: undefined, effort: undefined });
});

test("comparison ignores the unavailable lead and retrying one contender launches just that provider", async () => {
  const { workbench, requests, runs } = workbenchWithRunRecorder();
  workbench.store.setState({
    workMode: "race", providers: [claude, ollama], leadProviderId: codex.id, composer: "Compare responses",
    raceProviderIds: [claude.id, ollama.id],
  });
  await workbench.sendAgentMessage();
  expect(requests.map(({ providerId }) => providerId)).toEqual([claude.id, ollama.id]);
  expect(requests[0].broadcastGroupId).toBeTruthy();
  expect(requests[1].broadcastGroupId).toBe(requests[0].broadcastGroupId);

  workbench.store.setState({ workMode: "team", composer: "Unsent draft" });
  await workbench.retryAgentRun(runs[1]);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ providerId: ollama.id, orchestratorMode: "direct", prompt: "Compare responses" });
  expect(requests[2].broadcastGroupId).toBeUndefined();
  expect(workbench.store.getState()).toMatchObject({ workMode: "team", composer: "Unsent draft", leadProviderId: codex.id });
});

test("retry and judge stop if their exact provider is unavailable and leave the current draft alone", async () => {
  const { workbench, requests } = workbenchWithRunRecorder();
  const contextPaths = ["src/work-in-progress.ts"];
  const previous: RunSummary = { id: "original", providerId: codex.id, prompt: "Previous question", status: "succeeded", startedAt: 1 };
  workbench.store.setState({
    workMode: "race", providers: [{ ...codex, structured: false }, claude, ollama], leadProviderId: claude.id,
    composer: "Unsent draft", contextPaths, lastBroadcastRunIds: ["candidate-one", "candidate-two"],
    details: {
      "candidate-one": { run: { ...previous, id: "candidate-one", providerId: claude.id }, events: [] },
      "candidate-two": { run: { ...previous, id: "candidate-two", providerId: ollama.id }, events: [] },
    },
  });

  await workbench.retryAgentRun({ ...previous, attachments: [{ name: "diagram.png", kind: "image" }] });
  expect(workbench.store.getState().error).toContain("«Codex» недоступен");
  await workbench.sendAgentMessage(previous.prompt, { providerIdOverride: codex.id });
  expect(workbench.store.getState().error).toContain("«Codex» недоступен");
  await workbench.runJudge({ providerId: codex.id, preset: "review" });
  expect(workbench.store.getState().error).toContain("«Codex» недоступен");
  expect(requests).toHaveLength(0);
  expect(workbench.store.getState()).toMatchObject({ composer: "Unsent draft", contextPaths, leadProviderId: claude.id });
});

test("an exact provider override uses its own default model and effort even when it matches the selected lead", async () => {
  const { workbench, requests } = workbenchWithRunRecorder();
  workbench.store.setState({
    workMode: "race", providers: [codex, claude], leadProviderId: codex.id,
    leadModel: "gpt-6.2-sol", leadEffort: "max", composer: "Unsent draft",
  });
  await workbench.sendAgentMessage("Run on the original defaults", { providerIdOverride: codex.id });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ providerId: codex.id, model: undefined, effort: undefined, orchestratorMode: "direct" });
  expect(workbench.store.getState()).toMatchObject({
    workMode: "race", leadProviderId: codex.id, leadModel: "gpt-6.2-sol", leadEffort: "max", composer: "Unsent draft",
  });
});

test("resolveModel allows CLI default, presets, and custom model IDs while confining local runtimes", () => {
  expect(resolveModel(codex, undefined)).toBeUndefined();
  expect(resolveModel(codex, "gpt-6.2-astra")).toBe("gpt-6.2-astra");
  expect(resolveModel(codex, "custom-model-v9")).toBe("custom-model-v9");
  expect(resolveModel({ ...codex, unlistedConfiguredModel: "stale" }, "stale")).toBeUndefined();
  expect(resolveModel(ollama, undefined)).toBe("llama3.2:latest");
  expect(resolveModel(ollama, "qwen2.5-coder:7b")).toBe("qwen2.5-coder:7b");
  expect(resolveModel(ollama, "deleted-model")).toBe("llama3.2:latest");
});

test("paneDisplayTitle reflects provider, model version, and terminal mode", () => {
  expect(paneDisplayTitle(codex, {}, 0)).toBe("Codex");
  expect(paneDisplayTitle(codex, { model: "gpt-6.2-sol" }, 0)).toBe("Codex · gpt-6.2-sol");
  expect(paneDisplayTitle(claude, { model: "anthropic/claude-opus-4-6" }, 1)).toBe("Claude Code · claude-opus-4-6");
  expect(paneDisplayTitle(codex, { mode: "terminal" }, 0)).toBe("Codex (TUI)");
});

test("comparison participant selection stores two to four available models and replaces stale IDs", () => {
  const workbench = createWorkbench();
  const five = ["one", "two", "three", "four", "five"];
  workbench.store.setState({
    providers: five.map((id) => ({ ...codex, id })),
    raceProviderIds: ["removed", "one"],
  });
  workbench.setRaceProviders(["two", "one", "removed", "two"]);
  expect(workbench.store.getState().raceProviderIds).toEqual(["two", "one"]);
  workbench.setRaceProviders(["two"]);
  workbench.setRaceProviders(five);
  expect(workbench.store.getState().raceProviderIds).toEqual(["two", "one"]);
  workbench.setRaceProviders(five.slice(0, 4));
  expect(workbench.store.getState().raceProviderIds).toEqual(five.slice(0, 4));
});

test("routingTargets remembers lastChatPaneId and respects broadcast target subsets", () => {
  const dock: DockSnapshot = {
    chatPanes: [
      { id: "run-1", config: { providerId: "codex" } },
      { id: "run-2", config: { providerId: "claude" } },
    ],
    activePaneId: "editor:README.md",
    lastChatPaneId: "run-2",
  };
  const single = routingTargets([codex, claude], dock, false);
  expect(single.selected?.id).toBe("run-2");
  expect(single.destinations.map((p) => p.id)).toEqual(["run-2"]);

  const all = routingTargets([codex, claude], dock, true, []);
  expect(all.destinations.map((p) => p.id)).toEqual(["run-1", "run-2"]);

  const subset = routingTargets([codex, claude], dock, true, ["run-2"]);
  expect(subset.destinations.map((p) => p.id)).toEqual(["run-2"]);
});

test("slash command matching and parsing handles aliases and arguments", () => {
  expect(matchSlashSuggestions("/mo").map((c) => c.name)).toEqual(["mode", "model"]);
  expect(parseSlashInvocation("/clear")).toEqual({
    command: expect.objectContaining({ name: "new" }),
    arg: "",
  });
  expect(parseSlashInvocation("/model claude-opus-4-6")).toEqual({
    command: expect.objectContaining({ name: "model" }),
    arg: "claude-opus-4-6",
  });
  expect(parseSlashInvocation("/effort max")).toEqual({
    command: expect.objectContaining({ name: "effort" }),
    arg: "max",
  });
  expect(parseSlashInvocation("/judge")).toEqual({
    command: expect.objectContaining({ name: "judge" }),
    arg: "",
  });
  expect(parseSlashInvocation("/unknown-prompt")).toBeNull();
});

test("EffortPicker helpers resolve per-model efforts and parse user aliases", () => {
  const provider: Provider = {
    ...codex,
    supportedEfforts: ["low", "medium", "high"],
    modelEfforts: { "gpt-6.2-sol": ["low", "medium", "high", "xhigh", "max"] },
  };
  expect(resolveSupportedEfforts(provider, "gpt-6.2-sol")).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(resolveSupportedEfforts(provider, "other")).toEqual(["low", "medium", "high"]);
  expect(parseEffortArg("auto")).toBe("auto");
  expect(parseEffortArg("med")).toBe("medium");
  expect(parseEffortArg("min")).toBe("minimal");
  expect(parseEffortArg("xhigh")).toBe("xhigh");
  expect(parseEffortArg("invalid")).toBeNull();
});

test("extractMentionQuery detects @ mentions at start or after whitespace", () => {
  expect(extractMentionQuery("@git", 4)).toEqual({ start: 0, query: "git" });
  expect(extractMentionQuery("fix @src/App", 12)).toEqual({ start: 4, query: "src/App" });
  expect(extractMentionQuery("email user@example.com", 22)).toBeNull();
});

test("estimateContextBudget sums files, attachments, selection, and optional project rules", () => {
  const budget = estimateContextBudget({
    contextPaths: ["src/a.ts"],
    contextSizes: { "src/a.ts": 4000 },
    attachments: [{ path: "@git-diff", text: "a".repeat(2000) }],
    selection: { path: "src/a.ts", text: "b".repeat(1000), revision: "r1" },
    projectRules: [{ path: "AGENTS.md", bytes: 1000 }],
    includeProjectRules: true,
  });
  expect(budget.bytes).toBe(8000);
  expect(budget.approxTokens).toBe(2000);

  const withoutRules = estimateContextBudget({
    contextPaths: ["src/a.ts"],
    contextSizes: { "src/a.ts": 4000 },
    attachments: [],
    selection: null,
    projectRules: [{ path: "AGENTS.md", bytes: 1000 }],
    includeProjectRules: false,
  });
  expect(withoutRules.bytes).toBe(4000);
});

test("Judge helpers extract latest attempt text and format cross-review prompt", () => {
  const detail: RunDetail = {
    run: {
      id: "r1",
      providerId: "claude",
      providerName: "Claude Code",
      prompt: "Explain race condition",
      status: "succeeded",
      startedAt: 1000,
    },
    events: [
      { runId: "r1", seq: 1, type: "status", run: { id: "r1", providerId: "codex", prompt: "Explain race condition", status: "running", startedAt: 1000 } },
      { runId: "r1", seq: 2, type: "text", text: "stale attempt" },
      { runId: "r1", seq: 3, type: "status", run: { id: "r1", providerId: "claude", prompt: "Explain race condition", status: "running", startedAt: 1000 } },
      { runId: "r1", seq: 4, type: "text", text: "Final " },
      { runId: "r1", seq: 5, type: "text", text: "answer" },
    ],
  };
  expect(extractRunReplyText(detail)).toBe("Final answer");
  const prompt = buildJudgePrompt("review", "Explain race condition", [
    { label: "Claude Code", text: "Final answer" },
    { label: "Codex", text: "Second answer" },
  ]);
  expect(prompt).toContain("Original Request");
  expect(prompt).toContain("### Candidate 1: Claude Code");
  expect(prompt).toContain("### Candidate 2: Codex");

  const hugePrompt = buildJudgePrompt("synthesize", "Summarize", [
    { label: "A", text: "x".repeat(180_000) },
    { label: "B", text: "y".repeat(180_000) },
  ]);
  expect(hugePrompt.length).toBeLessThan(256_000);
  expect(hugePrompt).toContain("[...truncated for review budget...]");
});

test("terminalBuffer strips ANSI escape codes and tracks latest session output", () => {
  expect(stripAnsi("\x1b[31mError:\x1b[0m failed")).toBe("Error: failed");
  recordTerminalOutput("term-test-1", "Shell", "\x1b[32mPASS\x1b[0m line 1\r\nline 2\n");
  const snap = readLatestTerminalOutput();
  expect(snap?.title).toBe("Shell");
  expect(snap?.text).toBe("PASS line 1\nline 2");
  clearTerminalSession("term-test-1");
});

test("resolveAccessMode respects agent and read-only modes with or without a workspace and falls back for chat-only providers", () => {
  const agentProvider: Provider = { ...codex, supportedModes: ["isolated", "read-only", "agent"] };
  const chatOnlyProvider: Provider = { ...ollama, supportedModes: ["isolated"] };

  expect(resolveAccessMode(agentProvider, undefined, true)).toBe("agent");
  expect(resolveAccessMode(agentProvider, "read-only", true)).toBe("read-only");
  expect(resolveAccessMode(agentProvider, "agent", true)).toBe("agent");
  expect(resolveAccessMode(agentProvider, "agent", false)).toBe("agent");
  expect(resolveAccessMode(agentProvider, "isolated", false)).toBe("isolated");
  expect(resolveAccessMode(chatOnlyProvider, "agent", true)).toBe("isolated");
  expect(parseAccessModeArg("explore")).toBe("read-only");
  expect(parseAccessModeArg("agent")).toBe("agent");
  expect(parseAccessModeArg("chat")).toBe("isolated");
  expect(parseAccessModeArg("invalid")).toBeUndefined();
});

test("formatDurationCompact formats sub-second ms and multi-second durations cleanly", () => {
  expect(formatDurationCompact(420)).toBe("420 ms");
  expect(formatDurationCompact(6686)).toBe("6.7 s");
});

test("v0.4.0 slash commands parse cleanly", () => {
  expect(parseSlashInvocation("/mode agent")).toEqual({
    command: expect.objectContaining({ name: "mode" }),
    arg: "agent",
  });
  expect(parseSlashInvocation("/arena on")).toEqual({
    command: expect.objectContaining({ name: "arena" }),
    arg: "on",
  });
  expect(parseSlashInvocation("/search worktree")).toEqual({
    command: expect.objectContaining({ name: "search" }),
    arg: "worktree",
  });
  expect(parseSlashInvocation("/verify bun test")).toEqual({
    command: expect.objectContaining({ name: "verify" }),
    arg: "bun test",
  });
  expect(parseSlashInvocation("/undo")).toEqual({
    command: expect.objectContaining({ name: "undo" }),
    arg: "",
  });
});

test("sortSidebarProjects orders purely by latest conversation activity without jumping on folder click", () => {
  const activity = new Map([
    ["/work/ide", 3000],
    ["/work/bazis", 2000],
    ["/work/soup", 1000],
  ]);

  // Clicking /work/soup changes recentWorkspaces order, NOT conversation timestamps -> order stays identical.
  expect(sortSidebarProjects(["/work/soup", "/work/ide", "/work/bazis"], activity))
    .toEqual(["/work/ide", "/work/bazis", "/work/soup"]);
  expect(sortSidebarProjects(["/work/bazis", "/work/soup", "/work/ide"], activity))
    .toEqual(["/work/ide", "/work/bazis", "/work/soup"]);

  // Projects without chats yet break ties alphabetically at the bottom.
  expect(sortSidebarProjects(["/work/zeta", "/work/alpha", "/work/soup", "/work/ide"], activity))
    .toEqual(["/work/ide", "/work/soup", "/work/alpha", "/work/zeta"]);
});

test("isSubagentRunForConversation matches only subagents from the active chat and workspace", () => {
  expect(isSubagentRunForConversation(
    { workspacePath: "/work/ide", conversationId: "sub_conv-123_codex-1" },
    "/work/ide",
    "conv-123",
  )).toBe(true);

  expect(isSubagentRunForConversation(
    { workspacePath: "/work/ide", conversationId: "sub_conv-999_codex-1" },
    "/work/ide",
    "conv-123",
  )).toBe(false);

  expect(isSubagentRunForConversation(
    { workspacePath: "/work/other", conversationId: "sub_conv-123_codex-1" },
    "/work/ide",
    "conv-123",
  )).toBe(false);

  // Legacy runs without a conversationId must not leak into unrelated chats.
  expect(isSubagentRunForConversation(
    { workspacePath: "/work/ide", conversationId: undefined },
    "/work/ide",
    "conv-123",
  )).toBe(false);
});

test("resolveAccessMode never escalates permissions when requested mode is unsupported", () => {
  const agentAndIsolatedOnly: Provider = { ...codex, supportedModes: ["isolated", "agent"] };
  expect(resolveAccessMode(agentAndIsolatedOnly, "read-only", true)).toBe("isolated");
  expect(resolveAccessMode(agentAndIsolatedOnly, "isolated", true)).toBe("isolated");
});

test("isEnterSubmit blocks IME composition even when metaKey or ctrlKey is pressed", () => {
  const makeEvent = (overrides: Partial<React.KeyboardEvent<HTMLTextAreaElement>>) => ({
    key: "Enter",
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    keyCode: 13,
    nativeEvent: { isComposing: false },
    ...overrides,
  }) as unknown as React.KeyboardEvent<HTMLTextAreaElement>;

  expect(isEnterSubmit(makeEvent({}))).toBe(true);
  expect(isEnterSubmit(makeEvent({ shiftKey: true }))).toBe(false);
  expect(isEnterSubmit(makeEvent({ metaKey: true }))).toBe(true);
  expect(isEnterSubmit(makeEvent({ metaKey: true, nativeEvent: { isComposing: true } as KeyboardEvent }))).toBe(false);
  expect(isEnterSubmit(makeEvent({ keyCode: 229 }))).toBe(false);
});

test("attachment and work-mode slash commands parse cleanly", () => {
  expect(parseSlashInvocation("/attach")).toEqual({
    command: expect.objectContaining({ name: "attach" }),
    arg: "",
  });
  expect(parseSlashInvocation("/file")).toEqual({
    command: expect.objectContaining({ name: "attach" }),
    arg: "",
  });
  expect(parseSlashInvocation("/team")).toEqual({
    command: expect.objectContaining({ name: "team" }),
    arg: "",
  });
  expect(parseSlashInvocation("/single")).toEqual({
    command: expect.objectContaining({ name: "single" }),
    arg: "",
  });
  expect(parseSlashInvocation("/race")).toEqual({
    command: expect.objectContaining({ name: "arena" }),
    arg: "",
  });
});

test("changing chats clears attached native files", async () => {
  const workbench = createWorkbench();
  const file = { id: "archive", name: "sample.zip", path: "/fixture/sample.zip", bytes: 64 };
  const bridge = { rpc: async () => [] } as unknown as Bridge;
  workbench.store.setState({ bridge, fileAttachments: [file] });
  await workbench.openThread({
    id: "another-chat", title: "Another chat", providerId: "fixture", workspacePath: null,
    lastRunAt: 0, lastStatus: "succeeded", turnCount: 1,
  });
  expect(workbench.store.getState().fileAttachments).toEqual([]);
});

test.each(["native", "core", "lost reply"] as const)("closing a project handles %s failure without granting access again", async (failure) => {
  const workbench = createWorkbench();
  const workspace = { name: "fixture", path: "/fixture" };
  const calls: string[] = [];
  let manualRetry = false;
  let nativeActive = true;
  let coreActive = true;
  const bridge = {
    deactivateFolder: async (path: string) => {
      expect(path).toBe(workspace.path);
      calls.push("deactivate");
      if (!manualRetry && failure === "native") throw new Error("close failed");
      nativeActive = false;
    },
    rpc: async (method: string, params: { path?: string }) => {
      calls.push(method);
      if (method === "workspace.close") {
        expect(params.path).toBe(workspace.path);
        if (!manualRetry && failure === "core") throw new Error("close failed");
        const wasActive = coreActive;
        coreActive = false;
        if (wasActive && failure === "lost reply") throw new Error("response lost");
      }
      return null;
    },
  } as unknown as Bridge;
  workbench.store.setState({ bridge, workspace, composer: "unsent message" });
  const closeOrder = ["deactivate", "runs.closeSession", "workspace.close"];
  const frame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 0;
  try {
    await workbench.closeProject();
    expect(calls).toEqual(failure === "native" ? ["deactivate"] : [...closeOrder, "workspace.close"]);
    if (failure !== "lost reply") {
      const error = failure === "core" ? "close failed Повторите закрытие или откройте папку заново." : "close failed";
      expect(workbench.store.getState()).toMatchObject({ workspace, composer: "unsent message", error, choosingProject: false });
      expect(nativeActive).toBe(failure === "native");
      expect(coreActive).toBe(true);
      calls.length = 0;
      manualRetry = true;
      await workbench.closeProject();
      expect(calls).toEqual(closeOrder);
    }
    expect(nativeActive).toBe(false);
    expect(coreActive).toBe(false);
    expect(workbench.store.getState()).toMatchObject({ workspace: null, composer: "", error: "", choosingProject: false });
  } finally {
    if (frame) globalThis.requestAnimationFrame = frame;
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  }
});


test("manual CLI sessions retain argument boundaries and are separate from shell command execution", () => {
  const workbench = createWorkbench();
  const provider = { ...codex, command: "/tools with spaces/codex", terminalArgs: ["--profile", "my profile"] };
  const workspace = { name: "project-one", path: "/project-one" };
  workbench.store.setState({ bridge: {} as Bridge, workspace, providers: [provider] });
  expect(workbench.openProviderTerminal("missing")).toBe(false);
  expect(workbench.openProviderTerminal(provider.id)).toBe(true);
  const [cli] = workbench.store.getState().terminalSessions;
  expect(cli).toMatchObject({ title: provider.name, program: provider.command, args: provider.terminalArgs, cwd: workspace.path });

  workbench.toggleTerminalDrawer();
  expect(workbench.store.getState().terminalOpen).toBe(false);
  workbench.openProviderTerminal(provider.id);
  expect(workbench.store.getState().terminalSessions).toEqual([cli!]);

  workbench.runInTerminal("echo check");
  const { terminalSessions, activeTerminalSessionId, pendingTerminalCommand } = workbench.store.getState();
  expect(terminalSessions).toHaveLength(2);
  expect(terminalSessions.find((tab) => tab.id === activeTerminalSessionId)).toMatchObject({ title: "Оболочка", cwd: workspace.path });
  expect(terminalSessions.find((tab) => tab.id === activeTerminalSessionId)?.program).toBeUndefined();
  expect(pendingTerminalCommand?.command).toBe("echo check");

  workbench.store.setState({ workspace: { name: "project-two", path: "/project-two" } });
  workbench.openProviderTerminal(provider.id);
  expect(workbench.store.getState().terminalSessions.map((tab) => tab.cwd)).toEqual(["/project-one", "/project-one", "/project-two"]);
  workbench.closeTerminalSession(workbench.store.getState().activeTerminalSessionId!);
  expect(workbench.store.getState().terminalSessions).toEqual(terminalSessions);
  expect(workbench.store.getState().terminalOpen).toBe(false);

  workbench.store.setState({ uiMode: "classic" });
  expect(workbench.openProviderTerminal(provider.id)).toBe(true);
  expect(workbench.store.getState().uiMode).toBe("classic");
  expect(workbench.store.getState().terminalOpen).toBe(true);
  workbench.openWorkspaceTerminal();
  expect(workbench.store.getState().terminalOpen).toBe(true);
  const classicShell = workbench.store.getState().activeTerminalSessionId;
  expect(workbench.store.getState().terminalSessions.find((tab) => tab.id === classicShell)?.program).toBeUndefined();
  workbench.runInTerminal("echo classic");
  expect(workbench.store.getState()).toMatchObject({ activeTerminalSessionId: classicShell, pendingTerminalCommand: { command: "echo classic" } });
});

test("normal terminal actions share the side panel and restore the active inspector", async () => {
  const workbench = createWorkbench();
  const workspace = { name: "project", path: "/project" };
  workbench.store.setState({ workspace, bridge: {} as Bridge, rightPanelOpen: true, rightPanelView: "git" });
  for (const uiMode of ["agent", "classic"] as const) {
    workbench.setUiMode(uiMode);
    expect(await workbench.executeSlashCommand("/terminal")).toBe(true);
    const { activeTerminalSessionId } = workbench.store.getState();
    expect(workbench.store.getState()).toMatchObject({ terminalOpen: true, rightPanelOpen: true, rightPanelView: "git" });
    expect(await workbench.executeSlashCommand("/terminal")).toBe(true);
    expect(workbench.store.getState()).toMatchObject({ terminalOpen: false, rightPanelOpen: true, rightPanelView: "git" });
    workbench.openWorkspaceTerminal();
    expect(workbench.store.getState().activeTerminalSessionId).toBe(activeTerminalSessionId);
    workbench.toggleRightPanel("git");
    expect(workbench.store.getState()).toMatchObject({ terminalOpen: false, rightPanelOpen: true, rightPanelView: "git" });
    expect(workbench.store.getState().terminalSessions).toHaveLength(1);
  }
  workbench.setUiMode("agent");
  workbench.openWorkspaceTerminal();
  workbench.openFileInApp("demo.ts");
  expect(workbench.store.getState()).toMatchObject({ terminalOpen: false, rightPanelOpen: true, rightPanelView: "file" });
  workbench.toggleTerminalDrawer();
  workbench.setRightPanelView("search");
  expect(workbench.store.getState()).toMatchObject({ terminalOpen: false, rightPanelView: "search" });
});

test("unified side pane supports multiple terminal tabs and closes cleanly", () => {
  const workbench = createWorkbench();
  const workspace = { name: "ide", path: "/ide" };
  workbench.store.setState({ workspace, bridge: {} as Bridge, rightPanelOpen: true, rightPanelView: "overview" });
  workbench.openWorkspaceTerminal();
  workbench.addWorkspaceTerminalSession();
  expect(workbench.store.getState().terminalSessions).toHaveLength(2);
  expect(workbench.store.getState().terminalSessions[1]?.title).toBe("ide 2");
  expect(workbench.store.getState().terminalOpen).toBe(true);
  workbench.closeRightSidePane();
  expect(workbench.store.getState()).toMatchObject({ terminalOpen: false, rightPanelOpen: false });
  expect(workbench.store.getState().terminalSessions).toHaveLength(2);
});

test("terminal context stays in the project that produced it", () => {
  recordTerminalOutput("terminal-a", "CLI", "a", "/project-a");
  recordTerminalOutput("terminal-b", "Shell", "b", "/project-b");
  try {
    expect(readLatestTerminalOutput(80, "/project-a")?.text).toBe("a");
    expect(readLatestTerminalOutput(80, "/project-b")?.text).toBe("b");
    expect(readLatestTerminalOutput(80, "/untouched")).toBeNull();
  } finally {
    clearTerminalSession("terminal-a");
    clearTerminalSession("terminal-b");
  }
});

test("the agent remembers access per folder and keeps legacy restrictions until explicitly reset", async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map([["uya:agent-prefs:v1", JSON.stringify({ permissionMode: "read-only" })]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });
  const bridge = {
    prepareRecentFolder: async (path: string) => path,
    activateFolder: async () => {},
    listRecentFolders: async () => [],
    rpc: async (method: string, params: { path?: string }) => method === "workspace.open"
      ? { path: params.path, name: params.path }
      : [],
  } as unknown as Bridge;

  try {
    const first = createWorkbench();
    first.store.setState({ bridge });
    expect(first.store.getState().permissionMode).toBe("read-only");
    first.setPermissionMode("isolated");
    await first.pickProject(false, "/project-a");
    expect(first.store.getState()).toMatchObject({ permissionMode: "read-only", permissionModeExplicit: true });
    first.setPermissionMode("agent");
    await first.pickProject(false, "/project-b");
    expect(first.store.getState().permissionMode).toBe("read-only");
    first.setPermissionMode(undefined);

    const next = createWorkbench();
    next.store.setState({ bridge });
    expect(next.store.getState()).toMatchObject({ permissionMode: "isolated", permissionModeExplicit: true });
    await next.pickProject(false, "/project-b");
    expect(next.store.getState().permissionModeExplicit).toBe(false);
    await next.pickProject(false, "/project-a");
    expect(next.store.getState()).toMatchObject({ permissionMode: "agent", permissionModeExplicit: true });
    await next.pickProject(false, "/untouched");
    expect(next.store.getState()).toMatchObject({ permissionMode: "read-only", permissionModeExplicit: true });
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
