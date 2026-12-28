import type { ExecutionMode, ToolMeta } from "@ide/protocol";
import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCli, type CliPrepare } from "./agents";
import { prepareClaude, prepareCodex, prepareGeminiApi, prepareGeminiCli, prepareOpenCode } from "./cli-adapters";
import { geminiCliInvocation } from "./gemini";
import type { AdapterOutput, AdapterRequest, McpStdioServerSpec, Usage } from "./provider-adapter";

const workspacePath = join(tmpdir(), "uya fixture workspace");
const worktreePath = join(tmpdir(), "uya fixture worktree");
const providerSessionId = "fixture_session-123";
const fixtureMcpServers = [
  {
    name: "uya", command: join(tmpdir(), "uya's fixture server"),
    args: ["--stdio", String.raw`C:\fixture dir\bridge.json`, 'value with "quotes"'], env: { UYA_FIXTURE: "enabled" },
  },
  { name: "fixture-2", command: "fixture-server", args: [] },
] satisfies readonly McpStdioServerSpec[];

function cliFixture(id: string, options: Partial<AdapterRequest> = {}) {
  const events: { type: Parameters<AdapterOutput["emit"]>[0]; text: string; meta?: ToolMeta }[] = [];
  const request: AdapterRequest = {
    provider: { id, name: id, kind: "cli", command: process.execPath, available: true, structured: true, terminal: true },
    prompt: "Current turn",
    signal: AbortSignal.timeout(4_000),
    output: { emit: (type, text, meta) => events.push({ type, text, meta }), raw() {} },
    ...options,
  };
  const usage: Usage = {};
  return { request, events, usage };
}

function parseEvents(invocation: Awaited<ReturnType<CliPrepare>>, ...events: Record<string, unknown>[]): boolean[] {
  const { parse } = invocation;
  if (!parse) throw new Error("Expected a structured CLI parser.");
  return events.map((event) => parse(JSON.stringify(event)));
}

function argValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function argValues(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
}

const fixtureImage = { name: "screen @one,.png", mimeType: "image/png", base64: "aW1hZ2U=", bytes: 5 };
const fixturePdf = { name: "report.pdf", mimeType: "application/pdf", base64: "JVBERi0=", bytes: 5 };
const referenceDir = join(tmpdir(), "uya fixture references");
const otherReferenceDir = join(tmpdir(), "uya fixture references 2");
const fixtureFiles = [
  { name: "frontend-kit.zip", path: join(referenceDir, "frontend-kit.zip"), mimeType: "application/zip" },
  { name: "build.log", path: join(referenceDir, "build.log"), bytes: 5 * 1024 * 1024 },
  { name: "recording.mp4", path: join(otherReferenceDir, "recording.mp4"), bytes: 50 * 1024 * 1024 },
];

async function withFixture<T>(use: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "uya-cli-test-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.each([undefined, providerSessionId])("Codex passes each staged image to the appropriate exec subcommand (%p)", async (sessionId) => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("codex", {
      workspacePath, accessMode: "read-only", providerSessionId: sessionId, conversationKey: "thread",
      mediaAttachments: [fixtureImage, { ...fixtureImage, name: "next.png" }],
    });
    const { args } = await prepareCodex(request, scratch, usage);
    const paths = [join(scratch, "attachments", "0-screen__one_.png"), join(scratch, "attachments", "1-next.png")];
    const firstImage = args.indexOf("-i");
    expect(firstImage).toBeGreaterThan(args.indexOf(sessionId ? "resume" : "exec"));
    expect(args.slice(firstImage, firstImage + 5)).toEqual(["-i", paths[0], "-i", paths[1], "--skip-git-repo-check"]);
    expect(args.at(-1)).toBe("-");
    for (const path of paths) {
      expect(await readFile(path, "utf8")).toBe("image");
      if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    await expect(prepareCodex({ ...request, mediaAttachments: [fixturePdf] }, scratch, usage))
      .rejects.toThrow("Codex only supports image attachments.");
  });
});

test.each(["agent", "read-only", "isolated"] as const)("Codex keeps its existing roots on new and resumed %s turns with attached files", async (accessMode) => {
  const { request, usage } = cliFixture("codex", { workspacePath, accessMode, fileAttachments: fixtureFiles });
  for (const sessionId of [undefined, providerSessionId]) {
    const { args } = await prepareCodex({ ...request, providerSessionId: sessionId }, "", usage);
    expect(args).not.toContain("--add-dir");
    expect(args.includes("resume")).toBe(accessMode !== "isolated" && Boolean(sessionId));
    expect(args.at(-1)).toBe("-");
  }
});

test("Claude uses one stream-json user line with images, PDFs, and the current text", async () => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("claude", { mediaAttachments: [fixtureImage, fixturePdf] });
    const invocation = await prepareClaude(request, scratch, usage);
    expect(argValue(invocation.args, "--input-format")).toBe("stream-json");
    const payload = invocation.encode!("line one\nline two");
    expect(payload.split("\n")).toHaveLength(2);
    expect(payload.endsWith("\n")).toBe(true);
    expect(JSON.parse(payload)).toEqual({
      type: "user", session_id: "", parent_tool_use_id: null, message: { role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: fixtureImage.base64 } },
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: fixturePdf.base64 } },
        { type: "text", text: "line one\nline two" },
      ] },
    });
  });
});

