import { expect, test } from "bun:test";
import type { ArenaSummary, Provider, RunDetail, RunInput, RunSummary } from "@ide/protocol";
import { parseAccessModeArg } from "./sessionControls";
import { parseEffortArg, resolveSupportedEfforts } from "./components/EffortPicker";
import { buildJudgePrompt, extractRunReplyText } from "./components/JudgeModal";
import { extractMentionQuery } from "./components/MentionMenu";
import { isEnterSubmit, shortcutKey } from "./shortcuts";
import { taskChatText, taskTextFields } from "./studio/taskText";
import { readConversationMarkdown } from "./conversationMarkdown";
import { activityAlerts } from "./studio/runtime";
import type { Bridge } from "./bridge";
import { createWorkbench } from "./workbench";
import { matchSlashSuggestions, parseSlashInvocation } from "./slashCommands";
import { clearTerminalSession, readLatestTerminalOutput, recordTerminalOutput, stripAnsi } from "./terminalBuffer";
import {
  conversationKey, draftTitle, estimateContextBudget, formatDurationCompact, isSubagentRunForConversation, paneDisplayTitle,
  resolveRaceProviders, switchAgentDraft, visibleSidebarChats,
  resolveAccessMode, resolveLeadProvider, resolveModel, routingTargets, sortSidebarProjects, workspaceLabel,
} from "./workbenchStore";
import type { DockSnapshot } from "./workbenchStore";

test("collapsed project keeps its active chat in view without reordering other chats", () => {
  const threads = Array.from({ length: 9 }, (_, i) => ({ id: String(i) }));
  expect(visibleSidebarChats(threads, false, "8").map(({ id }) => id)).toEqual(["0", "1", "2", "3", "4", "8"]);
  expect(visibleSidebarChats(threads, false, "3")).toEqual(threads.slice(0, 6));
  expect(visibleSidebarChats(threads, false)).toEqual(threads.slice(0, 6));
  expect(visibleSidebarChats(threads, true, "8")).toHaveLength(9);
});

test("opening chat search reveals the sidebar even when it was already visible", () => {
  const workbench = createWorkbench();
  workbench.store.setState({ leftSidebarOpen: false });
  workbench.openChatSearch();
  workbench.openChatSearch();
  expect(workbench.store.getState()).toMatchObject({ leftSidebarOpen: true, chatSearchRequested: true });
});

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
          conversationId: params.conversationId, broadcastGroupId: params.broadcastGroupId, model: params.model,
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

test("agent drafts round-trip locally without forwarding contextual attachments or creating runs", async () => {
  const w = createWorkbench();
  w.store.setState({
    uiMode: "agent", activeConversationId: "initial", composer: "  first\n", attachments: [{ path: "a", text: "private" }],
    contextPaths: ["a"], contextSizes: { a: 8 }, template: { text: "first", revision: "rev" },
  });
  w.startNewThread();
  const second = w.store.getState().activeConversationId;
  const firstKey = conversationKey(null, "initial");
  expect(w.store.getState()).toMatchObject({ composer: "", attachments: [], contextPaths: [], contextSizes: {}, template: null });
  expect(w.store.getState().agentDrafts[firstKey].text).toBe("  first\n");
  expect(JSON.stringify(w.store.getState().agentDrafts)).not.toContain("private");
  w.store.setState({ composer: "second" });
  await w.openThread({ workspacePath: null, id: "initial" });
  expect(w.store.getState().composer).toBe("  first\n");
  expect(w.store.getState().agentDrafts[firstKey]).toBeUndefined();
  expect(w.store.getState().agentDrafts[conversationKey(null, second)].text).toBe("second");
  w.store.setState({ composer: "   " });
  await w.openThread({ workspacePath: null, id: second });
  expect(w.store.getState()).toMatchObject({ composer: "second", agentDrafts: {} });
});

