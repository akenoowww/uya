import { expect, test } from "bun:test";
import { toolActivity } from "./toolActivity";
import type { ToolMeta } from "@ide/protocol";

const read: ToolMeta = { name: "Read", kind: "read", status: "done", path: "src/main.ts" };

test("a path-only summary becomes an action and one file link without manufacturing output", () => {
  expect(toolActivity("src/main.ts", { ...read, summary: "src/main.ts" })).toEqual({
    label: "Чтение", summary: "src/main.ts", path: "src/main.ts", file: "main.ts", command: "", output: "",
  });
  const path = "C:\\My Project\\тест.ts";
  expect(toolActivity(path, { ...read, kind: "edit", path, summary: path, output: "diff" }))
    .toMatchObject({ label: "Изменение", file: "тест.ts", path, output: "diff" });
});

test("trailing file links preserve the action and never swallow other filenames or output", () => {
  for (const summary of ["Чтение main.ts", "Чтение src/main.ts"]) {
    expect(toolActivity("result", { ...read, summary })).toMatchObject({ label: "Чтение", file: "main.ts", output: "result" });
  }
  expect(toolActivity("", { ...read, summary: "Чтение domain.ts" }).label).toBe("Чтение domain.ts");
  expect(toolActivity("", { ...read, summary: "src/main.ts, src/lib.ts" }).label).toContain("src/lib.ts");
});

test("command details and errors are not rewritten for display", () => {
  const command = "cat src/main.ts";
  expect(toolActivity(command, { ...read, kind: "shell", status: "error", command, output: "denied" }))
    .toMatchObject({ label: command, command, output: "denied", path: "src/main.ts" });
  expect(toolActivity("", { ...read, kind: "search", summary: "match main.ts" }).label).toBe("match main.ts");
  expect(toolActivity("line one\nline two")).toMatchObject({ label: "line one", output: "line one\nline two" });
});
