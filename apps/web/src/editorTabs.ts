import type { GitFileChange, RunFileChange } from "@ide/protocol";
import type { editor } from "monaco-editor";
import type { DiffTarget } from "./DiffEditorPanel";
import type { WorkbenchState } from "./workbenchStore";

export type EditorTab = { kind: "file"; path: string } | { kind: "diff"; target: DiffTarget };
export const tabPath = (tab: EditorTab) => tab.kind === "file" ? tab.path : tab.target.path;

/** Monaco uses an end line of zero for the empty side of an insertion or deletion. */
export function diffSummary(changes: readonly editor.IChange[]) {
  let added = 0;
  let removed = 0;
  for (const change of changes) {
    if (change.modifiedEndLineNumber) added += change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1;
    if (change.originalEndLineNumber) removed += change.originalEndLineNumber - change.originalStartLineNumber + 1;
  }
  return { added, removed, count: changes.length };
}

export function editorTabId(tab: EditorTab) {
  if (tab.kind === "file") return "file:" + tab.path;
  if (tab.target.mode === "git" && tab.target.review) return JSON.stringify(["review", tab.target.review.runId]);
  const { mode, path, staged, arenaId, arenaSlotId } = tab.target;
  return JSON.stringify([mode, path, !!staged, arenaId, arenaSlotId]);
}

/** Keep working and staged changes distinct. Never pull unrelated files into an agent review. */
export function reviewEntries(files: readonly RunFileChange[], changes: readonly GitFileChange[]) {
  const working = new Map<string, GitFileChange>();
  const staged = new Map<string, GitFileChange>();
  for (const change of changes) (change.staged ? staged : working).set(change.path, change);
  const entries: GitFileChange[] = [];
  for (const path of new Set(files.map((file) => file.path))) {
    const unstagedChange = working.get(path);
    const stagedChange = staged.get(path);
    if (unstagedChange) entries.push(unstagedChange);
    if (stagedChange) entries.push(stagedChange);
  }
  return entries;
}

export function showDocument(tab: EditorTab, state: WorkbenchState, line?: number) {
  const id = editorTabId(tab);
  const index = state.editorTabs.findIndex((item) => editorTabId(item) === id);
  const editorTabs = state.editorTabs.slice();
  // Revisiting a preview refreshes its patch but preserves tab placement.
  if (index === -1) editorTabs.push(tab);
  else editorTabs[index] = tab;
  return {
    editorTabs, rightPanelOpen: true, terminalOpen: false, rightPanelView: tab.kind,
    ...(tab.kind === "file" ? {
      inspectorFilePath: tab.path, inspectorFileLine: line, inspectorFileNonce: state.inspectorFileNonce + 1,
    } : { inspectorDiffTarget: tab.target }),
  };
}

export function currentDocument(state: WorkbenchState): EditorTab | undefined {
  if (state.rightPanelView === "file" && state.inspectorFilePath) return { kind: "file", path: state.inspectorFilePath };
  if (state.rightPanelView === "diff" && state.inspectorDiffTarget) return { kind: "diff", target: state.inspectorDiffTarget };
}

export function removeDocument(state: WorkbenchState, tab: EditorTab): Partial<WorkbenchState> {
  const id = editorTabId(tab);
  const index = state.editorTabs.findIndex((item) => editorTabId(item) === id);
  if (index < 0) return state;
  const editorTabs = state.editorTabs.slice();
  editorTabs.splice(index, 1);
  const update: Partial<WorkbenchState> = { editorTabs };
  const next = editorTabs[Math.min(index, editorTabs.length - 1)];
  const current = currentDocument(state);
  const wasActive = current && editorTabId(current) === id;
  if (wasActive) update.rightPanelView = next?.kind ?? "files";
  if ((tab.kind === "file" && tab.path === state.inspectorFilePath) || (wasActive && next?.kind === "file")) {
    const file = wasActive && next?.kind === "file" ? next : editorTabs.findLast((item) => item.kind === "file");
    update.inspectorFilePath = file?.path ?? null;
    update.inspectorFileLine = undefined;
    update.inspectorFileNonce = state.inspectorFileNonce + 1;
  }
  if ((tab.kind === "diff" && state.inspectorDiffTarget
    && editorTabId({ kind: "diff", target: state.inspectorDiffTarget }) === id) || (wasActive && next?.kind === "diff")) {
    const diff = wasActive && next?.kind === "diff" ? next : editorTabs.findLast((item) => item.kind === "diff");
    update.inspectorDiffTarget = diff?.target ?? null;
  }
  return update;
}

/** Open files with the same basename need enough of the parent path to distinguish them. */
export function documentLabel(tab: EditorTab, tabs: readonly EditorTab[]) {
  const path = tabPath(tab);
  const parts = path.split(/[\\/]/);
  const peers = tabs.filter((item) => item.kind === tab.kind && tabPath(item) !== path)
    .map((item) => tabPath(item).split(/[\\/]/));
  for (let i = 1; i < parts.length; i++) {
    const label = parts.slice(-i).join("/");
    if (!peers.some((peer) => peer.slice(-i).join("/") === label)) return label;
  }
  return parts.join("/");
}