test("draft identity includes the project even when conversation IDs match", () => {
  const { store } = createWorkbench();
  const a = { path: "/a", name: "a" }, b = { path: "/b", name: "b" };
  store.setState({ workspace: a, activeConversationId: "same", composer: "in A" });
  store.setState((s) => ({ ...switchAgentDraft(s, b.path, "same"), workspace: b }));
  expect(store.getState().composer).toBe("");
  store.setState({ composer: "in B" });
  store.setState((s) => ({ ...switchAgentDraft(s, a.path, "same"), workspace: a }));
  expect(store.getState().composer).toBe("in A");
  expect(store.getState().agentDrafts[conversationKey("/b", "same")].text).toBe("in B");
  expect(draftTitle("\n  ## Report\nsecond line")).toBe("Report");
  expect(draftTitle("  ")).toBe("Новый черновик");
});

test("deleting or overwriting text waits for confirmation and ignores stale requests", async () => {
  const w = createWorkbench();
  let confirm: (() => void) | undefined;
  w.projectConfirm.current = (request) => { confirm = request.onConfirm; };
  w.store.setState({ activeConversationId: "a", composer: "original" });
  w.editPromptInComposer("replacement");
  expect(w.store.getState().composer).toBe("original");
  w.store.setState({ composer: "newer" });
  confirm!();
  expect(w.store.getState().composer).toBe("newer");
  w.startNewThread();
  const key = conversationKey(null, "a");
  const draft = w.store.getState().agentDrafts[key];
  w.discardDraft(draft);
  expect(w.store.getState().agentDrafts[key]).toBe(draft);
  await w.openThread(draft);
  w.store.setState({ composer: "revised" });
  w.startNewThread();
  confirm!();
  expect(w.store.getState().agentDrafts[key].text).toBe("revised");
  w.discardDraft(draft);
  confirm!();
  expect(w.store.getState().agentDrafts[key]).toBeUndefined();
});

test("templates append once in agent mode without silently changing models or permissions", () => {
  const { workbench: w, requests } = workbenchWithRunRecorder();
  w.store.setState({ composer: "my draft", permissionMode: "read-only", leadProviderId: codex.id, workMode: "single" });
  w.openPromptLibrary();
  expect(w.store.getState()).toMatchObject({ uiMode: "agent", promptLibraryOpen: true });
  const template = { text: "additional instructions", revision: "r1", providerId: claude.id };
  w.applyPrompt(template);
  w.applyPrompt(template);
  expect(w.store.getState()).toMatchObject({
    composer: "my draft\n\nadditional instructions", leadProviderId: codex.id, permissionMode: "read-only",
    workMode: "single", template: null, promptLibraryOpen: false,
  });
  w.store.setState({ composer: "" });
  w.applyPrompt(template);
  expect(w.store.getState().template).toEqual(template);
  expect(requests).toHaveLength(0);
});

test("creating a task is scoped, reversible and preserves the full original chat text", () => {
  const { workbench: w, requests } = workbenchWithRunRecorder();
  const text = "## Новая задача\n\nОписание\n1. Проверить\n2. Сравнить";
  w.createTaskFromText(text);
  expect(w.store.getState().taskSeed).toBeNull();
  w.store.setState({ workspace: { path: "/p", name: "p" }, composer: text });
  w.createTaskFromText(text);
  expect(w.store.getState()).toMatchObject({ studioPage: "tasks", taskSeed: { workspacePath: "/p", text } });
  w.closeStudio();
  expect(w.store.getState().taskSeed).toBeNull();
  expect(taskTextFields(text).title).toBe("Новая задача");
  for (const source of [text, "Короткая задача", "Нужна проверка. Сначала покажи план.", "a".repeat(94) + "😀".repeat(4100)]) {
    const fields = taskTextFields(source);
    expect(fields.title.length).toBeLessThanOrEqual(96);
    expect(fields.title).not.toMatch(/[\uD800-\uDBFF]…$/);
    expect(taskChatText(fields)).toBe(source);
  }
  w.insertInComposer(taskChatText(taskTextFields(text)));
  expect(w.store.getState().composer).toBe(text);
  expect(requests).toHaveLength(0);
});