test.each(["agent", "read-only", "isolated"] as const)("Claude passes safe external --add-dir roots outside isolated mode (%s)", async (accessMode) => {
  await withFixture(async (scratch) => {
    const protectedAttachment = { name: "id_rsa", path: join(tmpdir(), ".ssh", "id_rsa") };
    const inWorkspaceAttachment = { name: "local.ts", path: join(workspacePath, "local.ts") };
    const { request, usage } = cliFixture("claude", {
      workspacePath, accessMode, conversationKey: "conversation", providerSessionId,
      fileAttachments: [...fixtureFiles, protectedAttachment, inWorkspaceAttachment],
    });
    const { args } = await prepareClaude(request, scratch, usage);
    if (accessMode === "isolated") {
      expect(args).not.toContain("--add-dir");
    } else {
      expect(argValues(args, "--add-dir")).toEqual([referenceDir, otherReferenceDir]);
    }
    expect(argValue(args, "--resume")).toBe(accessMode === "isolated" ? undefined : providerSessionId);
  });
});

test("Gemini CLI adds native references to staged files and keeps user @ paths literal", async () => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("gemini", {
      workspacePath, accessMode: "read-only", mediaAttachments: [fixtureImage, fixturePdf],
    });
    await expect(prepareGeminiCli({ ...request, accessMode: "isolated" }, scratch, usage)).rejects.toThrow(/file reading/);
    const invocation = await prepareGeminiCli(request, scratch, usage);
    const attachDir = join(scratch, "attachments");
    const settings = JSON.parse(await readFile(join(scratch, "settings.json"), "utf8"));
    expect(settings.context.includeDirectories).toEqual([attachDir]);
    expect(argValues(invocation.args, "--include-directories")).toEqual([attachDir]);
    const prompt = invocation.encode!("@ignored.txt");
    const [imageLine, pdfLine] = prompt.split("\n");
    expect(imageLine).toStartWith("@");
    expect(imageLine).toContain("0-screen__one_.png");
    expect(pdfLine).toStartWith("@");
    expect(pdfLine).toContain("1-report.pdf");
    expect(prompt).toContain("\\u0040ignored.txt");
    expect(await readFile(join(attachDir, "1-report.pdf"), "utf8")).toBe("%PDF-");
  });
});

test("Gemini CLI includes only its private staged media directory, preserving commas in its path", async () => {
  await withFixture(async (scratch) => {
    const commaDir = join(scratch, "one,two");
    const attachDir = join(commaDir, "attachments");
    const { request, usage } = cliFixture("gemini", {
      workspacePath, accessMode: "read-only", mediaAttachments: [fixtureImage],
      fileAttachments: fixtureFiles,
    });
    const { args, env, encode } = await prepareGeminiCli(request, commaDir, usage);
    expect(args).not.toContain("--include-directories");
    expect(JSON.parse(await readFile(env!.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, "utf8")))
      .toMatchObject({ context: { includeDirectories: [attachDir] } });
    expect(encode!(request.prompt)).toContain("0-screen__one_.png");
    expect(encode!(request.prompt)).not.toContain("frontend-kit.zip");
    const isolated = await prepareGeminiCli({ ...request, accessMode: "isolated", mediaAttachments: undefined }, scratch, usage);
    expect(argValues(isolated.args, "--include-directories")).toEqual([]);
    expect(JSON.parse(await readFile(isolated.env!.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, "utf8")).context)
      .not.toHaveProperty("includeDirectories");
  });
});

test("OpenCode passes images and PDFs as repeated --file options", async () => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("opencode", { mediaAttachments: [fixtureImage, fixturePdf] });
    const { args } = await prepareOpenCode(request, scratch, usage);
    const paths = [join(scratch, "attachments", "0-screen__one_.png"), join(scratch, "attachments", "1-report.pdf")];
    expect(args.slice(-4)).toEqual(["--file", paths[0], "--file", paths[1]]);
    expect(await Promise.all(paths.map((path) => readFile(path, "utf8")))).toEqual(["image", "%PDF-"]);
  });
});

test("OpenCode keeps general file paths in the prompt without invoking its inline reader", async () => {
  const prompt = `<attached_files>\n${JSON.stringify(fixtureFiles[0])}\n</attached_files>`;
  const { request, events } = cliFixture("opencode", { accessMode: "agent", prompt, fileAttachments: fixtureFiles });
  await runCli(request, async (input, scratch, usage) => {
    const invocation = await prepareOpenCode(input, scratch, usage);
    expect(argValues(invocation.args, "--file")).toEqual([]);
    const script = `
      if (await Bun.stdin.text() !== ${JSON.stringify(prompt)}) process.exit(2);
      console.log(JSON.stringify({ type: "text", part: { text: "Received the local file path" } }));
      console.log(JSON.stringify({ type: "step_finish" }));
    `;
    return { ...invocation, args: ["--no-env-file", "-e", script], replaceEnv: true, env: {} };
  });
  expect(events).toMatchObject([{ type: "text", text: "Received the local file path" }]);
});

