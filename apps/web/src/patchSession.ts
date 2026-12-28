import { createStore } from "zustand/vanilla";
import type { DiffTarget } from "./DiffEditorPanel";
import type { EditorDrafts } from "./editorDrafts";
import type { WorkbenchStore } from "./workbenchStore";

// A preview can unmount when switching tools. Keep its transient state with the
// proposal, independently of Monaco's DOM lifetime. Only edited previews need
// a strong reference in the workbench so the command palette can reopen them.
function createSession(target: DiffTarget) {
  return {
    id: crypto.randomUUID(),
    target,
    index: 0,
    selections: new Map<string, Set<number>>(),
    revisions: new Map<string, string | null>(),
    edits: new Map<string, { text: string; rev: string | null }>(),
    completed: new Set<string>(),
    status: createStore<{ saving: boolean; error: string; version: number }>(() => ({ saving: false, error: "", version: 0 })),
  };
}

type PatchSession = ReturnType<typeof createSession>;
const workspaces = new WeakMap<EditorDrafts, WeakMap<DiffTarget, PatchSession>>();

export function patchSession(store: WorkbenchStore, target: DiffTarget) {
  const { editorDrafts, dirtyPatches } = store.getState();
  let previews = workspaces.get(editorDrafts);
  if (!previews) {
    previews = new WeakMap();
    workspaces.set(editorDrafts, previews);
  }
  const open = previews.get(target);
  if (open) return open;
  const dirty = target.mode === "apply" && [...dirtyPatches.values()].find(
    (item) => item.path === target.path && item.proposedCode === target.proposedCode && item.language === target.language,
  );
  const session = (dirty && previews.get(dirty)) || createSession(target);
  previews.set(target, session);
  return session;
}

export function syncPatchDraft(store: WorkbenchStore, session: PatchSession) {
  const { dirtyPatches } = store.getState();
  if (dirtyPatches.has(session.id) === Boolean(session.edits.size)) return;
  const next = new Map(dirtyPatches);
  if (session.edits.size) next.set(session.id, session.target);
  else next.delete(session.id);
  store.setState({ dirtyPatches: next });
}

export async function savePatch(store: WorkbenchStore, session: PatchSession, submit: () => Promise<string[]>) {
  const { status, id } = session;
  const { pendingPatches, choosingProject } = store.getState();
  if (status.getState().saving || choosingProject) return false;
  pendingPatches.add(id);
  status.setState({ saving: true, error: "" });
  try {
    const paths = await submit();
    for (const path of paths) {
      session.completed.add(path);
      session.edits.delete(path);
    }
    syncPatchDraft(store, session);
    status.setState((current) => ({ version: current.version + 1 }));
    return true;
  } catch (error) {
    status.setState({ error: error instanceof Error ? error.message : "Не удалось применить патч." });
    return false;
  } finally {
    pendingPatches.delete(id);
    status.setState({ saving: false });
  }
}