test("shortcuts use physical keys on Cyrillic layouts and respect Latin layouts", () => {
  expect(shortcutKey({ key: "Л", code: "KeyK" })).toBe("k");
  expect(shortcutKey({ key: "б", code: "Comma" })).toBe(",");
  expect(shortcutKey({ key: ".", code: "Slash" })).toBe("/");
  expect(shortcutKey({ key: "ю", code: "Period" })).toBe(".");
  expect(shortcutKey({ key: "z", code: "KeyY" })).toBe("z");
});

test("a missing comparison participant or incompatible media never silently changes recipients", async () => {
  const { workbench: w, requests } = workbenchWithRunRecorder();
  const providers = [{ ...codex, supportsImageInput: true }, { ...claude, supportsImageInput: true }, ollama];
  expect(resolveRaceProviders(providers, ["gone", "claude"])).toEqual([providers[1]]);
  w.store.setState({ providers, workMode: "race", raceProviderIds: ["codex", "gone", "claude"], composer: "Compare" });
  await w.sendAgentMessage();
  expect(w.store.getState().error).toContain("недоступна");
  w.store.setState({
    raceProviderIds: ["codex", "ollama", "claude"],
    mediaAttachments: [{ kind: "image", name: "a.png", mimeType: "image/png", bytes: 1, dataBase64: "AA==" }],
  });
  await w.sendAgentMessage();
  expect(requests).toHaveLength(0);
  expect(w.store.getState().error).toContain("Ollama");
  expect(w.store.getState().composer).toBe("Compare");
  expect(w.store.getState().mediaAttachments).toHaveLength(1);
});

test("team lead changes and comparison selection are independent; continuing reuses the exact conversation", async () => {
  const { workbench: w, requests, runs } = workbenchWithRunRecorder();
  w.store.setState({ providers: [codex, claude, ollama], leadProviderId: null, teamProviderIds: [], composer: "Compare", workMode: "race" });
  w.toggleTeamProvider(claude.id);
  w.setRaceProviders([ollama.id, codex.id]);
  expect(w.store.getState()).toMatchObject({ leadProviderId: codex.id, teamProviderIds: [codex.id, ollama.id] });
  await w.sendAgentMessage();
  expect(requests.map((r) => r.providerId)).toEqual([ollama.id, codex.id]);
  w.continueComparison(runs[0]);
  expect(w.store.getState()).toMatchObject({ workMode: "single", leadProviderId: ollama.id, activeConversationId: runs[0].conversationId });
  expect(requests).toHaveLength(2);
});

test("explicit comparison models survive reordered provider lists, and stale models block the entire send", async () => {
  const { workbench: w, requests } = workbenchWithRunRecorder();
  w.store.setState({ providers: [codex, ollama, claude], composer: "Compare", workMode: "race" });
  w.setRaceProviders(["ollama", "codex"], { ollama: "qwen2.5-coder:7b", codex: "gpt-6.2-astra", claude: "unused" });
  expect(w.store.getState().raceModels).toEqual({ ollama: "qwen2.5-coder:7b", codex: "gpt-6.2-astra" });
  w.store.setState({ providers: [claude, codex, { ...ollama, models: ["other"] }] });
  await w.sendAgentMessage();
  expect(w.store.getState().error).toContain("недоступна");
  expect(w.store.getState().composer).toBe("Compare");
  expect(requests).toHaveLength(0);
  w.store.setState({ providers: [claude, ollama, codex] });
  await w.sendAgentMessage();
  expect(requests.map((r) => [r.providerId, r.model])).toEqual([["ollama", "qwen2.5-coder:7b"], ["codex", "gpt-6.2-astra"]]);
  const opened: string[] = [];
  w.teamDialog.current = (target) => opened.push(target);
  w.openRaceModal();
  w.executeSlashCommand("/team config");
  expect(opened).toEqual(["race", "team"]);
  w.setRaceProviders(["ollama", "codex"]);
  expect(w.store.getState().raceModels).toEqual({});
});