test("Codex separates new text items, preserves streamed chunks, and records session and cache usage", async () => {
  const { request, events, usage } = cliFixture("codex");
  const invocation = await prepareCodex(request, "", usage);
  const complete = parseEvents(invocation,
    { type: "thread.started", thread_id: providerSessionId },
    { type: "reasoning_delta", item_id: "thought", delta: "Checking the files" },
    { type: "item.completed", item: { id: "msg_1", type: "agent_message", text: "...если он есть." } },
    { type: "agent_message_delta", item_id: "msg_2", delta: "Вижу" },
    { type: "item.delta", item: { id: "msg_2", type: "agent_message" }, delta: " файл." },
    { type: "item.completed", item: { id: "msg_2", type: "agent_message", text: "Вижу файл." } },
    { type: "item.completed", item: { id: "msg_3", type: "agent_message", content: [{ type: "output_text", text: "Готово." }] } },
    { type: "turn.completed", usage: { input_tokens: 20, cached_input_tokens: 12, output_tokens: 7 } },
  );
  expect(complete).toEqual([false, false, false, false, false, false, false, true]);
  expect(events.map(({ type, text }) => [type, text])).toEqual([
    ["thinking", "Checking the files"], ["text", "...если он есть."], ["text", "\n\n"],
    ["text", "Вижу"], ["text", " файл."], ["text", "\n\n"], ["text", "Готово."],
  ]);
  expect(usage).toEqual({ providerSessionId, inputTokens: 20, cachedInputTokens: 12, outputTokens: 7 });
});

test("Codex handles anonymous deltas and attaches standalone sentence punctuation", async () => {
  const { request, events, usage } = cliFixture("codex");
  const invocation = await prepareCodex(request, "", usage);
  parseEvents(invocation,
    { type: "agent_message_delta", delta: "First" },
    { type: "agent_message_delta", delta: " sentence" },
    { type: "item.completed", item: { type: "agent_message", text: "First sentence" } },
    { type: "item.completed", item: { type: "agent_message", text: "!" } },
    { type: "item.completed", item: { type: "agent_message", text: "Second sentence." } },
  );
  expect(events.map(({ text }) => text)).toEqual(["First", " sentence", "!", "\n\n", "Second sentence."]);
});

test("Codex emits structured command, file change, MCP, and generic tool events", async () => {
  const { request, events, usage } = cliFixture("codex");
  const invocation = await prepareCodex(request, "", usage);
  const command = { id: "cmd", type: "command_execution", command: "rg fixture" };
  parseEvents(invocation,
    { type: "session.created", session_id: providerSessionId },
    { type: "item.started", item: { ...command, status: "in_progress" } },
    { type: "item.completed", item: { ...command, status: "completed", exit_code: 2, aggregated_output: "x".repeat(4_000) } },
    { type: "item.completed", item: { id: "patch", type: "file_change", changes: [{ path: "notes.txt", kind: "update" }], status: "completed" } },
    { type: "item.completed", item: { id: "mcp", type: "mcp_tool_call", tool: "read_file", arguments: { file_path: "notes.txt" },
      status: "completed", result: { content: [{ type: "text", text: "Fixture contents" }] } } },
    { type: "item.completed", item: { id: "call", type: "custom_tool_call", name: "fixture", status: "failed",
      summary: "Fixture lookup", error: { message: "Lookup failed" } } },
  );
  expect(usage.providerSessionId).toBe(providerSessionId);
  expect(events).toHaveLength(5);
  expect(events.every(({ type }) => type === "tool")).toBe(true);
  expect(events.map(({ meta }) => meta)).toMatchObject([
    { id: "cmd", name: "command_execution", kind: "shell", status: "running", command: "rg fixture", summary: "rg fixture" },
    { id: "cmd", name: "command_execution", kind: "shell", status: "error", command: "rg fixture" },
    { id: "patch", name: "file_change", kind: "edit", status: "done", path: "notes.txt" },
    { id: "mcp", name: "read_file", kind: "read", status: "done", path: "notes.txt", output: "Fixture contents" },
    { id: "call", name: "fixture", kind: "other", status: "error", summary: "Fixture lookup", output: "Lookup failed" },
  ]);
  expect(events[1].meta?.output).toBe(`${"x".repeat(1_999)}…`);
});

test("Codex reports image tool prompts, saved paths, and errors without emitting image bytes", async () => {
  const { request, events, usage } = cliFixture("codex");
  const raw: string[] = [];
  request.output.raw = (line) => raw.push(line);
  const invocation = await prepareCodex(request, "", usage);
  const encodedImage = "Zml4dHVyZSBpbWFnZSBieXRlcw==";
  const call = { id: "image-1", type: "image_generation_call" };
  parseEvents(invocation,
    { type: "item.started", item: { ...call, arguments: { prompt: "A blue icon" } } },
    { type: "item.completed", item: {
      ...call, revised_prompt: "A blue square icon", saved_path: "icons/blue.png", result: encodedImage, status: "completed",
    } },
    { type: "image_generation_end", call_id: "image-2", status: "failed", error: { message: "Generation unavailable" } },
    { type: "item.completed", item: { id: "image-3", type: "image_generation", result: encodedImage, status: "completed" } },
  );
  expect(events.map(({ meta }) => meta)).toMatchObject([
    { id: "image-1", name: "image_generation", status: "running", summary: "A blue icon" },
    { id: "image-1", name: "image_generation", status: "done", summary: "A blue square icon",
      path: "icons/blue.png", output: "Saved image to icons/blue.png" },
    { id: "image-2", name: "image_generation", status: "error", output: "Generation unavailable" },
    { id: "image-3", name: "image_generation", status: "done", summary: "Generate image" },
  ]);
  expect(JSON.stringify(events)).not.toContain(encodedImage);
  expect(raw).toEqual([]);
});

