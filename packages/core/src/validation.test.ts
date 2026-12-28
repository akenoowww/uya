import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { isRpcMethod, parseRpcParams, rpcEnvelope, rpcResponseId, subscription } from "./validation";

test("accepts existing RPC defaults and strips unexpected fields", () => {
  expect(parseRpcParams("providers.list", undefined)).toEqual({});
  expect(parseRpcParams("workspace.list", { workspacePath: "/fixture", redundant: true })).toEqual({ workspacePath: "/fixture" });
  expect(parseRpcParams("runs.start", { prompt: "  review  ", mode: null, workspacePath: null })).toEqual({
    prompt: "  review  ", mode: "manual", workspacePath: null,
  });
  expect(parseRpcParams("runs.setRules", { rules: [{ providerId: "fixture", extension: ".TS" }] })).toEqual({
    rules: [{ providerId: "fixture", extension: "ts" }],
  });
  expect(parseRpcParams("providers.add", { name: " Fixture CLI ", command: " /fixture/tool ", args: [""] })).toEqual({
    name: "Fixture CLI", command: "/fixture/tool", args: [""],
  });
});

test("batch edits require a project and explicit create or update intent", () => {
  const create = { path: "b", text: "", revision: null };
  const payload = { workspacePath: "/fixture", edits: [{ path: "a", text: " new ", revision: "rev" }, create] };
  expect(parseRpcParams("workspace.applyEdits", payload)).toEqual(payload);
  for (const params of [
    { edits: [create] }, { ...payload, edits: [] }, { ...payload, edits: Array(129).fill(create) },
    { ...payload, edits: [{ path: "b", text: "b" }] }, { ...payload, edits: [{ ...create, revision: "" }] },
  ]) expect(() => parseRpcParams("workspace.applyEdits", params)).toThrow();
});

test("accepts effort, broadcast IDs, attachments, and project rules in runs.start", () => {
  const params = {
    prompt: "fixture",
    broadcastGroupId: "group_123-abc",
    includeProjectRules: false,
    attachments: [{ path: "fixture.txt", text: "😀".repeat(32_768) }],
  };
  for (const effort of ["minimal", "low", "medium", "high", "xhigh", "max"] as const) {
    expect(parseRpcParams("runs.start", { ...params, effort })).toEqual({ ...params, effort, mode: "manual" });
  }
  const invalid = [
    { effort: "maximum" },
    { broadcastGroupId: "group/123" },
    { includeProjectRules: "true" },
    { attachments: Array(11).fill({ path: "fixture.txt", text: "fixture" }) },
    { attachments: [{ path: "fixture.txt", text: "😀".repeat(32_769) }] },
    { attachments: [{ path: "fixture.txt", text: "fixture\0" }] },
    { attachments: [{ path: "", text: "fixture" }] },
    { attachments: [{ path: "fixture.txt" }] },
  ];
  for (const fields of invalid) {
    expect(() => parseRpcParams("runs.start", { prompt: "fixture", ...fields }))
      .toThrow(expect.objectContaining({ code: -32602 }));
  }
});

test("validates new history, workspace, and git RPC methods", () => {
  const workspacePath = "/fixture";
  const cases = {
    "runs.list": { limit: 200, query: '"fixture"*', workspacePath },
    "runs.conversations": { query: "", workspacePath: null },
    "runs.fork": { conversationId: "thread", upToRunId: "run", workspacePath: null },
    "runs.delete": { id: "run" },
    "runs.deleteConversation": { id: "thread", workspacePath },
    "runs.renameConversation": { id: "thread", workspacePath, title: "Renamed thread" },
    "runs.usage": { days: 30 },
    "workspace.files": { query: "fixture.ts", limit: 100, workspacePath },
    "workspace.create": { path: "fixture.txt", kind: "file", text: "", workspacePath },
    "workspace.rename": { from: "fixture.txt", to: "renamed.txt", workspacePath },
    "workspace.remove": { path: "fixture.txt", workspacePath },
    "workspace.projectRules": { workspacePath },
    "git.status": { workspacePath },
    "git.diff": { path: "fixture.txt", staged: false, workspacePath },
    "git.commit": { message: "Commit fixture", sign: true, workspacePath },
    "git.showCommit": { hash: "0123456789abcdef", workspacePath },
    "git.stash": { action: "pop", ref: "stash@{0}", workspacePath },
  };
  for (const [method, params] of Object.entries(cases)) {
    if (!isRpcMethod(method)) throw new Error(`Expected ${method} to be a supported method.`);
    expect(parseRpcParams(method, { ...params, redundant: true })).toEqual(params);
  }
  expect(parseRpcParams("runs.usage", undefined)).toEqual({});
  expect(parseRpcParams("git.diff", undefined)).toEqual({});

  const invalid = [
    () => parseRpcParams("runs.list", { query: "fixture\0" }),
    () => parseRpcParams("runs.conversations", { limit: 201 }),
    () => parseRpcParams("runs.fork", { conversationId: "thread" }),
    () => parseRpcParams("runs.fork", { conversationId: "thread", workspacePath: null, upToRunId: 3 }),
    () => parseRpcParams("runs.delete", { id: "" }),
    () => parseRpcParams("runs.deleteConversation", { id: "other/thread", workspacePath: null }),
    () => parseRpcParams("runs.renameConversation", { id: "thread", workspacePath: null, title: "  " }),
    () => parseRpcParams("runs.renameConversation", { id: "thread", workspacePath: null, title: "x".repeat(121) }),
    () => parseRpcParams("runs.usage", { days: 0 }),
    () => parseRpcParams("workspace.files", { limit: 1.5 }),
    () => parseRpcParams("workspace.files", { limit: 501 }),
    () => parseRpcParams("workspace.create", { path: "fixture", kind: "symlink" }),
    () => parseRpcParams("workspace.rename", { from: "fixture" }),
    () => parseRpcParams("workspace.remove", { path: "fixture\0" }),
    () => parseRpcParams("workspace.projectRules", { workspacePath: null }),
    () => parseRpcParams("git.status", { workspacePath: true }),
    () => parseRpcParams("git.diff", { staged: "true" }),
    () => parseRpcParams("git.commit", { message: "fixture", sign: "yes" }),
    () => parseRpcParams("git.showCommit", { hash: "HEAD" }),
    () => parseRpcParams("git.showCommit", { hash: "abc123" }),
    () => parseRpcParams("git.showCommit", { hash: "ABCDEF1" }),
    () => parseRpcParams("git.stash", { action: "apply" }),
    () => parseRpcParams("git.stash", { action: "drop", ref: "stash@{-1}" }),
    () => parseRpcParams("git.stash", { action: "pop", ref: "HEAD" }),
  ];
  for (const operation of invalid) expect(operation).toThrow(expect.objectContaining({ code: -32602 }));
});

