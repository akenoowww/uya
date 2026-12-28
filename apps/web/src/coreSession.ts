import type {
  AgentAnswers, ApprovalDecision, ConversationSummary, MissionPlan, RpcParams, RunDetail, RunSummary, UiCommand, WorkspaceInfo,
} from "@ide/protocol";
import { CONVERSATION_PAGE_SIZE } from "@ide/protocol";
import { connect, errorMessage } from "./bridge";
import type { Bridge } from "./bridge";
import { createRunStreams } from "./runStreams";
import { conversationKey, isSubagentConversation } from "./workbenchStore";
import type { WorkbenchStore } from "./workbenchStore";

export function createCoreSession(store: WorkbenchStore) {
  function reportError(message: string) {
    store.setState({ error: message });
  }

  type Verification = { timer?: ReturnType<typeof setTimeout>; workspace: WorkspaceInfo };
  const checks = new Map<string, Verification>();
  const closingArenas = new Set<string>();
  let metadataGeneration = 0;
  let arenaGeneration = 0;
  let missionPollTimer: ReturnType<typeof setTimeout> | undefined;
  let uiCommandHandler: ((command: UiCommand) => void) | undefined;
  const handledUiCommands = new Set<string>();

  function setUiCommandHandler(handler: ((command: UiCommand) => void) | undefined) {
    uiCommandHandler = handler;
  }

  function stopChecks(except?: WorkspaceInfo | null) {
    for (const [key, check] of checks) {
      if (check.workspace === except) continue;
      clearTimeout(check.timer);
      checks.delete(key);
    }
  }

  function stopVerifyPoll() {
    stopChecks();
  }

  function stopMissionPoll() {
    clearTimeout(missionPollTimer);
    missionPollTimer = undefined;
  }

  function scheduleMissionPoll() {
    if (missionPollTimer !== undefined) return;
    missionPollTimer = setTimeout(() => {
      missionPollTimer = undefined;
      void pollRunningMissions();
    }, 850);
  }

  async function pollRunningMissions() {
    const { bridge, missionsById, workspace } = store.getState();
    if (!bridge) return;
    const runningIds = Object.values(missionsById)
      .filter((mission) => mission.status === "running")
      .map((mission) => mission.id);
    if (!runningIds.length) return;

    const settled = await Promise.allSettled(runningIds.map((id) => bridge.rpc("missions.get", { id })));
    if (store.getState().bridge !== bridge) return;

    let anyStillRunning = false;
    let anyFinished = false;
    store.setState((state) => {
      const next = { ...state.missionsById };
      for (const res of settled) {
        if (res.status !== "fulfilled") continue;
        const mission = res.value;
        next[mission.id] = mission;
        if (mission.status === "running") anyStillRunning = true;
        else anyFinished = true;
      }
      return {
        missionsById: next,
        ...(anyFinished ? { refreshKey: state.refreshKey + 1 } : {}),
      };
    });

    if (anyFinished) {
      if (workspace?.path) void refreshWorkspaceMetadata(workspace.path);
      void refreshHistory();
    }
    if (anyStillRunning) scheduleMissionPoll();
  }

  async function refreshActiveArena(arenaId?: string) {
    const state = store.getState();
    const id = arenaId ?? state.activeArena?.id;
    if (!state.bridge || !id || state.activeArena?.id !== id) return;
    const generation = ++arenaGeneration;
    try {
      const updated = await state.bridge.rpc("arena.get", { id });
      const current = store.getState();
      if (generation === arenaGeneration && current.bridge === state.bridge &&
          current.workspace === state.workspace && current.workspace?.path === updated.workspacePath &&
          current.activeArena?.id === id) {
        store.setState({ activeArena: updated.status === "active" ? updated : null });
      }
    } catch {
      // Arena may have been cleaned up or workspace changed.
    }
  }

  function syncConversationStatus(
    list: ConversationSummary[],
    paneRuns: Record<string, string[]>,
    run: RunSummary,
  ): ConversationSummary[] {
    if (!run.conversationId) return list;
    let changed = false;
    const next = list.map((conv) => {
      if (conv.id !== run.conversationId) return conv;
      const key = conversationKey(conv.workspacePath, conv.id);
      const belongsToConv = paneRuns[key]?.includes(run.id) || conv.lastRunAt === run.startedAt;
      if (!belongsToConv || conv.lastRunAt > run.startedAt || conv.lastStatus === run.status) {
        return conv;
      }
      changed = true;
      return { ...conv, lastStatus: run.status, lastRunAt: Math.max(conv.lastRunAt, run.startedAt) };
    });
    return changed ? next : list;
  }

  function recordDetail(detail: RunDetail) {
    const { run } = detail;
    let shouldRefreshArena = false;
    let shouldRefreshCheckpoints = false;
    let shouldRefreshHistory = false;
    const liveCommands: UiCommand[] = [];
    store.setState((state) => {
      const saved = state.details[run.id];
      const savedSequence = saved?.events.at(-1)?.seq ?? 0;
      const sequence = detail.events.at(-1)?.seq ?? 0;
      // A late socket packet must not turn a completed snapshot back into an active run.
      if (saved && saved.run.status !== "running" && run.status === "running") {
        if (saved.workspacePath !== undefined || detail.workspacePath === undefined) return state;
        return { details: { ...state.details, [run.id]: { ...saved, workspacePath: detail.workspacePath } } };
      }
      if (saved && (savedSequence > sequence || (savedSequence === sequence && saved.run.status === run.status))) {
        if (saved.workspacePath !== undefined || detail.workspacePath === undefined) return state;
        // An RPC snapshot can arrive after newer stream events. Keep the stream and add only its missing scope.
        return { details: { ...state.details, [run.id]: { ...saved, workspacePath: detail.workspacePath } } };
      }
      const workspacePath = detail.workspacePath === undefined ? saved?.workspacePath : detail.workspacePath;
      if (saved?.run.status === "running" && run.status !== "running") {
        shouldRefreshHistory = true;
        if (run.arenaId) shouldRefreshArena = true;
        if (run.checkpointId) shouldRefreshCheckpoints = true;
      }

      let sawLiveArtifact = false;
      let nextMissions: Record<string, MissionPlan> | undefined;
      for (const event of detail.events) {
        if (event.type === "mission_proposed") {
          const existing = (nextMissions ?? state.missionsById)[event.mission.id];
          if (!existing || existing.updatedAt <= event.mission.updatedAt) {
            nextMissions ??= { ...state.missionsById };
            nextMissions[event.mission.id] = event.mission;
          }
        }
        if (saved && event.seq > savedSequence) {
          if (event.type === "ui_command" && workspacePath === (state.workspace?.path ?? null) && !run.arenaId) {
            const key = `${run.id}:${event.seq}`;
            if (!handledUiCommands.has(key)) {
              handledUiCommands.add(key);
              liveCommands.push(event.command);
            }
          } else if (event.type === "artifact") {
            sawLiveArtifact = true;
          }
        }
      }

      const previous = state.history.find((item) => item.id === run.id);
      const history = previous?.status === run.status && previous.providerId === run.providerId
        ? state.history
        : [run, ...state.history.filter((item) => item.id !== run.id)]
          .sort((a, b) => b.startedAt - a.startedAt).slice(0, 100);
      const conversations = syncConversationStatus(state.conversations, state.paneRuns, run);
      const allConversations = syncConversationStatus(state.allConversations, state.paneRuns, run);
      return {
        details: { ...state.details, [run.id]: workspacePath === undefined ? detail : { ...detail, workspacePath } },
        history,
        ...(conversations !== state.conversations ? { conversations } : {}),
        ...(allConversations !== state.allConversations ? { allConversations } : {}),
        ...(nextMissions ? { missionsById: nextMissions } : {}),
        ...(sawLiveArtifact ? { refreshKey: state.refreshKey + 1 } : {}),
      };
    });
    for (const command of liveCommands) {
      uiCommandHandler?.(command);
    }
    if (shouldRefreshHistory) void refreshHistory();
    if (shouldRefreshArena && run.arenaId) void refreshActiveArena(run.arenaId);
    if (shouldRefreshCheckpoints) {
      const root = store.getState().workspace?.path ?? null;
      if (root) void refreshWorkspaceMetadata(root);
    }
  }

  const streams = createRunStreams(recordDetail, reportError);
  let activeHistoryFilter: { query?: string; workspacePath?: string | null } = {};
  let historyGeneration = 0;

  function invalidateHistoryRequests() {
    historyGeneration += 1;
  }

  async function refreshHistory(options?: { query?: string; workspacePath?: string | null }) {
    const { bridge } = store.getState();
    if (!bridge) return;
    const generation = ++historyGeneration;
    const effective = options ?? activeHistoryFilter;
    const isUnfiltered = !effective.query && effective.workspacePath === undefined;
    const [runsResult, convsResult, allConvsResult] = await Promise.allSettled([
      bridge.rpc("runs.list", { limit: 100, ...effective }),
      bridge.rpc("runs.conversations", { limit: 60, ...effective }),
      isUnfiltered ? Promise.resolve(null) : bridge.rpc("runs.conversations", { limit: 80 }),
    ]);
    if (store.getState().bridge !== bridge || generation !== historyGeneration) return;
    const visibleConvs = convsResult.status === "fulfilled"
      ? convsResult.value.filter((conv) => !isSubagentConversation(conv))
      : undefined;
    const visibleAllConvs = allConvsResult.status === "fulfilled" && allConvsResult.value
      ? allConvsResult.value.filter((conv) => !isSubagentConversation(conv))
      : undefined;
    store.setState((state) => ({
      history: runsResult.status === "fulfilled" ? runsResult.value : state.history,
      conversations: visibleConvs ?? state.conversations,
      allConversations: isUnfiltered
        ? (visibleConvs ?? state.allConversations)
        : (visibleAllConvs ?? state.allConversations),
    }));
  }

  function setHistoryFilter(filter: { query?: string; workspacePath?: string | null }) {
    activeHistoryFilter = filter;
    return refreshHistory(filter);
  }

  async function refreshWorkspaceMetadata(root: string | null) {
    const { bridge, workspace } = store.getState();
    if ((workspace?.path ?? null) !== root) return;
    const generation = ++metadataGeneration;
    const previousArenaRequest = arenaGeneration;
    stopChecks(workspace);
    if (!bridge || !root) {
      store.setState({
        gitBranch: null,
        gitChangeCount: 0,
        gitChanges: [],
        projectRules: [],
        projectMemoryShared: false,
        checkpoints: [],
        verifyPresets: [],
        activeArena: null,
      });
      return;
    }
    const [gitRes, rulesRes, presetsRes, checkpointsRes, arenasRes, missionsRes, memoryRes] = await Promise.allSettled([
      bridge.rpc("git.status", { workspacePath: root }),
      bridge.rpc("workspace.projectRules", { workspacePath: root }),
      bridge.rpc("verify.presets", { workspacePath: root }),
      bridge.rpc("checkpoints.list", { workspacePath: root, limit: 20 }),
      bridge.rpc("arena.list", { workspacePath: root, limit: 5 }),
      bridge.rpc("missions.list", { workspacePath: root, limit: 15 }),
      bridge.rpc("memory.get", { workspacePath: root }),
    ]);
    if (generation !== metadataGeneration || store.getState().bridge !== bridge || store.getState().workspace !== workspace) return;
    const activeArena = arenasRes.status === "fulfilled" && previousArenaRequest === arenaGeneration
      ? arenasRes.value.find((arena) => arena.status === "active") ?? null
      : store.getState().activeArena;
    const projectMemoryShared = memoryRes.status === "fulfilled" && Boolean(
      memoryRes.value?.share
      && memoryRes.value.notes
      && Object.values(memoryRes.value.notes).some((text) => typeof text === "string" && text.trim().length > 0),
    );
    let hasRunningMission = false;
    store.setState((state) => {
      const nextMissions = { ...state.missionsById };
      if (missionsRes.status === "fulfilled") {
        for (const mission of missionsRes.value) {
          nextMissions[mission.id] = mission;
          if (mission.status === "running") hasRunningMission = true;
        }
      }
      return {
        gitBranch: gitRes.status === "fulfilled" && gitRes.value.isRepo ? (gitRes.value.branch ?? "HEAD") : null,
        gitChangeCount: gitRes.status === "fulfilled" && gitRes.value.isRepo ? gitRes.value.changes.length : 0,
        gitChanges: gitRes.status === "fulfilled" && gitRes.value.isRepo ? gitRes.value.changes : [],
        projectRules: rulesRes.status === "fulfilled" ? rulesRes.value : [],
        projectMemoryShared,
        verifyPresets: presetsRes.status === "fulfilled" ? presetsRes.value : [],
        checkpoints: checkpointsRes.status === "fulfilled" ? checkpointsRes.value : [],
        activeArena,
        missionsById: nextMissions,
      };
    });
    if (hasRunningMission) scheduleMissionPoll();
  }

  function start() {
    let current = true;
    let unlisten: (() => void) | undefined;
    let watcherDebounce: ReturnType<typeof setTimeout> | undefined;
    store.setState({ bridge: null, connectionError: "", providers: [], providersReady: false });
    void connect().then(async (bridge) => {
      const [history, conversations, recentWorkspaces] = await Promise.all([
        bridge.rpc("runs.list", { limit: 100 }),
        bridge.rpc("runs.conversations", { limit: 80 }).catch(() => []),
        bridge.listRecentFolders(),
      ]);
      if (!current) return;
      const visibleConversations = conversations.filter((conv) => !isSubagentConversation(conv));
      store.setState({
        bridge,
        history,
        conversations: visibleConversations,
        allConversations: visibleConversations,
        recentWorkspaces,
      });

      void bridge.watchFolder((path) => {
        if (!current || path !== store.getState().workspace?.path) return;
        clearTimeout(watcherDebounce);
        watcherDebounce = setTimeout(() => {
          if (path === store.getState().workspace?.path) {
            store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
            void refreshWorkspaceMetadata(path);
          }
        }, 180);
      }).then((dispose) => {
        if (current) unlisten = dispose;
        else dispose();
      }).catch(() => {});

      const [sources, rules] = await Promise.allSettled([bridge.rpc("providers.list", {}), bridge.rpc("runs.getRules", {})]);
      if (!current) return;
      if (sources.status === "fulfilled") store.setState({ providers: sources.value, providersReady: true });
      else reportError(errorMessage(sources.reason));
      if (rules.status === "fulfilled") store.setState({ rules: rules.value });
    }).catch((reason) => {
      if (current) store.setState({ connectionError: errorMessage(reason) });
    });

    return () => {
      current = false;
      clearTimeout(watcherDebounce);
      stopChecks();
      metadataGeneration++;
      arenaGeneration++;
      stopMissionPoll();
      unlisten?.();
      streams.stop();
    };
  }

  async function refreshProviders() {
    const { bridge } = store.getState();
    if (!bridge) return;
    const [providers, rules] = await Promise.all([bridge.rpc("providers.list", { refresh: true }), bridge.rpc("runs.getRules", {})]);
    if (store.getState().bridge === bridge) store.setState({ providers, providersReady: true, rules });
  }

  function hydrate(bridge: Bridge, root: string | null, conversationIds: string[]) {
    let current = true;
    for (const id of conversationIds) {
      const key = conversationKey(root, id);
      const before = new Set(store.getState().paneRuns[key] ?? []);
      void bridge.rpc("runs.conversation", { id, workspacePath: root }).then((rows) => {
        const state = store.getState();
        if (!current || state.bridge !== bridge || (state.workspace?.path ?? null) !== root) return;
        for (const detail of rows) {
          recordDetail(detail);
          streams.follow(bridge, store.getState().details[detail.run.id].run);
        }
        store.setState((state) => {
          const incoming = rows.map(({ run }) => run.id);
          const existing = state.paneRuns[key] ?? [];
          // Timestamps can tie. Preserve only provisional turns and turns
          // added during this request, never stale rows from an older page.
          const tail = existing.filter((runId) =>
            (!before.has(runId) || runId.startsWith("pending-")) && !incoming.includes(runId));
          const ids = [...incoming, ...tail];
          if (ids.length === (state.paneRuns[key] ?? []).length && ids.every((item, index) => item === state.paneRuns[key][index])) return state;
          return { paneRuns: { ...state.paneRuns, [key]: ids } };
        });
      }).catch((reason) => {
        const state = store.getState();
        if (current && state.bridge === bridge && (state.workspace?.path ?? null) === root) reportError(errorMessage(reason));
      });
    }
    return () => { current = false; };
  }

  function addRun(
    bridge: Bridge,
    root: string | null,
    conversationId: string | undefined,
    run: RunSummary,
    replaceRunId?: string,
  ) {
    if (store.getState().bridge !== bridge) return;
    recordDetail({ run, events: [], workspacePath: root });
    const key = conversationKey(root, conversationId);
    store.setState((state) => {
      const existing = state.paneRuns[key] ?? [];
      const nextIds = existing.includes(run.id)
        ? existing.filter((id) => id !== replaceRunId || id === run.id)
        : replaceRunId && existing.includes(replaceRunId)
          ? existing.map((id) => (id === replaceRunId ? run.id : id))
          : [...existing, run.id].slice(-CONVERSATION_PAGE_SIZE);
      if (!replaceRunId || replaceRunId === run.id) {
        return { paneRuns: { ...state.paneRuns, [key]: nextIds } };
      }
      const nextDetails = { ...state.details };
      delete nextDetails[replaceRunId];
      const nextPreviews = { ...state.runMediaPreviews };
      delete nextPreviews[replaceRunId];
      return {
        details: nextDetails,
        runMediaPreviews: nextPreviews,
        paneRuns: { ...state.paneRuns, [key]: nextIds },
      };
    });
    if (run.status === "running") {
      streams.follow(bridge, run);
    } else {
      void bridge.rpc("runs.get", { id: run.id }).then(recordDetail).catch(() => {});
    }
    void refreshHistory();
  }

  async function readRun(id: string) {
    const { bridge } = store.getState();
    if (!bridge) return;
    const detail = await bridge.rpc("runs.get", { id });
    if (store.getState().bridge !== bridge) return;
    recordDetail(detail);
    streams.follow(bridge, detail.run);
  }

  async function cancelRun(id: string) {
    const { bridge } = store.getState();
    if (!bridge) return reportError("Нет связи с ядром Uya.");
    try {
      await bridge.rpc("runs.cancel", { id });
      if (store.getState().details[id]?.run.status === "running") void readRun(id).catch(() => {});
    } catch (reason) {
      await readRun(id).catch(() => {});
      const status = store.getState().details[id]?.run.status;
      if (!status || status === "running") reportError("Остановка не подтверждена. " + errorMessage(reason));
    }
  }

  const decisions = new Map<string, { signature: string; sent: Promise<void> }>();
  type Reply = { decision: ApprovalDecision } | { answers: AgentAnswers };

  function respondApproval(runId: string, requestId: string, decision: ApprovalDecision) {
    return submitReply(runId, requestId, { decision });
  }

  function respondInput(runId: string, requestId: string, answers: AgentAnswers) {
    return submitReply(runId, requestId, { answers });
  }

  function submitReply(runId: string, requestId: string, reply: Reply) {
    const key = JSON.stringify([runId, requestId]);
    const signature = JSON.stringify(reply);
    const pending = decisions.get(key);
    if (pending) return pending.signature === signature
      ? pending.sent : Promise.reject(new Error("Другое решение уже отправляется."));
    const sent = sendDecision(runId, requestId, reply).finally(() => decisions.delete(key));
    decisions.set(key, { signature, sent });
    return sent;
  }

  async function sendDecision(runId: string, requestId: string, reply: Reply) {
    const { bridge } = store.getState();
    if (!bridge) throw new Error("Нет связи с ядром Uya.");
    const expected = "decision" in reply ? "approval_resolved" : "input_resolved";
    const resolved = () => {
      const detail = store.getState().details[runId];
      return detail && (detail.run.status !== "running" ||
        detail.events.some((e) => e.type === expected && e.requestId === requestId));
    };
    if (resolved()) return;
    let failure: unknown;
    try {
      const ack = "decision" in reply
        ? await bridge.rpc("runs.respondApproval", { runId, requestId, ...reply })
        : await bridge.rpc("runs.respondInput", { runId, requestId, ...reply });
      if (store.getState().bridge !== bridge || resolved()) return;
      const saved = store.getState().details[runId];
      const cursor = saved?.events.at(-1)?.seq ?? 0;
      if (ack?.type === expected && ack.runId === runId && ack.requestId === requestId) {
        if (saved && ack.seq === cursor + 1) {
          recordDetail({ run: saved.run, events: [...saved.events, ack] });
          return;
        }
      }
    } catch (reason) {
      failure = reason;
    }
    // One journal read for either a sequence gap or a lost reply. Never replay a grant.
    if (store.getState().bridge !== bridge || resolved()) return;
    await readRun(runId).catch((reason) => { failure ??= reason; });
    if (store.getState().bridge !== bridge || resolved()) return;
    throw new Error(failure ? errorMessage(failure) : "Ядро не подтвердило решение.");
  }

  async function closeConversationSession(conversationId: string | undefined) {
    const { bridge, workspace } = store.getState();
    if (!bridge || !conversationId) return;
    try {
      await bridge.rpc("runs.closeSession", { conversationId, workspacePath: workspace?.path ?? null });
    } catch {
      // Best-effort cleanup of idle session.
    }
  }

  async function restoreCheckpoint(id: string) {
    const { bridge, workspace } = store.getState();
    if (!bridge || !workspace) return;
    reportError("");
    try {
      await bridge.rpc("checkpoints.restore", { id, workspacePath: workspace.path });
      store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
      await refreshWorkspaceMetadata(workspace.path);
    } catch (reason) {
      reportError(errorMessage(reason));
    }
  }

  async function startVerify(command: string, arenaTarget?: { arenaId: string; arenaSlotId: string }) {
    const { bridge, workspace } = store.getState();
    if (!bridge || !workspace) {
      reportError("Сначала откройте папку проекта.");
      return;
    }
    const trimmed = command.trim();
    if (!trimmed) return;
    if (arenaTarget && closingArenas.has(arenaTarget.arenaId)) return;
    // Each worktree has an independent lifecycle. A second click for the
    // same target is ignored even while verify.start is still in flight.
    const key = arenaTarget ? JSON.stringify([arenaTarget.arenaId, arenaTarget.arenaSlotId]) : "workspace";
    if (checks.get(key)?.workspace === workspace) return;
    const check: Verification = { workspace };
    checks.set(key, check);
    const current = () => checks.get(key) === check && store.getState().bridge === bridge &&
      store.getState().workspace === workspace;
    const finish = () => {
      if (checks.get(key) === check) checks.delete(key);
    };
    reportError("");
    try {
      const started = await bridge.rpc("verify.start", { command: trimmed, workspacePath: workspace.path, ...arenaTarget });
      if (!current()) return finish();
      if (!arenaTarget) store.setState({ activeVerify: started });
      else void refreshActiveArena(arenaTarget.arenaId);
      if (started.status !== "running") return finish();

      let failures = 0;
      const poll = async () => {
        if (!current()) return finish();
        try {
          const latest = await bridge.rpc("verify.get", { id: started.id });
          if (!current()) return finish();
          failures = 0;
          if (!arenaTarget) store.setState({ activeVerify: latest });
          if (latest.status !== "running") {
            finish();
            if (arenaTarget) void refreshActiveArena(arenaTarget.arenaId);
            return;
          }
        } catch (reason) {
          if (!current()) return finish();
          if (++failures >= 3) {
            finish();
            reportError("Не удалось получить результат проверки. " + errorMessage(reason));
            if (arenaTarget) void refreshActiveArena(arenaTarget.arenaId);
            return;
          }
        }
        check.timer = setTimeout(() => void poll(), 350);
      };
      check.timer = setTimeout(() => void poll(), 300);
    } catch (reason) {
      if (current()) reportError(errorMessage(reason));
      finish();
    }
  }

  async function cancelVerify() {
    const { bridge, workspace, activeVerify } = store.getState();
    if (!bridge || !activeVerify || activeVerify.status !== "running") return;
    const current = () => store.getState().bridge === bridge && store.getState().workspace === workspace &&
      store.getState().activeVerify?.id === activeVerify.id;
    try {
      await bridge.rpc("verify.cancel", { id: activeVerify.id });
      if (!current()) return;
      const latest = await bridge.rpc("verify.get", { id: activeVerify.id });
      if (!current()) return;
      clearTimeout(checks.get("workspace")?.timer);
      checks.delete("workspace");
      store.setState({ activeVerify: latest });
    } catch (reason) {
      if (current()) reportError(errorMessage(reason));
    }
  }

  async function finishArena(arenaId: string, apply?: { slotId: string; mode: "workspace" | "branch"; branchName?: string }) {
    const { bridge, workspace, activeArena, submitting, choosingProject } = store.getState();
    if (!bridge || !workspace || choosingProject || activeArena?.id !== arenaId || activeArena.status !== "active" ||
        activeArena.workspacePath !== workspace.path || closingArenas.has(arenaId)) return;
    if (submitting || activeArena.slots.some((slot) => slot.status === "running" || slot.verify?.status === "running"
        || checks.get(JSON.stringify([arenaId, slot.id]))?.workspace === workspace)) {
      reportError("Дождитесь завершения ответов и проверок в сравнении.");
      return;
    }
    const current = () => store.getState().bridge === bridge && store.getState().workspace === workspace
      && store.getState().activeArena?.id === arenaId;
    closingArenas.add(arenaId);
    reportError("");
    try {
      if (apply) await bridge.rpc("arena.apply", { arenaId, ...apply, cleanup: true });
      else await bridge.rpc("arena.discard", { arenaId });
      if (!current()) return;
      arenaGeneration++;
      store.setState((state) => ({
        activeArena: null, raceRunIds: [], raceReviewId: null,
        lastBroadcastRunIds: [], lastBroadcastGroupId: null,
        refreshKey: state.refreshKey + 1,
      }));
      if (apply) await refreshWorkspaceMetadata(workspace.path);
    } catch (reason) {
      if (current()) reportError(errorMessage(reason));
    } finally {
      closingArenas.delete(arenaId);
    }
  }

  function applyArenaSlot(arenaId: string, slotId: string, mode: "workspace" | "branch", branchName?: string) {
    return finishArena(arenaId, { slotId, mode, branchName });
  }

  function discardArena(arenaId: string) {
    return finishArena(arenaId);
  }

  async function deleteRun(id: string) {
    const { bridge } = store.getState();
    if (!bridge) return;
    try {
      await bridge.rpc("runs.delete", { id });
      invalidateHistoryRequests();
      store.setState((state) => {
        const nextDetails = { ...state.details };
        delete nextDetails[id];
        const nextPreviews = { ...state.runMediaPreviews };
        delete nextPreviews[id];
        const paneRuns = { ...state.paneRuns };
        for (const [key, ids] of Object.entries(paneRuns)) {
          if (ids.includes(id)) paneRuns[key] = ids.filter((runId) => runId !== id);
        }
        return {
          paneRuns,
          details: nextDetails,
          runMediaPreviews: nextPreviews,
          history: state.history.filter((run) => run.id !== id),
        };
      });
      await refreshHistory();
    } catch (reason) {
      reportError(errorMessage(reason));
    }
  }

  async function deleteConversation(id: string, workspacePath: string | null) {
    const { bridge } = store.getState();
    if (!bridge) return;
    try {
      await bridge.rpc("runs.deleteConversation", { id, workspacePath });
      invalidateHistoryRequests();
      const key = conversationKey(workspacePath, id);
      store.setState((state) => {
        const nextPaneRuns = { ...state.paneRuns };
        const removedIds = new Set(nextPaneRuns[key] ?? []);
        delete nextPaneRuns[key];
        const nextDetails = { ...state.details };
        const nextPreviews = { ...state.runMediaPreviews };
        for (const runId of removedIds) {
          delete nextDetails[runId];
          delete nextPreviews[runId];
        }
        const agentDrafts = { ...state.agentDrafts };
        delete agentDrafts[key];
        const followUps = { ...state.followUps };
        delete followUps[key];
        const promptQueue = { ...state.promptQueue };
        delete promptQueue[key];
        return {
          agentDrafts, followUps, promptQueue,
          ...(conversationKey(state.workspace?.path ?? null, state.activeConversationId) === key
            ? {
              activeConversationId: crypto.randomUUID(), openSubagentTabs: [], activeSubagentTabId: null,
              contextPaths: [], contextSizes: {}, attachments: [], fileAttachments: [], mediaAttachments: [],
              template: null, selection: null, highlightedCallId: null,
            }
            : {}),
          paneRuns: nextPaneRuns,
          details: nextDetails,
          runMediaPreviews: nextPreviews,
          conversations: state.conversations.filter((conv) => !(conv.id === id && conv.workspacePath === workspacePath)),
          allConversations: state.allConversations.filter((conv) => !(conv.id === id && conv.workspacePath === workspacePath)),
        };
      });
      await refreshHistory();
    } catch (reason) {
      reportError(errorMessage(reason));
    }
  }

  async function approveMission(id: string, options: Omit<RpcParams<"missions.approve">, "id">) {
    const { bridge } = store.getState();
    if (!bridge) return;
    reportError("");
    try {
      const updated = await bridge.rpc("missions.approve", { id, ...options });
      store.setState((state) => ({
        missionsById: { ...state.missionsById, [updated.id]: updated },
      }));
      if (updated.status === "running") scheduleMissionPoll();
    } catch (reason) {
      reportError(errorMessage(reason));
      throw reason;
    }
  }

  async function cancelMission(id: string) {
    const { bridge } = store.getState();
    if (!bridge) return;
    reportError("");
    try {
      const updated = await bridge.rpc("missions.cancel", { id });
      store.setState((state) => ({
        missionsById: { ...state.missionsById, [updated.id]: updated },
      }));
    } catch (reason) {
      reportError(errorMessage(reason));
      throw reason;
    }
  }

  return {
    start, refreshProviders, refreshHistory, invalidateHistoryRequests, setHistoryFilter, refreshWorkspaceMetadata,
    hydrate, addRun, readRun, cancelRun, respondApproval, respondInput, closeConversationSession,
    restoreCheckpoint, startVerify, cancelVerify, stopVerifyPoll, refreshActiveArena, applyArenaSlot, discardArena,
    approveMission, cancelMission, setUiCommandHandler,
    deleteRun, deleteConversation, reportError, recordDetail,
  };
}