test("review is a separate read-only conversation that leaves the user's draft and files untouched", async () => {
  const { workbench: w, requests, runs } = workbenchWithRunRecorder();
  w.store.setState({ uiMode: "agent", workMode: "race", providers: [codex, { ...claude, supportedModes: ["read-only", "agent"] }],
    composer: "Compare approaches", activeConversationId: "original" });
  await w.sendAgentMessage();
  w.store.setState({ composer: "unrelated", contextPaths: ["private.md"], includeWorkspaceMap: true });
  await w.runJudge({ providerId: claude.id, model: "claude-opus-4-6", preset: "synthesize" });
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ providerId: claude.id, model: "claude-opus-4-6", accessMode: "read-only",
    orchestratorMode: "direct", includeWorkspaceMap: false, includeProjectRules: false });
  expect(requests[2].contextPaths).toBeUndefined();
  expect(requests[2].prompt).toContain("Compare approaches");
  expect(requests[2].prompt).not.toContain("unrelated");
  expect(new Set(["original", ...requests.map((request) => request.conversationId)]).size).toBe(4);
  expect(w.store.getState()).toMatchObject({ raceReviewId: runs[2].id, activeConversationId: "original",
    composer: "unrelated", contextPaths: ["private.md"], workMode: "race" });
  w.continueComparison(runs[2]);
  expect(w.store.getState()).toMatchObject({ raceReviewId: null, workMode: "single", leadProviderId: claude.id,
    activeConversationId: runs[2].conversationId, leadModel: "claude-opus-4-6" });
  expect(w.store.getState().agentDrafts[conversationKey(null, "original")].text).toBe("unrelated");
});

test("discard requires confirmation, ignores stale confirmations and cannot clear a different comparison", async () => {
  const w = createWorkbench();
  const workspace = { name: "app", path: "/app" };
  const arena: ArenaSummary = {
    id: "a", workspacePath: workspace.path, status: "active", baseCommit: "abc", baseBranch: "main", createdAt: 1, prompt: "Example", slots: [],
  };
  const calls: string[] = [];
  const bridge = { rpc: async (method: string) => { calls.push(method); return null; } } as unknown as Bridge;
  w.store.setState({ workspace, activeArena: arena, bridge, raceRunIds: ["a1", "a2"] });
  let confirm: (() => void) | undefined;
  w.projectConfirm.current = (request) => { confirm = request.onConfirm; };
  expect(w.executeSlashCommand("/arena discard")).toBe(true);
  expect(confirm).toBeFunction();
  expect(calls).toEqual([]);
  w.store.setState({ activeArena: { ...arena, id: "b" } });
  confirm?.();
  expect(calls).toEqual([]);
  const first = w.core.discardArena("b");
  const duplicate = w.core.discardArena("b");
  w.store.setState({ activeArena: arena });
  await Promise.all([first, duplicate]);
  expect(calls).toEqual(["arena.discard"]);
  expect(w.store.getState().activeArena?.id).toBe("a");
  w.confirmDiscardArena("a");
  confirm?.();
  await Promise.resolve();
  expect(w.store.getState()).toMatchObject({ activeArena: null, raceRunIds: [] });
  expect(calls).toEqual(["arena.discard", "arena.discard"]);
});