test("Codex enables native image generation only in agent mode", async () => {
  const { request, usage } = cliFixture("codex", { accessMode: "agent", workspacePath, conversationKey: "image-consult" });
  request.provider.nativeCapabilities = ["image"];
  for (const session of [undefined, providerSessionId]) {
    const { args } = await prepareCodex({ ...request, providerSessionId: session }, "", usage);
    expect(argValue(args, "--enable")).toBe("image_generation");
    expect(args.indexOf("--enable")).toBeLessThan(args.indexOf("exec"));
    expect(argValue(args, "--sandbox")).toBe("workspace-write");
  }
  for (const mode of ["isolated", "read-only"] as const) {
    const { args } = await prepareCodex({ ...request, accessMode: mode }, "", usage);
    expect(args).not.toContain("--enable");
    expect(args).not.toContain("image_generation");
  }
});

test("Codex summarizes multi-file file_change items cleanly", async () => {
  const { request, events, usage } = cliFixture("codex");
  const invocation = await prepareCodex(request, "", usage);
  parseEvents(invocation,
    {
      type: "item.completed",
      item: {
        id: "patch-2", type: "file_change", status: "completed",
        changes: [{ path: "a.ts", kind: "update" }, { path: "b.ts", kind: "update" }],
      },
    },
    {
      type: "item.completed",
      item: {
        id: "patch-4", type: "file_change", status: "completed",
        changes: [
          { path: "a.ts", kind: "update" }, { path: "b.ts", kind: "update" },
          { path: "c.ts", kind: "create" }, { path: "d.ts", kind: "delete" },
        ],
      },
    },
  );
  expect(events.map(({ meta }) => meta)).toMatchObject([
    { id: "patch-2", name: "file_change", path: "a.ts", summary: "a.ts, b.ts" },
    { id: "patch-4", name: "file_change", path: "a.ts", summary: "a.ts, b.ts (+2 more)" },
  ]);
});

test("Codex keeps the original isolation flags in isolated mode and inherits user config in agent mode without a workspace", async () => {
  const isolatedCases: Partial<AdapterRequest>[] = [{ workspacePath }, { accessMode: "isolated", workingDirectory: worktreePath }];
  for (const options of isolatedCases) {
    const { request, usage } = cliFixture("codex", { ...options, providerSessionId, conversationKey: "conversation" });
    const invocation = await prepareCodex(request, "", usage);
    expect(invocation.cwd).toBeUndefined();
    expect(invocation.useSingleTurnPrompt).toBe(false);
    expect(invocation.args).toEqual([
      "--ask-for-approval", "never", "--disable", "shell_tool", "--disable", "unified_exec", "-c", "features.hooks=false",
      "-c", "features.apps=false", "-c", "features.plugins=false", "-c", 'web_search="disabled"',
      "exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "-",
    ]);
  }
  const { request, usage } = cliFixture("codex", { accessMode: "agent", providerSessionId, conversationKey: "conversation" });
  const workspaceLess = await prepareCodex(request, "", usage);
  expect(workspaceLess.cwd).toBeUndefined();
  expect(workspaceLess.useSingleTurnPrompt).toBe(false);
  expect(workspaceLess.args).toEqual([
    "--ask-for-approval", "never", "exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "--ephemeral", "-",
  ]);
});

test.each(["read-only", "agent"] as const)("Codex inherits user config, uses the workspace sandbox, and resumes in %s mode", async (accessMode) => {
  const workingDirectory = accessMode === "read-only" ? worktreePath : undefined;
  const cwd = workingDirectory ?? workspacePath;
  const { request, usage } = cliFixture("codex", { accessMode, workingDirectory, workspacePath });
  const fresh = await prepareCodex(request, "", usage);
  expect(fresh.cwd).toBe(cwd);
  expect(argValue(fresh.args, "-C")).toBe(cwd);
  expect(argValue(fresh.args, "--sandbox")).toBe(accessMode === "agent" ? "workspace-write" : "read-only");
  expect(fresh.args).toEqual(expect.arrayContaining([
    "--ask-for-approval", "never", "--skip-git-repo-check", "--ephemeral",
  ]));
  expect(fresh.args).not.toContain("shell_tool");
  expect(fresh.args).not.toContain("--ignore-user-config");
  expect(fresh.args).not.toContain("--ignore-rules");
  expect(fresh.args).not.toContain("features.plugins=false");
  expect(fresh.args).not.toContain("features.apps=false");
  expect(fresh.args).not.toContain('web_search="disabled"');

  const conversation = { ...request, conversationKey: "conversation" };
  const persistent = await prepareCodex(conversation, "", usage);
  expect(persistent.args).not.toContain("--ephemeral");
  expect(persistent.useSingleTurnPrompt).toBe(false);

  const resumed = await prepareCodex({ ...conversation, providerSessionId }, "", usage);
  const exec = resumed.args.indexOf("exec");
  expect(resumed.args.slice(exec, exec + 4)).toEqual(["exec", "resume", providerSessionId, "--json"]);
  expect(argValue(resumed.args.slice(0, exec), "--sandbox")).toBe(argValue(fresh.args, "--sandbox"));
  expect(argValue(resumed.args.slice(0, exec), "-C")).toBe(cwd);
  expect(resumed.args).not.toContain("--ephemeral");
  expect(resumed.cwd).toBe(cwd);
  expect(resumed.useSingleTurnPrompt).toBe(true);
});