test("accepts an empty prompt with media, local files, workspace files, text attachments, or a selection", () => {
  const image = { name: "example.png", mimeType: "image/png", base64: "eA==", bytes: 1, kind: "image" as const };
  for (const context of [
    { contextPaths: ["main.ts"] },
    { attachments: [{ path: "notes.txt", text: "" }] },
    { mediaAttachments: [image] },
    { fileAttachments: [{ name: "frontend-kit.zip", path: resolve(tmpdir(), "frontend-kit.zip") }] },
    { selection: { path: "main.ts", text: "selection", revision: "fixture" } },
  ]) {
    expect(parseRpcParams("runs.start", { prompt: "", ...context })).toEqual({ prompt: "", ...context, mode: "manual" });
  }
  for (const params of [
    { prompt: "" }, { prompt: "", contextPaths: [], attachments: [], mediaAttachments: [], fileAttachments: [] },
    { prompt: " \t", mediaAttachments: [image] },
  ]) {
    expect(() => parseRpcParams("runs.start", params)).toThrow(expect.objectContaining({ code: -32602 }));
  }
});

test("validates file attachment paths and metadata without an inline size limit", () => {
  const archive = {
    name: "frontend-kit.zip", path: resolve(tmpdir(), "frontend kit", "frontend-kit.zip"),
    bytes: 50 * 1024 * 1024, mimeType: "application/zip",
  };
  const parse = (fileAttachments: unknown) => parseRpcParams("runs.start", { prompt: "", fileAttachments });
  expect(parse(Array(20).fill(archive)).fileAttachments).toEqual(Array(20).fill(archive));
  expect(parse([{ ...archive, bytes: 0, mimeType: undefined }]).fileAttachments?.[0].bytes).toBe(0);
  expect(() => parse(Array(21).fill(archive))).toThrow("Attach up to 20 local files.");
  for (const fields of [
    { name: "" }, { name: "x".repeat(257) }, { name: "a/b" }, { name: "a\\b" }, { name: "a\0b" },
    { path: "" }, { path: "frontend-kit.zip" }, { path: `${archive.path}${"x".repeat(4096)}` },
    { path: `${archive.path}\0` }, { path: `${archive.path}\n` }, { path: `${archive.path}\u0085` },
    { bytes: -1 }, { bytes: 1.5 }, { bytes: NaN }, { bytes: Infinity }, { bytes: "10" },
    { mimeType: "x".repeat(129) }, { mimeType: 42 },
  ]) {
    expect(() => parse([{ ...archive, ...fields }])).toThrow(expect.objectContaining({ code: -32602 }));
  }
});

