import { expect, test } from "bun:test";
import { blockMatches, createThreadFind } from "./threadFind";

test("search treats syntax as literal text and crosses inline formatting", () => {
  expect(blockMatches(["начало ", "Func", "(", "a[0]", ")!"], "func(a[0])", false)).toEqual([
    { startNode: 1, startOffset: 0, endNode: 4, endOffset: 1 },
  ]);
  expect(blockMatches(["abc...", ".*"], ".*", false)).toEqual([
    { startNode: 1, startOffset: 0, endNode: 1, endOffset: 2 },
  ]);
  expect(blockMatches(["C:\\path [x] $1"], "C:\\path [x] $1", true)).toHaveLength(1);
});

test("search uses correct UTF-16 offsets after emoji, dotted I and empty spans", () => {
  expect(blockMatches(["🎄İ", "", "СНЕГ", "снег"], "снег", false)).toEqual([
    { startNode: 2, startOffset: 0, endNode: 2, endOffset: 4 },
    { startNode: 3, startOffset: 0, endNode: 3, endOffset: 4 },
  ]);
  expect(blockMatches(["🎄İСНЕГ снег"], "снег", true)).toEqual([
    { startNode: 0, startOffset: 8, endNode: 0, endOffset: 12 },
  ]);
});

test("search bounds work and skips empty queries", () => {
  expect(blockMatches(["one"], "", false)).toEqual([]);
  expect(blockMatches(["x".repeat(10000)], "x", false, 3)).toHaveLength(3);
  expect(blockMatches(["hello"], "hello", false, 0)).toEqual([]);
});

test("ordinary spaces match the spaces inserted by the code highlighter", () => {
  expect(blockMatches(["const", "\u00a0check", "\u202f=\u00a0", "42"], "const check = 42", false)).toEqual([
    { startNode: 0, startOffset: 0, endNode: 3, endOffset: 2 },
  ]);
});

test("find follows the target split, leaves unknown panes alone and ignores stale cleanup", () => {
  const find = createThreadFind();
  const visible = new Set<string>();
  const toggle = (id: string) => (show: boolean) => { if (show) visible.add(id); else visible.delete(id); };
  const unmount = find.register("a", toggle("a"));
  find.register("b", toggle("b"));
  find.register("a", toggle("a"));
  unmount();
  expect(find.open("a")).toBe(true);
  expect(find.open("unknown")).toBe(false);
  expect([...visible]).toEqual(["a"]);
  expect(find.open("b")).toBe(true);
  expect([...visible]).toEqual(["b"]);
});