test("Codex ignores session IDs that can be parsed as flags or paths", async () => {
  for (const id of ["--last", "../session", "x".repeat(129)]) {
    const { request, usage } = cliFixture("codex", { accessMode: "agent", workspacePath, providerSessionId: id });
    const invocation = await prepareCodex(request, "", usage);
    expect(invocation.args).not.toContain("resume");
    expect(invocation.args).not.toContain(id);
    expect(invocation.useSingleTurnPrompt).toBe(false);
  }
});

test.each(["read-only", "agent", "isolated"] as const)("Codex MCP overrides respect %s mode", async (accessMode) => {
  const { request, usage } = cliFixture("codex", { accessMode, workspacePath, mcpServers: fixtureMcpServers });
  for (const sessionId of [undefined, providerSessionId]) {
    const invocation = await prepareCodex({ ...request, providerSessionId: sessionId }, "", usage);
    const overrides = invocation.args.flatMap((arg, index, args) =>
      arg === "-c" && args[index + 1]?.startsWith("mcp_servers.") ? [args[index + 1]] : [],
    );
    if (accessMode === "isolated") {
      expect(overrides).toEqual([]);
    } else {
      expect(overrides).toHaveLength(5);
      expect(Bun.TOML.parse(overrides.join("\n"))).toEqual({
        mcp_servers: Object.fromEntries(fixtureMcpServers.map(({ name, command, args, env }) => [
          name, { command, args, ...(env ? { env } : {}) },
        ])),
      });
      expect(invocation.args.indexOf(overrides[0])).toBeLessThan(invocation.args.indexOf("exec"));
    }
  }
});

const claudeModes = [
  ["isolated", undefined],
  ["read-only", "plan"],
  ["agent", "acceptEdits"],
] as const satisfies readonly (readonly [ExecutionMode, string | undefined])[];

test.each(claudeModes)("Claude applies %s settings without writing into the workspace", async (accessMode, permission) => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("claude", { accessMode, workspacePath, conversationKey: "conversation", providerSessionId });
    const invocation = await prepareClaude(request, scratch, usage);
    const isolated = accessMode === "isolated";
    expect(invocation.cwd).toBe(isolated ? undefined : workspacePath);
    expect(invocation.configDir).toBe(scratch);
    expect(argValue(invocation.args, "--permission-mode")).toBe(permission);
    expect(invocation.args.includes("--no-session-persistence")).toBe(isolated);
    expect(argValue(invocation.args, "--resume")).toBe(isolated ? undefined : providerSessionId);
    expect(invocation.useSingleTurnPrompt).toBe(!isolated);
    if (isolated) {
      expect(argValue(invocation.args, "--tools")).toBe("");
      expect(invocation.args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-chrome"]));
      expect(argValue(invocation.args, "--disallowedTools")).toBe("mcp__*");
      expect(argValue(invocation.args, "--settings")).toBe("uya-claude-settings.json");
      expect(argValue(invocation.args, "--mcp-config")).toBe("uya-empty-mcp.json");
      expect(JSON.parse(await readFile(join(scratch, "uya-claude-settings.json"), "utf8"))).toEqual({ disableAllHooks: true });
      expect(JSON.parse(await readFile(join(scratch, "uya-empty-mcp.json"), "utf8"))).toEqual({ mcpServers: {} });
      expect(invocation.env).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
    } else {
      expect(invocation.args).not.toContain("--strict-mcp-config");
      expect(invocation.args).not.toContain("--no-chrome");
      expect(invocation.args).not.toContain("--disable-slash-commands");
      expect(invocation.args).not.toContain("--disallowedTools");
      expect(invocation.args).not.toContain("--tools");
      expect(invocation.args).not.toContain("--mcp-config");
      if (accessMode === "read-only") {
        const settings = join(scratch, "uya-claude-settings.json");
        expect(argValue(invocation.args, "--settings")).toBe(settings);
        expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({ disableAllHooks: true });
        if (process.platform !== "win32") expect((await stat(settings)).mode & 0o777).toBe(0o600);
      } else {
        expect(invocation.args).not.toContain("--settings");
      }
      expect(invocation.env).toBeUndefined();
    }
  });
});

test.each(claudeModes)("Claude MCP config respects %s mode", async (accessMode) => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("claude", { accessMode, workspacePath, mcpServers: fixtureMcpServers });
    const invocation = await prepareClaude(request, scratch, usage);
    const configPath = argValue(invocation.args, "--mcp-config");
    if (!configPath) throw new Error("Expected a Claude MCP config.");
    const config = await readFile(resolve(scratch, configPath), "utf8");
    if (accessMode === "isolated") {
      expect(invocation.args).toContain("--strict-mcp-config");
      expect(config).toBe('{"mcpServers":{}}');
      expect(argValue(invocation.args, "--disallowedTools")).toBe("mcp__*");
      expect(invocation.args).not.toContain("--allowedTools");
    } else {
      // Layers Uya's MCP bridge alongside the user's own MCP servers without --strict-mcp-config.
      expect(invocation.args).not.toContain("--strict-mcp-config");
      expect(JSON.parse(config)).toEqual({
        mcpServers: Object.fromEntries(fixtureMcpServers.map(({ name, ...spec }) => [name, spec])),
      });
      expect(argValue(invocation.args, "--allowedTools")).toBe("mcp__uya__*,mcp__fixture-2__*");
      expect(invocation.args).not.toContain("--disallowedTools");
    }
  });
});

