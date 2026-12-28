import { selectedApproval } from "./sessionControls";
import { parseSlashInvocation } from "./slashCommands";
import { conversationKey, resolveLeadProvider, resolveTeamProviders } from "./workbenchStore";
import type { FollowUpDraft, FollowUpQueue, WorkbenchState, WorkbenchStore } from "./workbenchStore";

function keyFor(state: WorkbenchState) {
  return conversationKey(state.workspace?.path ?? null, state.activeConversationId);
}

function scopeFor(state: WorkbenchState) {
  const lead = resolveLeadProvider(state.providers, state.leadProviderId);
  return JSON.stringify([
    keyFor(state), state.uiMode, state.workMode, lead?.id, lead?.supportedModes, state.leadModel ?? lead?.defaultModel,
    state.leadEffort ?? lead?.defaultEffort, state.permissionMode, state.permissionModeExplicit, selectedApproval(state),
    state.planMode, state.cliAgent, state.includeWorkspaceMap, state.includeProjectRules,
    state.workMode === "team" && [state.synapseEnabled, resolveTeamProviders(state.providers, state.teamProviderIds).map((p) => p.id)],
  ]);
}

function copyDraft(state: WorkbenchState): FollowUpDraft {
  const { composer, template, contextPaths, contextSizes, attachments, mediaAttachments, fileAttachments, selection } = state;
  return { composer, template, contextPaths, contextSizes, attachments, mediaAttachments, fileAttachments, selection };
}

export function attachmentCount(draft: FollowUpDraft) {
  return draft.contextPaths.length + draft.attachments.length + draft.mediaAttachments.length
    + draft.fileAttachments.length + Number(!!draft.selection);
}

function patchQueue(state: WorkbenchState, key: string, next: FollowUpQueue) {
  const followUps = { ...state.followUps };
  if (next.items.length) followUps[key] = next;
  else delete followUps[key];
  return { followUps };
}

/** One request per successful handoff. Scope changes permanently pause an outstanding queue,
 * even if the original settings are later restored. Never retry a failed start automatically. */
export function createFollowUps(store: WorkbenchStore, send: (draft: FollowUpDraft) => Promise<string | undefined>) {
  function enqueue() {
    const state = store.getState();
    const key = keyFor(state);
    const existing = state.followUps[key];
    if (!state.bridge || state.uiMode !== "agent" || state.workMode === "race" || state.choosingProject ||
      state.submitting || existing?.paused || existing?.sending || parseSlashInvocation(state.composer.trim())) return;
    const running = state.paneRuns[key]?.findLast((id) => state.details[id]?.run.status === "running");
    if (!running || running.startsWith("pending-") || !resolveLeadProvider(state.providers, state.leadProviderId)) return;
    const draft = copyDraft(state);
    if (!draft.composer.trim() && !attachmentCount(draft)) return;
    const queue = existing ?? { afterId: running, scope: scopeFor(state), items: [] };
    const items = [...queue.items, { id: crypto.randomUUID(), draft }];
    store.setState({
      ...patchQueue(state, key, { ...queue, items }),
      composer: "", template: null, contextPaths: [], contextSizes: {}, attachments: [],
      mediaAttachments: [], fileAttachments: [], selection: null, error: "",
    });
  }

  function take(id: string, edit: boolean) {
    const state = store.getState();
    const key = keyFor(state);
    const queue = state.followUps[key];
    const item = queue?.items.find((q) => q.id === id);
    if (!item || queue.sending) return;
    if (edit && (state.composer.trim() || attachmentCount(state))) {
      store.setState({ error: "Сначала освободите поле ввода или поставьте текущий черновик в очередь." });
      return;
    }
    store.setState({
      ...patchQueue(state, key, { ...queue, items: queue.items.filter((q) => q !== item) }),
      ...(edit ? { ...item.draft, error: "" } : {}),
    });
  }

  function pause(key: string, reason: string) {
    const state = store.getState();
    const queue = state.followUps[key];
    if (queue && !queue.paused) store.setState(patchQueue(state, key, { ...queue, paused: reason }));
  }

  async function advance() {
    const state = store.getState();
    const key = keyFor(state);
    const queue = state.followUps[key];
    if (!queue || queue.paused || queue.sending || state.submitting || state.choosingProject || !state.bridge) return;
    const previous = state.details[queue.afterId]?.run;
    if (previous?.status === "running") return;
    if (previous?.status !== "succeeded") {
      return pause(key, previous?.status === "cancelled" ? "Задача остановлена" : "Предыдущая задача не завершена");
    }
    if (scopeFor(state) !== queue.scope || state.paneRuns[key]?.at(-1) !== queue.afterId) {
      return pause(key, "Изменились настройки или история чата");
    }
    const first = queue.items[0];
    store.setState(patchQueue(state, key, { ...queue, sending: true }));
    let id: string | undefined;
    try {
      id = await send(first.draft);
    } finally {
      const current = store.getState();
      const latest = current.followUps[key];
      if (latest?.items[0] === first) {
        store.setState(patchQueue(current, key, {
          ...latest, sending: false,
          ...(id ? { afterId: id, items: latest.items.slice(1) } : { paused: "Отправка не подтверждена" }),
        }));
      }
    }
  }

  let scheduled = false;
  store.subscribe((state, previous) => {
    const previousKey = keyFor(previous);
    const queue = state.followUps[previousKey];
    if (queue && !queue.paused && (state.bridge !== previous.bridge || scopeFor(state) !== queue.scope)) {
      pause(previousKey, "Изменились чат, подключение или настройки");
      return;
    }
    const current = state.followUps[keyFor(state)];
    if (scheduled || !current || current.paused || current.sending || state.submitting ||
      state.details[current.afterId]?.run.status === "running") return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void advance().catch(() => { /* advance leaves the draft paused on a rejected start */ });
    });
  });

  return { enqueue, take };
}