test("refreshing history respects server order on time ties and deduplicates an acknowledged optimistic turn", async () => {
  const w = createWorkbench();
  const key = conversationKey(null, "c");
  const detail = (id: string): RunDetail => ({ run: {
    id, providerId: "local", prompt: id, status: "succeeded", startedAt: 1, conversationId: "c",
  }, events: [] });
  const bridge = { rpc: async (method: string) => {
    if (method === "runs.conversation") return [detail("new")];
    if (method === "runs.get") return detail("new");
    return [];
  } } as unknown as Bridge;
  w.store.setState({ bridge, paneRuns: { [key]: ["old", "pending-p"] }, details: { old: detail("old"), "pending-p": detail("pending-p") } });
  const stop = w.core.hydrate(bridge, null, ["c"]);
  await Promise.resolve();
  expect(w.store.getState().paneRuns[key]).toEqual(["new", "pending-p"]);
  w.core.addRun(bridge, null, "c", detail("new").run, "pending-p");
  expect(w.store.getState().paneRuns[key]).toEqual(["new"]);
  expect(w.store.getState().details["pending-p"]).toBeUndefined();
  stop();
});

test("Markdown export loads all pages in order and omits internal events", async () => {
  const calls: string[] = [];
  const turns = Array.from({ length: 26 }, (_, n) => ({
    run: { id: String(n), providerId: "local", prompt: "turn " + n },
    events: [{ type: "thinking", text: "internal" }, { type: "text", text: "reply " + n }],
  }));
  const bridge = { rpc: async (method: string, params: { id: string; workspacePath: string; beforeRunId?: string }) => {
    expect(method).toBe("runs.conversation");
    expect(params).toMatchObject({ id: "chat", workspacePath: "/repo" });
    calls.push(params.beforeRunId ?? "latest");
    const end = Number(params.beforeRunId ?? turns.length);
    return turns.slice(Math.max(0, end - 12), end);
  } } as unknown as Bridge;
  const md = await readConversationMarkdown(bridge, { id: "chat", workspacePath: "/repo" });
  expect(calls).toEqual(["latest", "14", "2"]);
  expect(md).not.toContain("internal");
  expect(md.match(/reply \d+/g)).toEqual(turns.map((_, n) => "reply " + n));
});

test("workspace verification and each comparison slot are polled independently", async () => {
  const w = createWorkbench();
  const started: string[] = [], polled: string[] = [];
  const workspace = { path: "/project", name: "project" };
  const bridge = { rpc: async (method: string, params: { id: string; arenaSlotId?: string }) => {
    if (method === "verify.start") {
      const id = params.arenaSlotId ?? "main";
      started.push(id);
      return { id, status: "running", workspacePath: workspace.path };
    }
    if (method === "arena.get") return { id: "arena", status: "active", workspacePath: workspace.path, slots: [] };
    if (method === "verify.get") {
      polled.push(params.id);
      return { id: params.id, status: "passed", workspacePath: workspace.path };
    }
    throw Error(method);
  } } as unknown as Bridge;
  w.store.setState({ bridge, workspace });
  await w.core.startVerify("test");
  for (const arenaSlotId of ["one", "two", "one"]) {
    await w.core.startVerify("test", { arenaId: "arena", arenaSlotId });
  }
  expect(started).toEqual(["main", "one", "two"]);
  for (let n = 0; n < 50 && polled.length < 3; n++) await Bun.sleep(25);
  expect(polled.sort()).toEqual(["main", "one", "two"]);
  expect(w.store.getState().activeVerify).toMatchObject({ id: "main", status: "passed" });
});

test("late verification responses cannot replace results in a different workspace", async () => {
  const w = createWorkbench();
  const bridge = { rpc: async () => ({ id: "stale", status: "passed", workspacePath: "/a" }) } as unknown as Bridge;
  w.store.setState({ bridge, workspace: { path: "/a", name: "a" } });
  const pending = w.core.startVerify("first");
  w.store.setState({ workspace: { path: "/b", name: "b" } });
  await pending;
  expect(w.store.getState().activeVerify).toBeNull();
});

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
  expect(matchSlashSuggestions("/model ")).toEqual([]);
  expect(matchSlashSuggestions("/search foo")).toEqual([]);
  expect(matchSlashSuggestions("/task @src")).toEqual([]);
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