test("Claude captures init and result sessions, cached usage, and distinct tool uses", async () => {
  await withFixture(async (scratch) => {
    const { request, events, usage } = cliFixture("claude");
    const invocation = await prepareClaude(request, scratch, usage);
    const read = { type: "tool_use", id: "tool_1", name: "Read", input: { file_path: "notes.txt" } };
    parseEvents(invocation, { type: "system", subtype: "init", session_id: "init-session", model: "claude-sonnet-4-6" });
    expect(usage.providerSessionId).toBe("init-session");
    const complete = parseEvents(invocation,
      { type: "stream_event", event: { type: "content_block_start", content_block: read } },
      { type: "assistant", message: { content: [read, { type: "tool_use", id: "tool_2", name: "Bash", input: { command: "rg fixture" } }] } },
      { type: "stream_event", event: { delta: { type: "text_delta", text: "Read it." } } },
      { type: "result", subtype: "success", session_id: providerSessionId, result: "Read it.",
        usage: { input_tokens: 2, cache_read_input_tokens: 34, output_tokens: 5 } },
    );
    expect(complete).toEqual([false, false, false, true]);
    expect(events).toHaveLength(3);
    expect(events).toMatchObject([
      { type: "tool", meta: { id: "tool_1", name: "Read", kind: "read", status: "running", path: "notes.txt" } },
      { type: "tool", meta: { id: "tool_2", name: "Bash", kind: "shell", status: "running", command: "rg fixture" } },
      { type: "text", text: "Read it." },
    ]);
    expect(usage).toEqual({ providerSessionId, model: "claude-sonnet-4-6", inputTokens: 2, cachedInputTokens: 34, outputTokens: 5 });
  });
});

test("Claude merges populated assistant tool inputs, completes user tool_result blocks, and counts cache creation tokens", async () => {
  await withFixture(async (scratch) => {
    const { request, events, usage } = cliFixture("claude");
    const invocation = await prepareClaude(request, scratch, usage);
    parseEvents(invocation,
      { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id: "tool_1", name: "Read", input: {} } } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "tool_1", name: "Read", input: { file_path: "src/app.ts", description: "Read app" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool_1", content: "const ok = true;", is_error: false }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "tool_2", name: "Bash", input: { command: "false" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool_2", content: [{ type: "text", text: "Exit code 1" }], is_error: true }] } },
      { type: "result", subtype: "success", result: "Done", usage: { input_tokens: 10, cache_creation_input_tokens: 120, cache_read_input_tokens: 50, output_tokens: 8 } },
    );
    expect(events).toMatchObject([
      { type: "tool", meta: { id: "tool_1", name: "Read", kind: "read", status: "running", path: undefined } },
      { type: "tool", meta: { id: "tool_1", name: "Read", kind: "read", status: "running", path: "src/app.ts", summary: "Read app" } },
      { type: "tool", meta: { id: "tool_1", name: "Read", kind: "read", status: "done", path: "src/app.ts", output: "const ok = true;" } },
      { type: "tool", meta: { id: "tool_2", name: "Bash", kind: "shell", status: "running", command: "false" } },
      { type: "tool", meta: { id: "tool_2", name: "Bash", kind: "shell", status: "error", command: "false", output: "Exit code 1" } },
      { type: "text", text: "Done" },
    ]);
    expect(usage).toEqual({ inputTokens: 130, cachedInputTokens: 50, outputTokens: 8 });
  });
});

test("Gemini CLI stream-json parser captures init session_id and tool_use/tool_result lifecycle", async () => {
  await withFixture(async (scratch) => {
    const { request, events, usage } = cliFixture("gemini", { accessMode: "read-only", workspacePath });
    const invocation = await prepareGeminiCli(request, scratch, usage);
    const complete = parseEvents(invocation,
      { type: "init", session_id: "gem-sess-1", model: "gemini-3.8-flash" },
      { type: "tool_use", tool_id: "t1", tool_name: "read_file", parameters: { file_path: "README.md" } },
      { type: "tool_result", tool_id: "t1", status: "success", output: "# Hello" },
      { type: "message", role: "assistant", content: "Read it.", delta: true },
      { type: "result", status: "success", stats: { input_tokens: 12, output_tokens: 4 } },
    );
    expect(complete).toEqual([false, false, false, false, true]);
    expect(usage).toEqual({ providerSessionId: "gem-sess-1", model: "gemini-3.8-flash", inputTokens: 12, outputTokens: 4 });
    expect(events).toMatchObject([
      { type: "tool", meta: { id: "t1", name: "read_file", kind: "read", status: "running", path: "README.md" } },
      { type: "tool", meta: { id: "t1", name: "read_file", kind: "read", status: "done", path: "README.md", output: "# Hello" } },
      { type: "text", text: "Read it." },
    ]);
  });
});

test("OpenCode JSON parser captures sessionID, tool events, and cached read tokens", async () => {
  const { request, events, usage } = cliFixture("opencode", { accessMode: "read-only", workspacePath });
  const invocation = await prepareOpenCode(request, "/fixture/scratch", usage);
  parseEvents(invocation,
    { type: "step_start", sessionID: "ses_abc123" },
    { type: "tool_use", part: { callID: "c1", tool: "read", state: { status: "running", input: { file_path: "a.ts" } } } },
    { type: "tool_use", part: { callID: "c1", tool: "read", state: { status: "completed", title: "Read a.ts", output: "export {}" } } },
    { type: "text", part: { text: "Done" } },
    { type: "step_finish", part: { tokens: { input: 10, output: 4, cache: { read: 6 } } } },
  );
  expect(usage).toEqual({ providerSessionId: "ses_abc123", inputTokens: 10, outputTokens: 4, cachedInputTokens: 6 });
  expect(events).toMatchObject([
    { type: "tool", meta: { id: "c1", name: "read", kind: "read", status: "running", path: "a.ts" } },
    { type: "tool", meta: { id: "c1", name: "read", kind: "read", status: "done", path: "a.ts", summary: "Read a.ts", output: "export {}" } },
    { type: "text", text: "Done" },
  ]);
});

