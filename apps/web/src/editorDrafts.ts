import { useEffect } from "react";
import type { RpcCall, TextFile } from "@ide/protocol";
import type { editor } from "monaco-editor";

export interface Draft {
  baseline: TextFile;
  text: string;
  view: editor.ICodeEditorViewState | null;
  pendingSave?: Promise<void>;
  saveError?: string;
}

export type EditorDrafts = Map<string, Draft>;

/** Check again at write time. A file can be edited in another split during a preview. */
export function ensureDraftSaved(drafts: EditorDrafts, root: string, path: string) {
  const draft = drafts.get(root + "\0" + path);
  if (draft?.pendingSave) throw new Error(`Дождитесь сохранения файла ${path} и обновите сравнение.`);
  if (draft && draft.text !== draft.baseline.text) {
    throw new Error(`В файле ${path} есть несохранённые правки. Сохраните их или отмените в редакторе и обновите сравнение.`);
  }
}

export function saveEditorDraft(api: RpcCall, root: string, path: string, draft: Draft) {
  if (draft.pendingSave) return draft.pendingSave;
  if (draft.text === draft.baseline.text) return Promise.resolve();
  draft.saveError = undefined;
  draft.pendingSave = api("workspace.write", {
    path, workspacePath: root, text: draft.text, revision: draft.baseline.revision,
  }).then((saved) => {
    draft.baseline = saved;
  }).catch((reason: unknown) => {
    draft.saveError = reason instanceof Error ? reason.message : "Не удалось сохранить файл.";
  }).finally(() => {
    draft.pendingSave = undefined;
  });
  return draft.pendingSave;
}

export function hasUnsavedEditorDrafts(drafts: EditorDrafts): boolean {
  return Array.from(drafts.values()).some(({ baseline, text }) => baseline.text !== text);
}

export function hasPendingEditorSaves(drafts: EditorDrafts): boolean {
  return Array.from(drafts.values()).some(({ pendingSave }) => Boolean(pendingSave));
}

export function useProtectEditorDrafts(readDrafts: () => EditorDrafts) {
  useEffect(() => {
    function protectDrafts(event: BeforeUnloadEvent) {
      const drafts = readDrafts();
      if (hasUnsavedEditorDrafts(drafts) || hasPendingEditorSaves(drafts)) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    window.addEventListener("beforeunload", protectDrafts);
    return () => window.removeEventListener("beforeunload", protectDrafts);
  }, [readDrafts]);
}
