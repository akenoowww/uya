import { expect, test } from "bun:test";
import type { Bridge } from "./bridge";
import { currentDocument, diffSummary, documentLabel, reviewEntries } from "./editorTabs";
import { ensureDraftSaved, type Draft } from "./editorDrafts";
import { createWorkbench, type ProjectConfirmRequest } from "./workbench";

function setup(rpc?: Bridge["rpc"]) {
  const bench = createWorkbench();
  const workspace = { path: "C:/Project", name: "Project" };
  const prompts: ProjectConfirmRequest[] = [];
  bench.projectConfirm.current = (request) => prompts.push(request);
  bench.store.setState({ workspace, uiMode: "agent", bridge: { rpc } as Bridge });
  const state = bench.store.getState;
  function edit(path = "src/main.ts") {
    const draft: Draft = { baseline: { path, text: "disk", revision: "v1" }, text: "draft", view: null };
    bench.openFileInApp(path);
    state().editorDrafts.set(workspace.path + "\0" + path, draft);
    return draft;
  }
  return { bench, state, edit, prompts };
}

test("a preview respects unsaved and in-progress edits in the target project only", () => {
  const { state, edit } = setup();
  const draft = edit();
  const check = (root = "C:/Project", path = "src/main.ts") => ensureDraftSaved(state().editorDrafts, root, path);
  expect(() => check()).toThrow("несохранённые");
  expect(() => check("C:/Other")).not.toThrow();
  expect(() => check("C:/Project", "src/other.ts")).not.toThrow();
  draft.text = draft.baseline.text;
  draft.pendingSave = Promise.resolve();
  expect(() => check()).toThrow("Дождитесь");
  draft.pendingSave = undefined;
  expect(() => check()).not.toThrow();
});

test("diff summary counts inserts, deletions and replacements using Monaco line ranges", () => {
  expect(diffSummary([])).toEqual({ added: 0, removed: 0, count: 0 });
  expect(diffSummary([
    { originalStartLineNumber: 0, originalEndLineNumber: 0, modifiedStartLineNumber: 1, modifiedEndLineNumber: 3 },
    { originalStartLineNumber: 6, originalEndLineNumber: 7, modifiedStartLineNumber: 8, modifiedEndLineNumber: 0 },
    { originalStartLineNumber: 12, originalEndLineNumber: 12, modifiedStartLineNumber: 13, modifiedEndLineNumber: 14 },
  ])).toEqual({ added: 5, removed: 3, count: 3 });
});

test("review navigation visits only this turn's files, preserving normal diff tabs and editor drafts", () => {
  const { bench, state, edit } = setup();
  const draft = edit();
  const a = { path: "src/main.ts", status: "modified" as const };
  const b = { path: "src/foo.ts", status: "added" as const };
  const files = [a, b, a];
  const entries = reviewEntries(files, [
    { ...b, staged: true }, { ...a, staged: true }, { ...a, staged: false },
    { path: "unrelated.txt", staged: false, status: "untracked" },
  ]);
  expect(entries.map(({ path, staged }) => [path, staged])).toEqual([[a.path, false], [a.path, true], [b.path, true]]);
  bench.openDiffInApp({ mode: "git", path: a.path });
  const review = { runId: "turn", files };
  for (const { path, staged } of entries) bench.openDiffInApp({ mode: "git", path, staged, review });
  expect(state().editorTabs).toHaveLength(3);
  expect(state().inspectorDiffTarget).toEqual({ mode: "git", path: b.path, staged: true, review });
  expect([...state().editorDrafts.values()]).toEqual([draft]);
});

test("editor tabs deduplicate paths, distinguish staged changes and stay open across tool changes", () => {
  const { bench, state } = setup();
  const path = "src/main.ts";
  bench.openFileInApp(path, 19);
  bench.openFileInApp("test/main.ts");
  bench.openDiffInApp({ mode: "git", path });
  bench.openDiffInApp({ mode: "git", path, staged: true });
  bench.openDiffInApp({ mode: "git", path, staged: false });
  bench.openFileInApp(path, 22);
  const tabs = state().editorTabs;
  expect(tabs).toHaveLength(4);
  expect(tabs.slice(0, 2).map((item) => documentLabel(item, tabs))).toEqual(["src/main.ts", "test/main.ts"]);
  expect(state().inspectorFileLine).toBe(22);
  bench.setRightPanelView("search");
  bench.closeEditorTab(tabs[1]);
  expect(state().rightPanelView).toBe("search");
  bench.openFileInApp(path);
  bench.closeEditorTab();
  expect(currentDocument(state())).toMatchObject({ kind: "diff", target: { staged: false } });
  expect(state().inspectorFilePath).toBe(null);
  bench.closeEditorTab();
  expect(currentDocument(state())).toMatchObject({ kind: "diff", target: { staged: true } });
  bench.closeEditorTab();
  expect(state().rightPanelView).toBe("files");
  expect(state().inspectorDiffTarget).toBe(null);
});

test("an unsaved tab stays open until saved with the original disk revision", async () => {
  const requests: unknown[] = [];
  const { bench, state, edit, prompts } = setup((async (method, params) => {
    requests.push({ method, params });
    return { path: "src/main.ts", text: "draft", revision: "v2" };
  }) as Bridge["rpc"]);
  const draft = edit();
  bench.closeEditorTab();
  expect(state().editorTabs.length).toBe(1);
  prompts.at(-1)!.onConfirm();
  await draft.pendingSave;
  await Bun.sleep(0);
  expect(requests).toEqual([{ method: "workspace.write", params: {
    path: "src/main.ts", text: "draft", workspacePath: "C:/Project", revision: "v1",
  } }]);
  expect(state().editorTabs.length).toBe(0);
  expect(state().editorDrafts.size).toBe(0);
});

test("failed saves, later edits and a changed project never discard an editor draft", async () => {
  const { bench, state, edit, prompts } = setup(async () => { throw new Error("revision conflict"); });
  const draft = edit();
  bench.closeEditorTab();
  prompts.at(-1)!.onConfirm();
  await draft.pendingSave;
  await Bun.sleep(0);
  expect(state().editorTabs).toHaveLength(1);
  expect(state().error).toContain("revision conflict");
  draft.text = "newer";
  prompts.at(-1)!.alternative!.action();
  expect(state().editorDrafts.size).toBe(1);
  bench.closeEditorTab();
  bench.store.setState({ workspace: { path: "C:/Second", name: "Second" } });
  prompts.at(-1)!.alternative!.action();
  expect(state().editorDrafts.size).toBe(1);
  bench.store.setState({ workspace: { path: "C:/Project", name: "Project" } });
  bench.closeEditorTab();
  prompts.at(-1)!.alternative!.action();
  expect(state().editorDrafts.size).toBe(0);
});