const geminiModes = [
  ["isolated", "default"],
  ["read-only", "plan"],
  ["agent", "yolo"],
] as const satisfies readonly (readonly [ExecutionMode, string])[];

test.each(geminiModes)("Gemini CLI configures %s mode and inherits user setup outside isolated", async (accessMode, approvalMode) => {
  await withFixture(async (scratch) => {
    const { args, settingsPath } = accessMode === "isolated"
      ? await geminiCliInvocation(scratch)
      : await geminiCliInvocation(scratch, "stream-json", "low", accessMode);
    expect(argValue(args, "--approval-mode")).toBe(approvalMode);
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
    if (accessMode === "isolated") {
      const policyPath = argValue(args, "--policy");
      expect(policyPath).toBe(join(scratch, "uya-read-only.toml"));
      const policy = await readFile(join(scratch, "uya-read-only.toml"), "utf8");
      expect(policy).toBe('[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n');
      expect(args).toEqual(expect.arrayContaining(["--extensions", "none"]));
    } else {
      expect(args).not.toContain("--extensions");
      expect(args).not.toContain("--allowed-mcp-server-names");
      expect(args).not.toContain("--policy");
      expect(settings).not.toHaveProperty("tools");
      expect(settings).not.toHaveProperty("skills");
      expect(settings).toHaveProperty("modelConfigs");
    }
  });
});

test.each(geminiModes)("Gemini CLI MCP settings respect %s mode", async (accessMode) => {
  await withFixture(async (scratch) => {
    const { request, usage } = cliFixture("gemini", { accessMode, workspacePath, mcpServers: fixtureMcpServers });
    const invocation = await prepareGeminiCli(request, scratch, usage);
    const settings: unknown = JSON.parse(await readFile(join(scratch, "settings.json"), "utf8"));
    if (accessMode === "isolated") {
      expect(settings).not.toHaveProperty("mcpServers");
      expect(argValue(invocation.args, "--allowed-mcp-server-names")).toStartWith("uya-disabled-");
      const policy = Bun.TOML.parse(await readFile(join(scratch, "uya-read-only.toml"), "utf8"));
      expect(policy).toEqual({ rule: [{ toolName: "*", decision: "deny", priority: 999 }] });
    } else {
      expect(settings).toEqual({
        mcpServers: Object.fromEntries(fixtureMcpServers.map(({ name, ...spec }) => [name, { ...spec, trust: true }])),
      });
      expect(invocation.args).not.toContain("--allowed-mcp-server-names");
      expect(invocation.args).not.toContain("--extensions");
    }
  });
});

