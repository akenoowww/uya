import { describe, expect, test } from "bun:test";
import type { RpcCall } from "@ide/protocol";
import { applyUnifiedDiff, extractTargetPath, isShellLanguage, isUnifiedDiff, parseMultiFileUnifiedDiff, readPatchSource } from "./patchApply";

describe("patchApply", () => {
  test("applies only checked hunks against original positions, preserving final newline markers", () => {
    const diff = "@@ -1 +1,2 @@\n-A\n+a\n+extra\n@@ -3 +4 @@\n-C\n+c\n\\ No newline at end of file";
    const src = "A\r\nB\r\nC\r\n";
    expect(applyUnifiedDiff(src, diff, new Set([0]))).toEqual({ ok: true, text: "a\r\nextra\r\nB\r\nC\r\n" });
    expect(applyUnifiedDiff(src, diff, new Set([1]))).toEqual({ ok: true, text: "A\r\nB\r\nc" });
    expect(applyUnifiedDiff(src, diff, new Set())).toEqual({ ok: true, text: src });
    expect(applyUnifiedDiff(src, diff, new Set([9])).ok).toBe(false);
    expect(applyUnifiedDiff(src, diff.replace("-A", "-stale"), new Set([1])).ok).toBe(true);
  });

  test("detects unified diff blocks and extracts target file path", () => {
    const diff = [
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      " export { a, b };",
    ].join("\n");

    expect(isUnifiedDiff("diff", diff)).toBe(true);
    expect(isUnifiedDiff(undefined, diff)).toBe(true);
    expect(extractTargetPath("diff", diff)).toBe("src/example.ts");
  });

  test("extracts path from leading comment in regular code block", () => {
    expect(extractTargetPath("ts", "// apps/web/src/App.tsx\nexport function App() {}")).toBe("apps/web/src/App.tsx");
    expect(extractTargetPath("python", "# src/main.py\nprint(1)")).toBe("src/main.py");
    expect(extractTargetPath("ts", "// ../escape.ts\n")).toBeUndefined();
  });

  test("applies multi-hunk unified diff with line offset drift", () => {
    const original = [
      "// extra header",
      "const a = 1;",
      "const b = 2;",
      "const c = 3;",
      "const d = 4;",
      "",
    ].join("\n");
    const diff = [
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 20;",
      " const c = 3;",
      "@@ -4,1 +4,2 @@",
      " const d = 4;",
      "+const e = 5;",
    ].join("\n");

    const applied = applyUnifiedDiff(original, diff);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.text).toBe([
        "// extra header",
        "const a = 1;",
        "const b = 20;",
        "const c = 3;",
        "const d = 4;",
        "const e = 5;",
        "",
      ].join("\n"));
    }
  });

  test("returns error when hunk context does not match", () => {
    const result = applyUnifiedDiff("const x = 1;\n", "@@ -1,1 +1,1 @@\n-const y = 2;\n+const y = 3;\n");
    expect(result.ok).toBe(false);
  });

  test("positions zero-context insertions after the specified original line", () => {
    const patch = "@@ -0,0 +1 @@\n+first\n@@ -1,0 +3 @@\n+middle\n@@ -2,0 +5 @@\n+last\n";
    expect(applyUnifiedDiff("A\nB\n", patch)).toEqual({ ok: true, text: "first\nA\nmiddle\nB\nlast\n" });
    expect(applyUnifiedDiff("A\n", "@@ -4,0 +5 @@\n+lost\n").ok).toBe(false);
  });

  test("preserves line endings and respects both sides of the final newline marker", () => {
    const marker = "\\ No newline at end of file\n";
    expect(applyUnifiedDiff("a\r\nb\r\n", "@@ -1 +1 @@\n-a\n+c\n")).toEqual({ ok: true, text: "c\r\nb\r\n" });
    expect(applyUnifiedDiff("a\n", "@@ -1 +0,0 @@\n-a\n")).toEqual({ ok: true, text: "" });
    expect(applyUnifiedDiff("a", "@@ -1 +1 @@\n-a\n" + marker + "+b\n")).toEqual({ ok: true, text: "b\n" });
    expect(applyUnifiedDiff("a\n", "@@ -1 +1 @@\n-a\n+b\n" + marker)).toEqual({ ok: true, text: "b" });
    expect(applyUnifiedDiff("a", "@@ -1 +1 @@\n-a\n" + marker + "+b\n" + marker)).toEqual({ ok: true, text: "b" });
    expect(applyUnifiedDiff("a\nb", "@@ -1 +1 @@\n-a\n+c\n")).toEqual({ ok: true, text: "c\nb" });
  });

  test("distinguishes header-like hunk content from file headers", () => {
    const diff = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n--- old\n+++ new\n";
    expect(parseMultiFileUnifiedDiff(diff).map((file) => file.path)).toEqual(["a.txt"]);
    expect(applyUnifiedDiff("-- old\n", diff)).toEqual({ ok: true, text: "++ new\n" });
    expect(extractTargetPath("diff", "@@ -1 +1 @@\n--- old\n+++ new\n")).toBeUndefined();
    const noPrefix = "--- b/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n";
    expect(parseMultiFileUnifiedDiff(noPrefix)[0]?.path).toBe("b/file");
  });

  test("rejects truncated hunks, overlapping edits and ambiguous relocation", () => {
    expect(applyUnifiedDiff("a\n", "@@ -1,2 +1 @@\n-a\n+b\n").ok).toBe(false);
    expect(applyUnifiedDiff("a\n", "@@ -1 +1 @@\n-a\n+b\n+extra\n").ok).toBe(false);
    expect(applyUnifiedDiff("a\n", "@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-b\n+c\n").ok).toBe(false);
    expect(applyUnifiedDiff("a\nb\na\n", "@@ -2 +2 @@\n-a\n+x\n").ok).toBe(false);
  });

  test("never applies another file's deletion or a partial multi-file patch to the first file", () => {
    const change = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-A\n+B\n";
    const drop = "diff --git a/b b/b\n--- a/b\n+++ /dev/null\n@@ -1 +0,0 @@\n-X\n";
    expect(parseMultiFileUnifiedDiff(change + drop)).toEqual([]);
    expect(applyUnifiedDiff("A\nX\n", change + drop).ok).toBe(false);
    expect(applyUnifiedDiff("X\n", drop).ok).toBe(false);
    expect(parseMultiFileUnifiedDiff(change + "--- a/b\n+++ b/b\n@@ -1 +1 @@\n-X\n")).toEqual([]);
    expect(parseMultiFileUnifiedDiff(change + change)).toEqual([]);
  });

  test("supports a single new file and does not prepend its contents to an existing file", () => {
    const diff = "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new\n";
    expect(parseMultiFileUnifiedDiff(diff)).toMatchObject([{ path: "new.txt", isNewFile: true }]);
    expect(applyUnifiedDiff("", diff)).toEqual({ ok: true, text: "new\n" });
    expect(applyUnifiedDiff("existing\n", diff).ok).toBe(false);
  });

  test("only creates missing files and rejects collisions even with an empty file", async () => {
    const read = (async () => ({ path: "a", text: "", revision: "r1" })) as RpcCall;
    const missing = async () => { throw Object.assign(new Error("missing"), { code: -32004 }); };
    const denied = async () => { throw Object.assign(new Error("denied"), { code: -32003 }); };
    await expect(readPatchSource(missing, "/project", "a", true)).resolves.toBeNull();
    await expect(readPatchSource(missing, "/project", "a", false)).rejects.toThrow("missing");
    await expect(readPatchSource(denied, "/project", "a", true)).rejects.toThrow("denied");
    await expect(readPatchSource(read, "/project", "a", true)).rejects.toThrow("already exists");
  });

  test("identifies shell code block languages", () => {
    expect(isShellLanguage("sh")).toBe(true);
    expect(isShellLanguage("bash")).toBe(true);
    expect(isShellLanguage("zsh")).toBe(true);
    expect(isShellLanguage("powershell")).toBe(true);
    expect(isShellLanguage("typescript")).toBe(false);
    expect(isShellLanguage(undefined)).toBe(false);
  });

  test("parses multi-file git unified diff patches", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      "-export const a = 1;",
      "+export const a = 2;",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- /dev/null",
      "+++ b/src/b.ts",
      "@@ -0,0 +1,1 @@",
      "+export const b = 3;",
    ].join("\n");

    const parsed = parseMultiFileUnifiedDiff(patch);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.path).toBe("src/a.ts");
    expect(parsed[0]?.isNewFile).toBe(false);
    expect(parsed[1]?.path).toBe("src/b.ts");
    expect(parsed[1]?.isNewFile).toBe(true);
  });
});