test("checks media filenames, formats, sizes, and strict base64 before accepting a run", () => {
  const image = { name: "fixture.png", mimeType: "image/png", base64: "Zml4dHVyZQ==", bytes: 7 };
  const invalid = [
    { name: "" }, { name: "a".repeat(257) }, { name: "a/b" }, { name: "a\\b" }, { name: "a\0b" },
    { mimeType: "image/svg+xml" }, { kind: "file" }, { bytes: 0 }, { bytes: 2.5 }, { bytes: 8 },
    { base64: "" }, { base64: "Zg\0=" }, { base64: "Zg= " }, { base64: "AQI\n" },
    { base64: "Zg===" }, { base64: "Z=g=" }, { base64: "-w==" },
  ];
  for (const fields of invalid) {
    expect(() => parseRpcParams("runs.start", { prompt: "", mediaAttachments: [{ ...image, ...fields }] }))
      .toThrow(expect.objectContaining({ code: -32602 }));
  }
  const attach = (mediaAttachments: unknown[]) => parseRpcParams("runs.start", { prompt: "", mediaAttachments });
  expect(attach(Array(8).fill(image)).mediaAttachments).toHaveLength(8);
  expect(() => attach(Array(9).fill(image))).toThrow("Attach up to 8 images or PDFs.");

  const bytes = 10 * 1024 * 1024;
  const full = { ...image, bytes, base64: Buffer.alloc(bytes).toString("base64") };
  expect(attach([full, full]).mediaAttachments?.map((item) => item.bytes)).toEqual([bytes, bytes]);
  expect(() => attach([full, full, image])).toThrow("Media attachments are limited to 20 MiB total.");
  expect(() => attach([{ ...full, bytes: bytes + 1, base64: Buffer.alloc(bytes + 1).toString("base64") }]))
    .toThrow(expect.objectContaining({ code: -32602 }));
});

test("validates the envelope and preserves a usable ID when the envelope is invalid", () => {
  expect(rpcEnvelope.safeParse({ jsonrpc: "2.0", method: "runs.list", id: 1 }).success).toBe(true);
  const wrongVersion = { jsonrpc: "1.0", method: "runs.list", id: "fixture" };
  expect(rpcEnvelope.safeParse(wrongVersion).success).toBe(false);
  expect(rpcResponseId.safeParse(wrongVersion).data?.id).toBe("fixture");
  for (const id of [null, Number.MAX_SAFE_INTEGER + 1, 1.5, {}]) {
    expect(rpcEnvelope.safeParse({ jsonrpc: "2.0", method: "runs.list", id }).success).toBe(false);
  }
  expect(isRpcMethod("providers.add")).toBe(true);
  expect(isRpcMethod("constructor")).toBe(false);
  expect(isRpcMethod("__proto__")).toBe(false);
});

test("rejects invalid payloads with fixed messages and no input or variable names", () => {
  const marker = "synthetic private marker";
  const ref = { scope: "global", path: "fixture.prompt.md" };
  for (const operation of [
    () => parseRpcParams("providers.add", { name: "Fixture", command: "./tool", args: [] }),
    () => parseRpcParams("runs.start", { prompt: "😀".repeat(128_001) }),
    () => parseRpcParams("runs.start", { prompt: "fixture\0", mode: marker }),
    () => parseRpcParams("runs.start", { prompt: "fixture", contextPaths: Array(21).fill(marker) }),
    () => parseRpcParams("runs.conversation", { id: "fixture", workspacePath: false }),
    () => parseRpcParams("prompts.render", { ref, values: { [marker]: { invalid: marker } } }),
  ]) {
    try {
      operation();
      throw new Error("Expected schema rejection.");
    } catch (error) {
      expect(error).toMatchObject({ code: -32602 });
      expect((error as Error).message).not.toContain(marker);
    }
  }
});

test("keeps literal prompt variable names without modifying the prototype", () => {
  const values = JSON.parse('{"__proto__":"literal","constructor":"fixture"}');
  const parsed = parseRpcParams("prompts.render", { ref: { scope: "global", path: "fixture.prompt.md" }, values }).values;
  expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
  expect(parsed["__proto__"]).toBe("literal");
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  expect(parsed["constructor"]).toBe("fixture");
});

test("requires a safe nonnegative replay cursor", () => {
  const parsed = subscription.safeParse({ runId: "fixture", after: 0, token: "fixture" });
  expect(parsed.success).toBe(true);
  for (const after of [-1, "0", 0.5]) {
    expect(subscription.safeParse({ runId: "fixture", after, token: "fixture" }).success).toBe(false);
  }
});

test("preserves exact workspacePath without silent trim drift across all RPC modules", () => {
  const spaced = " /fixture/space ";
  expect(parseRpcParams("workspace.list", { workspacePath: spaced }).workspacePath).toBe(spaced);
  expect(parseRpcParams("memory.get", { workspacePath: spaced }).workspacePath).toBe(spaced);
  expect(parseRpcParams("tasks.list", { workspacePath: spaced }).workspacePath).toBe(spaced);
  expect(parseRpcParams("github.repo", { workspacePath: spaced }).workspacePath).toBe(spaced);
  expect(parseRpcParams("inspector.graph", { workspacePath: spaced }).workspacePath).toBe(spaced);
  for (const method of ["workspace.list", "memory.get", "tasks.list", "github.repo", "inspector.graph"] as const) {
    expect(() => parseRpcParams(method, { workspacePath: "   " })).toThrow(expect.objectContaining({ code: -32602 }));
  }
});