test("Gemini CLI and API report normalized cache tokens, including zero", async () => {
  await withFixture(async (scratch) => {
    for (const [field, value] of [["cached_content_token_count", 8], ["cached_tokens", 6], ["cached", 0], ["total_cached_tokens", 12]] as const) {
      const counts = { [field]: value };
      const cli = cliFixture("gemini", { accessMode: "read-only", workingDirectory: worktreePath, workspacePath });
      const invocation = await prepareGeminiCli(cli.request, scratch, cli.usage);
      expect(invocation.cwd).toBe(worktreePath);
      expect(invocation.configDir).toBe(scratch);
      expect(invocation.env?.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBe(join(scratch, "settings.json"));
      expect(parseEvents(invocation, { type: "result", status: "success", stats: counts })).toEqual([true]);
      expect(cli.usage.cachedInputTokens).toBe(value);

      const api = cliFixture("gemini-api");
      const apiInvocation = await prepareGeminiApi(api.request, scratch, api.usage);
      expect(parseEvents(apiInvocation, { data: {
        event_type: "interaction.completed", interaction: { status: "completed", usage: counts },
      } })).toEqual([true]);
      expect(api.usage.cachedInputTokens).toBe(value);
    }
  });
});

const openCodeReadPermission = { "*": "deny", read: "allow", glob: "allow", grep: "allow", list: "allow" };
const openCodeModes = [
  ["isolated", { "*": "deny" }],
  ["read-only", openCodeReadPermission],
  ["agent", { ...openCodeReadPermission, edit: "allow", write: "allow" }],
] as const satisfies readonly (readonly [ExecutionMode, Record<string, string>])[];

test.each(openCodeModes)("OpenCode sets the ordered %s permission rules", async (accessMode, permission) => {
  const { request, usage } = cliFixture("opencode", { accessMode, workspacePath });
  const invocation = await prepareOpenCode(request, "/fixture/scratch", usage);
  const agent = argValue(invocation.args, "--agent");
  if (!agent) throw new Error("Expected an OpenCode agent.");
  expect(invocation.cwd).toBe(accessMode === "isolated" ? undefined : workspacePath);
  expect(invocation.env?.OPENCODE_CONFIG_DIR).toBe("/fixture/scratch");
  expect(invocation.env?.OPENCODE_PERMISSION).toBe(JSON.stringify(permission));
  expect(JSON.parse(invocation.env?.OPENCODE_CONFIG_CONTENT ?? "{}")).toMatchObject({
    permission, agent: { [agent]: { mode: "primary", permission } },
  });
});

test.each(openCodeModes)("OpenCode MCP config respects %s mode", async (accessMode, basePermission) => {
  const { request, usage } = cliFixture("opencode", { accessMode, workspacePath, mcpServers: fixtureMcpServers });
  const invocation = await prepareOpenCode(request, "/fixture/scratch", usage);
  const config: unknown = JSON.parse(invocation.env?.OPENCODE_CONFIG_CONTENT ?? "{}");
  const agent = argValue(invocation.args, "--agent");
  if (!agent) throw new Error("Expected an OpenCode agent.");
  const permission = accessMode === "isolated" ? basePermission : { ...basePermission, "uya_*": "allow", "fixture-2_*": "allow" };
  expect(invocation.env?.OPENCODE_PERMISSION).toBe(JSON.stringify(permission));
  expect(config).toMatchObject({ permission, agent: { [agent]: { permission } } });
  if (accessMode === "isolated") {
    expect(config).not.toHaveProperty("mcp");
  } else {
    expect(config).toMatchObject({ mcp: Object.fromEntries(fixtureMcpServers.map(({ name, command, args, env }) => [
      name, { type: "local", command: [command, ...args], enabled: true, ...(env ? { environment: env } : {}) },
    ])) });
  }
});

test.each([
  ["codex", prepareCodex], ["claude", prepareClaude], ["gemini", prepareGeminiCli], ["opencode", prepareOpenCode],
] as const)("%s validates MCP names only when MCP is enabled", async (provider, prepare) => {
  await withFixture(async (scratch) => {
    for (const name of ["", "uya.*", "../uya", "uya,other", "uya\n", "x".repeat(65)]) {
      const { request, usage } = cliFixture(provider, {
        accessMode: "agent", workspacePath, mcpServers: [{ ...fixtureMcpServers[0], name }],
      });
      await expect(Promise.resolve().then(() => prepare(request, scratch, usage))).rejects.toThrow("Invalid MCP server name.");
      await expect(Promise.resolve().then(() => prepare({ ...request, workspacePath: undefined }, scratch, usage))).rejects.toThrow("Invalid MCP server name.");
      await prepare({ ...request, accessMode: "isolated" }, scratch, usage);
    }
  });
});

test("runCli uses the scratch cwd and conversation history in isolated mode", async () => {
  const { request, events } = cliFixture("claude", {
    workspacePath,
    messages: [{ role: "assistant", content: "Prior response" }, { role: "user", content: "Current turn" }],
  });
  await runCli(request, async (input, scratch, usage) => {
    const invocation = await prepareClaude(input, scratch, usage);
    const script = `
      if (!(await Bun.file("uya-claude-settings.json").json()).disableAllHooks) process.exit(2);
      const prompt = await Bun.stdin.text();
      if (!prompt.includes("Prior response") || !prompt.endsWith("Current turn")) process.exit(3);
      console.log(JSON.stringify({ type: "result", subtype: "success", result: "Isolated fixture" }));
    `;
    return { ...invocation, args: ["--no-env-file", "-e", script], replaceEnv: true, env: {} };
  });
  expect(events).toMatchObject([{ type: "text", text: "Isolated fixture" }]);
});

test.each(["success", "authentication error"])("runCli keeps workspace cwd and cleans scratch after %s", async (outcome) => {
  await withFixture(async (workspace) => {
    await writeFile(join(workspace, "sentinel.txt"), "workspace fixture");
    const { request, events } = cliFixture("claude", {
      accessMode: "read-only", workspacePath: workspace, conversationKey: "conversation", providerSessionId,
      messages: [{ role: "assistant", content: "Prior response" }, { role: "user", content: "Current turn" }],
    });
    const failure = outcome === "authentication error";
    const result = failure
      ? { type: "result", subtype: "error", is_error: true, result: "API Error: 401 Authentication failed" }
      : { type: "result", subtype: "success", result: "Workspace confirmed", session_id: providerSessionId };
    const scratchDirs: string[] = [];
    const run = runCli(request, async (input, scratch, usage) => {
      scratchDirs.push(scratch);
      const invocation = await prepareClaude(input, scratch, usage);
      const script = `
        if (await Bun.file("sentinel.txt").text() !== "workspace fixture") process.exit(2);
        if (await Bun.stdin.text() !== ${JSON.stringify(input.prompt)}) process.exit(4);
        console.log(JSON.stringify(${JSON.stringify(result)}));
        process.exit(${failure ? 1 : 0});
      `;
      return { ...invocation, args: ["--no-env-file", "-e", script], replaceEnv: true, env: {} };
    });

    if (failure) {
      await expect(run).rejects.toThrow(/could not authenticate/i);
      expect(events).toEqual([]);
    } else {
      expect(await run).toMatchObject({ providerSessionId });
      expect(events).toMatchObject([{ type: "text", text: "Workspace confirmed" }]);
    }
    expect(scratchDirs).toHaveLength(1);
    expect(scratchDirs[0]).toStartWith(join(tmpdir(), "uya-run-"));
    await expect(stat(scratchDirs[0])).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(workspace)).toEqual(["sentinel.txt"]);
    expect(await readFile(join(workspace, "sentinel.txt"), "utf8")).toBe("workspace fixture");
  });
});
