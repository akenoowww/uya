import { hasPendingEditorSaves, hasUnsavedEditorDrafts } from "./editorDrafts";
import type { WorkbenchState, WorkbenchStore } from "./workbenchStore";

export function hasDrafts(state: WorkbenchState) {
  return state.studioDirty || state.promptDirty || state.dirtyPatches.size > 0 || hasUnsavedEditorDrafts(state.editorDrafts)
    || Boolean(state.composer.trim() || state.attachments.length || state.fileAttachments.length
      || state.mediaAttachments.length || state.contextPaths.length)
    || Object.values(state.paneDrafts).some((text) => text.trim());
}

export async function reviewExit(store: WorkbenchStore) {
  // The history list can be filtered or out of date. Ask the core about all projects,
  // including an autopilot between steps and verification running outside the chat.
  const { bridge } = store.getState();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activity;
  try {
    if (bridge) {
      activity = await Promise.race([
        bridge.rpc("app.activity", {}),
        new Promise<undefined>((resolve) => { timer = setTimeout(resolve, 2000); }),
      ]);
    }
  } catch {
    // A stalled core must not trap the user in the app or silently allow an update.
  } finally {
    clearTimeout(timer);
  }
  const state = store.getState();
  const unknown = !activity || state.bridge !== bridge;
  const hasClassicTerminals = state.uiMode === "classic" && (
    Boolean(state.dock.hasTerminalTool)
    || state.dock.chatPanes.some((pane) => pane.config.mode === "terminal")
  );
  return {
    unknown,
    writing: Boolean(activity?.writing || state.pendingPatches.size || hasPendingEditorSaves(state.editorDrafts)
      || state.choosingProject || state.submitting || state.submittingPanes.length),
    running: Boolean(activity?.running || (unknown && (state.activeVerify?.status === "running"
      || state.history.some((run) => run.status === "running")
      || Object.values(state.details).some(({ run }) => run.status === "running")))),
    drafts: hasDrafts(state),
    terminals: state.terminalSessions.length > 0 || hasClassicTerminals,
  };
}

export type ExitReview = Awaited<ReturnType<typeof reviewExit>>;

export function updateBlocker(review: ExitReview) {
  if (review.writing) return "Дождитесь завершения текущей операции перед обновлением.";
  if (review.drafts) return "Сохраните правки и завершите работу с черновиками перед обновлением.";
  if (review.running) return "Перед обновлением дождитесь завершения агентов, задач и проверок.";
  if (review.unknown) return "Не удалось проверить активные задачи. Восстановите подключение к ядру и повторите попытку.";
  return null;
}
