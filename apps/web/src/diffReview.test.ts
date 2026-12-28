import { beforeEach, expect, test } from "bun:test";
import {
  type DiffReviewComment,
  MAX_REVIEW_SNIPPET_CHARS,
  MAX_REVIEW_SNIPPET_LINES,
  formatDiffReviewPrompt,
  formatLineRange,
  formatReviewCountRu,
  trimReviewSnippet,
  useDiffReviewStore,
} from "./diffReview";

beforeEach(() => {
  useDiffReviewStore.setState({ byWorkspace: {} });
});

test("addComment adds normalized comments and rejects blank notes", () => {
  const store = useDiffReviewStore.getState();
  expect(store.addComment({
    workspacePath: "/work/a",
    path: "src/app.ts",
    startLine: 10,
    endLine: 12,
    comment: "   ",
  })).toBeNull();
  expect(useDiffReviewStore.getState().byWorkspace).toEqual({});

  const added = store.addComment({
    workspacePath: "/work/a",
    path: "src/app.ts",
    startLine: 22,
    endLine: 14,
    snippet: "const x = 1;\r\nconst y = 2;",
    comment: "  Проверь порядок аргументов  ",
  });

  expect(added).not.toBeNull();
  expect(added).toMatchObject({
    workspacePath: "/work/a",
    path: "src/app.ts",
    startLine: 14,
    endLine: 22,
    snippet: "const x = 1;\nconst y = 2;",
    comment: "Проверь порядок аргументов",
  });
  expect(useDiffReviewStore.getState().byWorkspace["/work/a"]).toHaveLength(1);
});

test("updateComment, removeComment, clearFileComments, and clearWorkspaceComments isolate workspaces", () => {
  const { addComment, updateComment, removeComment, clearFileComments, clearWorkspaceComments } =
    useDiffReviewStore.getState();

  const a1 = addComment({
    workspacePath: "/work/a",
    path: "src/one.ts",
    startLine: 5,
    endLine: 5,
    comment: "Первый комментарий",
  })!;
  const a2 = addComment({
    workspacePath: "/work/a",
    path: "src/two.ts",
    startLine: 12,
    endLine: 16,
    comment: "Второй комментарий",
  })!;
  const b1 = addComment({
    workspacePath: "/work/b",
    path: "src/one.ts",
    startLine: 8,
    endLine: 8,
    comment: "Комментарий в другом проекте",
  })!;

  expect(updateComment(a1.id, "  Обновлённый комментарий  ")).toBe(true);
  expect(updateComment(a1.id, "   ")).toBe(false);
  expect(updateComment("missing-id", "Несуществующий")).toBe(false);
  expect(useDiffReviewStore.getState().byWorkspace["/work/a"]?.[0]?.comment).toBe("Обновлённый комментарий");
  expect(useDiffReviewStore.getState().byWorkspace["/work/b"]?.[0]?.comment).toBe("Комментарий в другом проекте");

  clearFileComments("/work/a", "src/one.ts");
  expect(useDiffReviewStore.getState().byWorkspace["/work/a"]?.map((c) => c.id)).toEqual([a2.id]);
  expect(useDiffReviewStore.getState().byWorkspace["/work/b"]?.map((c) => c.id)).toEqual([b1.id]);

  removeComment(a2.id);
  expect(useDiffReviewStore.getState().byWorkspace["/work/a"]).toBeUndefined();
  expect(useDiffReviewStore.getState().byWorkspace["/work/b"]?.map((c) => c.id)).toEqual([b1.id]);

  clearWorkspaceComments("/work/b");
  expect(useDiffReviewStore.getState().byWorkspace).toEqual({});
});

test("formatDiffReviewPrompt groups by path, formats line ranges, and omits empty snippets", () => {
  expect(formatDiffReviewPrompt([])).toBe("");

  const comments: DiffReviewComment[] = [
    {
      id: "1",
      workspacePath: "/work/a",
      path: "src/app.ts",
      startLine: 40,
      endLine: 40,
      comment: "Убрать лишний console.log",
      createdAt: 20,
    },
    {
      id: "2",
      workspacePath: "/work/a",
      path: "src/utils.ts",
      startLine: 3,
      endLine: 7,
      snippet: "  function parse(x: string) {\n    return Number(x);\n  }\n",
      comment: "Обработать NaN",
      createdAt: 30,
    },
    {
      id: "3",
      workspacePath: "/work/a",
      path: "src/app.ts",
      startLine: 14,
      endLine: 22,
      snippet: "const total = a + b;",
      comment: "Вынести расчёт в хелпер",
      createdAt: 10,
    },
  ];

  const prompt = formatDiffReviewPrompt(comments);
  expect(prompt).toContain("замечания по ревью diff");
  expect(prompt).toContain("### `src/app.ts`");
  expect(prompt).toContain("### `src/utils.ts`");
  expect(prompt).toContain("`src/app.ts:L14-L22`");
  expect(prompt).toContain("`src/app.ts:L40`");
  expect(prompt).toContain("`src/utils.ts:L3-L7`");
  expect(prompt).toContain("Замечание: Вынести расчёт в хелпер");
  expect(prompt).toContain("Замечание: Убрать лишний console.log");
  expect(prompt).toContain("Замечание: Обработать NaN");

  // Sorted top-to-bottom within the same file
  expect(prompt.indexOf("src/app.ts:L14-L22")).toBeLessThan(prompt.indexOf("src/app.ts:L40"));
  // First-seen file order preserved
  expect(prompt.indexOf("### `src/app.ts`")).toBeLessThan(prompt.indexOf("### `src/utils.ts`"));
});

test("trimReviewSnippet caps at 12 lines and 800 chars, and prompt handles triple backticks safely", () => {
  const twentyLines = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");
  const cappedLines = trimReviewSnippet(twentyLines);
  expect(cappedLines.split("\n")).toHaveLength(MAX_REVIEW_SNIPPET_LINES);
  expect(cappedLines).toContain("const line12 = 12;");
  expect(cappedLines).not.toContain("const line13 = 13;");
  expect(cappedLines.endsWith("…")).toBe(true);

  const hugeSingleLine = "x".repeat(1500);
  const cappedChars = trimReviewSnippet(hugeSingleLine);
  expect(cappedChars.length).toBeLessThanOrEqual(MAX_REVIEW_SNIPPET_CHARS);
  expect(cappedChars.endsWith("…")).toBe(true);

  const promptWithTicks = formatDiffReviewPrompt([{
    id: "t1",
    workspacePath: "/work/a",
    path: "README.md",
    startLine: 1,
    endLine: 3,
    snippet: "```ts\nconst ok = true;\n```",
    comment: "Обновить пример",
    createdAt: 1,
  }]);
  expect(promptWithTicks).toContain("````\n```ts\nconst ok = true;\n```\n````");
});

test("formatLineRange and formatReviewCountRu format edge cases cleanly", () => {
  expect(formatLineRange(14, 22)).toBe("L14-L22");
  expect(formatLineRange(14, 14)).toBe("L14");
  expect(formatLineRange(0, -5)).toBe("L1");
  expect(formatReviewCountRu(1)).toBe("1 замечание");
  expect(formatReviewCountRu(2)).toBe("2 замечания");
  expect(formatReviewCountRu(5)).toBe("5 замечаний");
  expect(formatReviewCountRu(11)).toBe("11 замечаний");
  expect(formatReviewCountRu(21)).toBe("21 замечание");
  expect(formatReviewCountRu(24)).toBe("24 замечания");
});
