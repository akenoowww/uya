import type { ApprovalDecision, ToolMeta } from "@ide/protocol";
import { afterEach, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { closeAcpConversation, runAcpCli, shutdownAcpSessions } from "./acp-runner";
import type { AdapterApprovalPrompt, AdapterRequest, McpStdioServerSpec } from "./provider-adapter";
import { AcpSessionPool, type AcpSession } from "./session-pool";

const workspace = realpathSync(process.cwd());
const permissionOptions = [
  { optionId: "permit-once", kind: "allow_once", name: "Allow once" },
  { optionId: "permit-session", kind: "allow_session", name: "Allow for session" },
  { optionId: "deny", kind: "reject_once", name: "Reject" },
];
const uyaMcpServer = {
  name: "uya", command: "/fixture/uya", args: ["--stdio"], env: { UYA_FIXTURE: "enabled" },
} satisfies McpStdioServerSpec;

interface FixturePermission {
  toolCall: Record<string, unknown>;
  options?: typeof permissionOptions;
}

interface Fixture {
  steer?: boolean;
  initialMode?: string;
  ignoreModeChange?: boolean;
  tools?: FixturePermission[];
  updates?: Record<string, unknown>[];
  loadUpdates?: Record<string, unknown>[];
  usage?: Record<string, number>;
  exitDuringPrompt?: boolean;
  readBridgeConfig?: "startup" | "prompt";
  imageSupport?: boolean;
  omitPromptCapabilities?: boolean;
  loadSession?: boolean;
  resumeCapability?: boolean;
  additionalDirectories?: boolean;
  failLoad?: boolean | "not-found" | "method-not-found";
  modes?: { currentModeId?: string; availableModes: { id: string; name?: string }[] };
  modeOption?: { currentValue: string; options: string[] };
}

interface BridgeConfig {
  url: string;
  token: string;
}

interface FixtureLog {
  cwd: string;
  pwd?: string;
  oldpwd?: string;
  pid: number;
  requests: { id: number; method: string; params: Record<string, unknown> }[];
  decisions: { outcome: string; optionId?: string }[];
  bridge?: { path: string; config: BridgeConfig };
}

const fixtureProgram = String.raw`
import { accessSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

let sessionId = "fixture-" + process.pid;
const requests = [];
let decisions = [];
let promptId;
let permissionIndex = 0;
let model = "fixture-default";
let effort = "low";
let mode = fixture.modeOption?.currentValue ?? fixture.modes?.currentModeId ?? fixture.initialMode;
let bridgePath;
let startupBridgeConfig;

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function reply(id, result) {
  send({ id, result });
}

function update(update) {
  send({ method: "session/update", params: { sessionId, update } });
}

function configOptions() {
  return [
    { id: "model", category: "model", currentValue: model, options: ["fixture-default", "fixture-next"] },
    { id: "effort", category: "thought_level", currentValue: effort, options: ["low", "medium", "high"] },
    ...(fixture.modeOption
      ? [{ id: "mode", category: "mode", currentValue: mode, options: fixture.modeOption.options }]
      : fixture.initialMode
        ? [{ id: "mode", category: "mode", currentValue: mode, options: ["default", "accept-edits", "auto", "plan"] }]
        : []),
  ];
}

function nextPermission() {
  const permission = fixture.tools?.[permissionIndex++];
  if (permission) {
    send({
      id: "permission-" + permissionIndex, method: "session/request_permission",
      params: { sessionId, options: defaults, ...permission },
    });
    return;
  }
  const bridge = bridgePath && { path: bridgePath, config: startupBridgeConfig ?? JSON.parse(readFileSync(bridgePath, "utf8")) };
  const log = { pid: process.pid, cwd: process.cwd(), pwd: process.env.PWD, oldpwd: process.env.OLDPWD, requests, decisions, bridge };
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(log) } });
  reply(promptId, { stopReason: "end_turn", usage: fixture.usage ?? { inputTokens: 21, cachedInputTokens: 4, outputTokens: 9 } });
}

const methods = {
  initialize(message) {
    const sessionCapabilities = {
      ...(fixture.resumeCapability ? { resume: {} } : {}),
      ...(fixture.additionalDirectories ? { additionalDirectories: {} } : {}),
    };
    reply(message.id, {
      protocolVersion: 1,
      ...(fixture.steer && { agentInfo: { name: "Antigravity ACP Server", version: "1.5.18" } }),
      agentCapabilities: {
        ...(fixture.omitPromptCapabilities ? {} : { promptCapabilities: { image: fixture.imageSupport } }),
        ...(fixture.loadSession ? { loadSession: true } : {}),
        ...(Object.keys(sessionCapabilities).length ? { sessionCapabilities } : {}),
      },
    });
  },
  "session/load"(message) {
    if (fixture.failLoad) {
      const code = fixture.failLoad === "method-not-found" ? -32601 : -32002;
      send({ id: message.id, error: { code, message: "Load failed" } });
      return;
    }
    sessionId = message.params.sessionId;
    for (const event of fixture.loadUpdates ?? []) update(event);
    reply(message.id, {
      configOptions: configOptions(),
      ...(fixture.modes ? { modes: fixture.modes } : {}),
    });
  },
  "session/resume"(message) {
    sessionId = message.params.sessionId;
    reply(message.id, {
      sessionId,
      configOptions: configOptions(),
      ...(fixture.modes ? { modes: fixture.modes } : {}),
    });
  },
  "session/new"(message) {
    if (fixture.readBridgeConfig) {
      bridgePath = message.params.mcpServers.find(({ name }) => name === "uya").args.at(-1);
      accessSync(bridgePath);
      if (fixture.readBridgeConfig === "startup") startupBridgeConfig = JSON.parse(readFileSync(bridgePath, "utf8"));
    }
    reply(message.id, {
      sessionId,
      configOptions: configOptions(),
      models: { availableModels: [{ modelId: "fixture-legacy" }] },
      ...(fixture.modes ? { modes: fixture.modes } : {}),
    });
  },
  "session/set_mode"(message) {
    mode = message.params.modeId;
    reply(message.id, {});
  },
  "session/set_config_option"(message) {
    const { configId, value } = message.params;
    if (configId === "model") model = value;
    if (configId === "effort") effort = value;
    if (configId === "mode" && !fixture.ignoreModeChange) mode = value;
    reply(message.id, { configOptions: configOptions() });
  },
  "session/set_model"(message) {
    model = message.params.modelId;
    reply(message.id, {});
  },
  "session/prompt"(message) {
    if (fixture.steer && !promptId) {
      promptId = message.id;
      return;
    }
    if (fixture.steer) reply(promptId, { stopReason: "end_turn" });
    if (fixture.exitDuringPrompt) process.exit(17);
    promptId = message.id;
    permissionIndex = 0;
    decisions = [];
    for (const event of fixture.updates ?? []) update(event);
    nextPermission();
  },
  "session/cancel"() {},
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method) {
    requests.push(message);
    methods[message.method](message);
  } else if (message.id === "permission-" + permissionIndex) {
    decisions.push(message.result.outcome);
    nextPermission();
  }
});
`;

type FixtureRequest = Partial<Omit<AdapterRequest, "provider" | "output">>;
const pools = new Set<AcpSessionPool>();

function startFixture(fixture: Fixture, request: FixtureRequest = {}, pool?: AcpSessionPool,
  setSteering?: AdapterRequest["output"]["setSteering"]) {
  if (pool) pools.add(pool);
  const toolEvents: { title: string; meta: ToolMeta | undefined }[] = [];
  const messages: string[] = [];
  const script = "const fixture = " + JSON.stringify(fixture)
    + ";\nconst defaults = " + JSON.stringify(permissionOptions) + ";\n" + fixtureProgram;
  const run = runAcpCli({
    provider: {
      id: "fixture-acp", name: "Fixture ACP", kind: "cli", available: true,
      structured: true, terminal: false, command: process.execPath,
    },
    prompt: "Fixture prompt", signal: AbortSignal.timeout(2_500), ...request,
    output: {
      setSteering,
      raw() {},
      emit(type, text, meta) {
        if (type === "tool") toolEvents.push({ title: text, meta });
        if (type === "text") messages.push(text);
      },
    },
  }, { args: ["--no-env-file", "-e", script], fallbackError: "The ACP fixture stopped early.", pool });
  return { run, toolEvents, messages };
}

async function runFixture(fixture: Fixture, request?: FixtureRequest, pool?: AcpSessionPool) {
  const { run, toolEvents, messages } = startFixture(fixture, request, pool);
  const usage = await run;
  expect(messages).toHaveLength(1);
  const log: FixtureLog = JSON.parse(messages[0]);
  return { usage, log, toolEvents };
}

function selected(...ids: string[]) {
  return ids.map((optionId) => ({ outcome: "selected", optionId }));
}

afterEach(async () => {
  await Promise.all([shutdownAcpSessions(), ...[...pools].map((pool) => pool.closeAll())]);
  pools.clear();
});

test("ACP sends image blocks when initialize reports image support", async () => {
  const mediaAttachments = [{ name: "picture.png", mimeType: "image/png", base64: "aW1hZ2U=", bytes: 5 }];
  const { log } = await runFixture({ imageSupport: true }, { mediaAttachments });
  expect(log.requests.find(({ method }) => method === "session/prompt")?.params.prompt).toEqual([
    { type: "text", text: "Fixture prompt" },
    { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
  ]);
});

test("ACP rejects PDF attachments", async () => {
  const file = { name: "picture.png", mimeType: "image/png", base64: "aW1hZ2U=", bytes: 5 };
  await expect(startFixture({ imageSupport: true }, {
    mediaAttachments: [{ ...file, name: "file.pdf", mimeType: "application/pdf" }],
  }).run).rejects.toThrow(/only supports image/);
});

test.each([{ imageSupport: false }, {}, { omitPromptCapabilities: true }] satisfies Fixture[])(
  "ACP requires explicit image support before prompting with media (%p)", async (capabilities) => {
    const mediaAttachments = [{ name: "picture.png", mimeType: "image/png", base64: "aW1hZ2U=", bytes: 5 }];
    await expect(startFixture({ ...capabilities, exitDuringPrompt: true }, { mediaAttachments }).run)
      .rejects.toThrow(/does not support image attachments in this session/);
  },
);

test("omitting access mode uses an isolated one-shot cwd and rejects permissions", async () => {
  const { usage, log } = await runFixture({
    tools: [
      { toolCall: { kind: "read", title: "read_file" } },
      { toolCall: { kind: "shell" }, options: permissionOptions.slice(0, 1) },
    ],
  }, { workingDirectory: workspace });
  const cwd = log.requests.find(({ method }) => method === "session/new")?.params.cwd;
  expect(typeof cwd).toBe("string");
  expect(basename(cwd as string)).toStartWith("uya-run-");
  expect(basename(log.cwd)).toBe(basename(cwd as string));
  expect(existsSync(log.cwd)).toBe(false);
  expect(log.decisions).toEqual([...selected("deny"), { outcome: "cancelled" }]);
  expect(usage).toEqual({
    providerSessionId: "fixture-" + log.pid, model: "fixture-default", inputTokens: 21, cachedInputTokens: 4, outputTokens: 9,
  });
});

test("read-only uses the working directory and allows only read and search tools", async () => {
  const { log } = await runFixture({
    updates: [
      { sessionUpdate: "tool_call", toolCallId: "grep", title: "grep" },
      { sessionUpdate: "tool_call", toolCallId: "mode", kind: "switch_mode", title: "read_file" },
    ],
    tools: [
      { toolCall: { kind: "read", title: "Read document" } },
      { toolCall: { toolCallId: "grep" } },
      { toolCall: { kind: "search", title: "Search documents" } },
      { toolCall: { kind: "edit", title: "Edit document" } },
      { toolCall: { kind: "execute", title: "Run fixture" } },
      { toolCall: { kind: "read", title: "read_file", rawInput: { command: "echo fixture" } } },
      { toolCall: { kind: "search", title: "delete_file" } },
      { toolCall: { kind: "read", rawInput: { path: "document.txt", content: "replacement" } } },
      { toolCall: { kind: "search", rawInput: { command: "", arguments: { cmd: "echo fixture" } } } },
      { toolCall: { kind: "other", rawInput: "grep" } },
      { toolCall: { toolCallId: "mode" } },
    ],
  }, { accessMode: "read-only", workspacePath: tmpdir(), workingDirectory: workspace });
  expect(log.cwd).toBe(workspace);
  expect(log.requests.find(({ method }) => method === "session/new")?.params).toEqual({ cwd: workspace, mcpServers: [] });
  expect(log.decisions).toEqual(selected("permit-once", "permit-once", "permit-once", ...Array<string>(8).fill("deny")));
  expect(existsSync(workspace)).toBe(true);
});

test("agent mode uses workspacePath and fails closed without an approval callback", async () => {
  const { log } = await runFixture({
    tools: [{ toolCall: { title: "list_dir" } }, { toolCall: { kind: "write", title: "Write file" } }],
  }, { accessMode: "agent", workspacePath: workspace });
  expect(log.cwd).toBe(workspace);
  expect(log.requests[1].params.cwd).toBe(workspace);
  expect(log.decisions).toEqual(selected("permit-once", "deny"));
});

test("agent mode without a working directory runs in a scratch dir with interactive approvals", async () => {
  let approvals = 0;
  const requestApproval = async (): Promise<ApprovalDecision> => {
    approvals++;
    return "allow_once";
  };
  const { log } = await runFixture({
    tools: [{ toolCall: { kind: "read" } }, { toolCall: { kind: "execute" } }],
  }, { accessMode: "agent", requestApproval });
  expect(basename(log.cwd)).toStartWith("uya-run-");
  expect(log.decisions).toEqual(selected("permit-once", "permit-once"));
  expect(approvals).toBe(1);
});

test.each(["read-only", "agent"] as const)("ACP configures MCP and allows injected Uya tools in %s mode", async (accessMode) => {
  const approvals: string[] = [];
  const { log } = await runFixture({
    updates: [{ sessionUpdate: "tool_call", toolCallId: "uya-tool", title: "uya_consult_specialist" }],
    tools: [
      { toolCall: { name: "uya_get_workbench" } },
      { toolCall: { toolName: "mcp__uya__consult_specialist" } },
      { toolCall: { toolCallId: "uya-tool" } },
      { toolCall: { name: "uya_get_workbench" }, options: permissionOptions.slice(1) },
      { toolCall: { name: "uya_get_workbench" }, options: permissionOptions.slice(2) },
      { toolCall: { name: "mcp__other-MCP__tool" } },
      { toolCall: { name: "terminal", title: "uya_get_workbench" } },
      { toolCall: { name: "uya_unknown" } },
    ],
  }, {
    accessMode, workspacePath: workspace,
    mcpServers: [uyaMcpServer, { name: "other-MCP", command: "/fixture/other", args: [] }],
    async requestApproval(prompt) { approvals.push(prompt.toolName); return "reject"; },
  });
  expect(log.requests.find(({ method }) => method === "session/new")?.params).toEqual({
    cwd: workspace,
    mcpServers: [
      { name: "uya", command: "/fixture/uya", args: ["--stdio"], env: [{ name: "UYA_FIXTURE", value: "enabled" }] },
      { name: "other-MCP", command: "/fixture/other", args: [], env: [] },
    ],
  });
  expect(log.decisions).toEqual(selected("permit-once", "permit-once", "permit-once", "deny", "deny", "deny", "deny", "deny"));
  expect(approvals).toEqual(accessMode === "agent"
    ? ["uya_get_workbench", "mcp__other-MCP__tool", "terminal", "uya_unknown"] : []);
});

test("ACP ignores MCP in isolated mode and enables MCP in workspace-less read-only/agent modes", async () => {
  const isolated = await runFixture({ tools: [{ toolCall: { name: "mcp__uya__get_workbench" } }] }, {
    accessMode: "isolated", workspacePath: workspace,
    mcpServers: [uyaMcpServer, { ...uyaMcpServer, name: "../unsafe" }],
  });
  expect(isolated.log.requests.find(({ method }) => method === "session/new")?.params.mcpServers).toEqual([]);
  expect(isolated.log.decisions).toEqual(selected("deny"));

  for (const accessMode of ["read-only", "agent"] as const) {
    const res = await runFixture({ tools: [{ toolCall: { name: "mcp__uya__get_workbench" } }] }, {
      accessMode,
      mcpServers: [uyaMcpServer],
    });
    expect(res.log.requests.find(({ method }) => method === "session/new")?.params.mcpServers).toEqual([
      { name: "uya", command: "/fixture/uya", args: ["--stdio"], env: [{ name: "UYA_FIXTURE", value: "enabled" }] },
    ]);
    expect(res.log.decisions).toEqual(selected("permit-once"));
  }
});

test("ACP rejects an invalid MCP server name before opening a workspace session", async () => {
  const pool = new CapturingPool();
  const { run } = startFixture({}, {
    accessMode: "agent", workspacePath: workspace, mcpServers: [{ ...uyaMcpServer, name: "../unsafe" }],
  }, pool);
  await expect(run).rejects.toThrow("Invalid MCP server name.");
  expect(pool.session).toBeUndefined();
});

test("ACP selects only advertised modes, verifies the reply and restores manual approval", async () => {
  const pool = new AcpSessionPool();
  const request = { accessMode: "agent" as const, workspacePath: workspace, conversationKey: "mode" };
  for (const approvalPolicy of ["accept-edits", "auto", "ask"] as const) {
    const initialMode = approvalPolicy === "ask" ? "auto" : "default";
    const { log } = await runFixture({ initialMode }, { ...request, approvalPolicy }, pool);
    const mode = log.requests.find((r) => r.method === "session/set_config_option");
    expect(mode?.params).toMatchObject({ configId: "mode", value: approvalPolicy === "ask" ? "default" : approvalPolicy });
    expect(log.requests.at(-1)?.method).toBe("session/prompt");
  }
  const { log } = await runFixture({ initialMode: "default" }, {
    ...request, accessMode: "read-only", planMode: true, approvalPolicy: "accept-edits",
  });
  expect(log.requests.find((r) => r.method === "session/set_config_option")?.params.value).toBe("plan");
  await expect(runFixture({}, { ...request, approvalPolicy: "accept-edits" })).rejects.toThrow("не предлагает");
  await expect(runFixture({ initialMode: "auto", ignoreModeChange: true }, request)).rejects.toThrow("не применил");
});

test("agent approval distinguishes a one-time decision, a session grant, and rejection", async () => {
  const pool = new AcpSessionPool();
  const fixture: Fixture = {
    tools: [
      { toolCall: { kind: "read", title: "view_file" } },
      { toolCall: { kind: "execute", name: "terminal", rawInput: { command: "echo fixture" } } },
      { toolCall: { kind: "edit", name: "apply_patch", title: "Edit document", description: "Update heading",
        locations: [{ path: "/fixture/readme.md" }] } },
      { toolCall: { kind: "edit", name: "replace_selection" } },
    ],
  };
  const prompts: AdapterApprovalPrompt[] = [];
  const request: FixtureRequest = {
    conversationKey: "approvals", accessMode: "agent", workspacePath: workspace,
    async requestApproval(prompt) {
      prompts.push(prompt);
      if (prompt.toolName === "terminal") return "allow_once";
      return prompt.toolName === "apply_patch" ? "allow_session" : "reject";
    },
  };
  const first = await runFixture(fixture, request, pool);
  expect(first.log.decisions).toEqual(selected("permit-once", "permit-once", "permit-session", "deny"));
  expect(prompts[0]).toMatchObject({ toolName: "terminal", toolKind: "shell", command: "echo fixture" });
  expect(prompts[1]).toMatchObject({
    toolName: "apply_patch", toolKind: "edit", title: "Edit document", detail: "Update heading", path: "/fixture/readme.md",
    options: [
      { id: "permit-once", kind: "allow_once", label: "Allow once" },
      { id: "permit-session", kind: "allow_session", label: "Allow for session" },
      { id: "deny", kind: "reject_once", label: "Reject" },
    ],
  });
  const second = await runFixture(fixture, request, pool);
  expect(second.log.pid).toBe(first.log.pid);
  expect(second.log.decisions).toEqual(selected("permit-once", "permit-once", "permit-once", "deny"));
  expect(prompts.map(({ toolName }) => toolName)).toEqual([
    "terminal", "apply_patch", "replace_selection", "terminal", "replace_selection",
  ]);
});

test("ACP remembers only an explicitly selected option, never a fallback grant or rejection", async () => {
  const choices = [
    { optionId: "deny-everywhere", kind: "reject_always", name: "Never" },
    { optionId: "allow-global", kind: "allow_always", name: "Always" },
    { optionId: "allow-here", kind: "allow_always", name: "Remember for this folder" },
  ];
  const toolCall = { kind: "read", title: "Read file", path: "file" };
  const answers: ApprovalDecision[] = [
    { kind: "allow_always", optionId: "allow-here" }, "reject", "reject",
    { kind: "reject_always", optionId: "deny-everywhere" },
    { kind: "allow_always", optionId: "deny-everywhere" },
  ];
  const { log } = await runFixture({
    tools: answers.map((_, i) => ({ toolCall, options: i === 2 ? [...choices, permissionOptions[2]] : choices })),
  }, {
    accessMode: "agent", workspacePath: workspace,
    requestApproval: async (prompt) => {
      expect(prompt.options.map((o) => o.kind).slice(0, 3)).toEqual(["reject_always", "allow_always", "allow_always"]);
      return answers.shift()!;
    },
  });
  expect(log.decisions).toEqual([
    ...selected("allow-here"), { outcome: "cancelled" }, ...selected("deny", "deny-everywhere"), { outcome: "cancelled" },
  ]);
  expect(answers).toHaveLength(0);
  const readonly = await runFixture({ tools: [
    { toolCall, options: choices },
    { toolCall, options: [permissionOptions[0], { ...choices[1], optionId: permissionOptions[0].optionId }] },
  ] }, { accessMode: "read-only", workspacePath: workspace });
  expect(readonly.log.decisions).toEqual([{ outcome: "cancelled" }, { outcome: "cancelled" }]);
});

test("an interactive approval only selects a matching available option", async () => {
  const { log } = await runFixture({
    tools: [{ toolCall: { kind: "execute" }, options: permissionOptions.slice(1) }],
  }, {
    accessMode: "agent", workspacePath: workspace,
    requestApproval: async () => "allow_once",
  });
  expect(log.decisions).toEqual(selected("deny"));
});

class CapturingPool extends AcpSessionPool {
  session?: AcpSession;
  stdout = "";

  override acquire(...args: Parameters<AcpSessionPool["acquire"]>): AcpSession {
    const session = super.acquire(...args);
    if (this.session !== session) {
      this.session = session;
      session.child.stdout.on("data", (chunk: Buffer) => { this.stdout += chunk.toString("utf8"); });
    }
    return session;
  }
}

test("aborting a pending approval sends cancelled and invalidates the session", async () => {
  const pool = new CapturingPool();
  const controller = new AbortController();
  const pending = Promise.withResolvers<ApprovalDecision>();
  const asked = Promise.withResolvers<void>();
  const request: FixtureRequest = { conversationKey: "abort", accessMode: "agent", workingDirectory: workspace };
  const { run } = startFixture({ tools: [{ toolCall: { kind: "execute" } }] }, {
    ...request, signal: controller.signal,
    requestApproval() {
      asked.resolve();
      return pending.promise;
    },
  }, pool);
  await Promise.race([asked.promise, run]);
  controller.abort();
  const failure = await run.catch((error: unknown) => error);
  expect(failure).toMatchObject({ name: "AbortError" });
  expect(pool.stdout).toContain('\\"outcome\\":\\"cancelled\\"');
  const cancelled = pool.session;
  expect(cancelled?.child.exitCode != null || cancelled?.child.signalCode != null).toBe(true);
  pending.resolve("allow_session");
  const next = await runFixture({}, request, pool);
  expect(next.usage.providerSessionId).not.toBe(cancelled?.sessionId);
  expect(cancelled?.sessionAllowTools.size).toBe(0);
});

test("warm turns send only the current prompt and apply model and effort changes once", async () => {
  const pool = new AcpSessionPool();
  const request: FixtureRequest = { conversationKey: "persistent", model: "fixture-next", effort: "high" };
  const first = await runFixture({}, {
    ...request, prompt: "First question",
    messages: [
      { role: "user", content: "Previous question" }, { role: "assistant", content: "Previous answer" },
      { role: "user", content: "First question" },
    ],
  }, pool);
  expect(first.log.requests.at(-1)?.params.prompt).toEqual([
    { type: "text", text: expect.stringContaining("Previous answer") },
  ]);

  const nextRequest: FixtureRequest = {
    ...request, model: "fixture-legacy", effort: "medium", prompt: "Follow-up",
    messages: [{ role: "assistant", content: "First answer" }, { role: "user", content: "Follow-up" }],
  };
  const second = await runFixture({}, nextRequest, pool);
  expect(second.usage).toMatchObject({ providerSessionId: first.usage.providerSessionId, model: "fixture-legacy" });
  expect(second.log.requests.map(({ method }) => method)).toEqual([
    "initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt",
    "session/set_model", "session/set_config_option", "session/prompt",
  ]);
  expect(second.log.requests.at(-2)?.params).toMatchObject({ configId: "effort", value: "medium" });
  expect(second.log.requests.at(-1)?.params).toMatchObject({
    sessionId: first.usage.providerSessionId, prompt: [{ type: "text", text: "Follow-up" }],
  });
  const third = await runFixture({}, nextRequest, pool);
  expect(third.log.requests.slice(-2).map(({ method }) => method)).toEqual(["session/prompt", "session/prompt"]);
  expect(new Set(third.log.requests.map(({ id }) => id)).size).toBe(third.log.requests.length);
});

test("warm ACP turns update the same bridge config after the source scratch directory is removed", async () => {
  const pool = new AcpSessionPool();
  const conversationKey = "mcp-bridge";
  const request = { conversationKey, accessMode: "read-only", workspacePath: workspace } as const;
  const runWithBridge = async (config: BridgeConfig) => {
    const scratch = await mkdtemp(join(tmpdir(), "uya-acp-test-"));
    const source = join(scratch, "uya-mcp-bridge.json");
    try {
      await writeFile(source, JSON.stringify(config), { mode: 0o600 });
      const result = await runFixture({ readBridgeConfig: "prompt" }, {
        ...request, mcpServers: [{ ...uyaMcpServer, args: ["--stdio", source] }],
      }, pool);
      return { ...result, source };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };

  const firstConfig = { url: "http://127.0.0.1:10001", token: "fixture-first" };
  const first = await runWithBridge(firstConfig);
  const bridgePath = first.log.bridge?.path;
  if (!bridgePath) throw new Error("Expected a session-owned bridge path.");
  expect(first.log.bridge?.config).toEqual(firstConfig);
  expect(bridgePath).not.toBe(first.source);
  expect(existsSync(first.source)).toBe(false);
  if (process.platform !== "win32") expect((await stat(bridgePath)).mode & 0o777).toBe(0o600);

  const secondConfig = { url: "http://127.0.0.1:10002", token: "fixture-second" };
  const second = await runWithBridge(secondConfig);
  expect(second.usage.providerSessionId).toBe(first.usage.providerSessionId);
  expect(second.log.requests.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/prompt", "session/prompt"]);
  expect(second.log.bridge).toEqual({ path: bridgePath, config: secondConfig });
  expect(existsSync(second.source)).toBe(false);

  const { run } = startFixture({}, { ...request, mcpServers: [{ ...uyaMcpServer, args: ["--stdio", second.source] }] }, pool);
  await expect(run).rejects.toThrow("Could not stage the ACP MCP bridge configuration.");
  expect(existsSync(dirname(bridgePath))).toBe(false);

  const restarted = await runWithBridge(secondConfig);
  expect(restarted.usage.providerSessionId).not.toBe(first.usage.providerSessionId);
  await pool.closeConversation(conversationKey);
  expect(existsSync(restarted.log.bridge?.path ?? "")).toBe(false);
});

test("ACP reuses warm session with --mcp-stdio when its Uya bridge config rotates", async () => {
  const pool = new AcpSessionPool();
  const scratch = await mkdtemp(join(tmpdir(), "uya-acp-test-"));
  const source = join(scratch, "uya-mcp-bridge.json");
  const request: FixtureRequest = {
    accessMode: "agent", conversationKey: "warm-stdio-bridge", workspacePath: workspace,
    mcpServers: [{ ...uyaMcpServer, args: ["--mcp-stdio", source] }],
  };
  try {
    const firstConfig = { url: "http://127.0.0.1:10001/mcp", token: "fixture-first" };
    await writeFile(source, JSON.stringify(firstConfig), { mode: 0o600 });
    const first = await runFixture({ readBridgeConfig: "prompt" }, request, pool);
    expect(first.log.bridge?.config).toEqual(firstConfig);

    const secondConfig = { url: "http://127.0.0.1:10002/mcp", token: "fixture-second" };
    const next = join(scratch, "next.json");
    await writeFile(next, JSON.stringify(secondConfig), { mode: 0o600 });
    await rename(next, source);
    const second = await runFixture({ readBridgeConfig: "prompt" }, request, pool);
    expect(second.usage.providerSessionId).toBe(first.usage.providerSessionId);
    expect(second.log.bridge?.config).toEqual(secondConfig);
  } finally {
    await pool.closeAll();
    await rm(scratch, { force: true, recursive: true });
  }
});

test("ACP replaces a warm session when the MCP server setup changes or is removed", async () => {
  const pool = new AcpSessionPool();
  const request = { conversationKey: "mcp-session-key", accessMode: "agent", workspacePath: workspace } as const;
  const fixture = { tools: [{ toolCall: { name: "uya_get_workbench" } }] };
  const initial = await runFixture(fixture, request, pool);
  const added = await runFixture(fixture, { ...request, mcpServers: [uyaMcpServer] }, pool);
  const changed = await runFixture(fixture, { ...request, mcpServers: [{ ...uyaMcpServer, args: ["--other"] }] }, pool);
  const removed = await runFixture(fixture, { ...request, mcpServers: [] }, pool);
  expect(new Set([initial, added, changed, removed].map(({ usage }) => usage.providerSessionId)).size).toBe(4);
  expect(added.log.decisions).toEqual(selected("permit-once"));
  expect(changed.log.requests.find(({ method }) => method === "session/new")?.params.mcpServers).toMatchObject([
    { name: "uya", args: ["--other"] },
  ]);
  expect(removed.log.requests.find(({ method }) => method === "session/new")?.params.mcpServers).toEqual([]);
  expect(removed.log.decisions).toEqual(selected("deny"));
});

test("an ACP steering prompt keeps the original turn alive for later permissions, text and usage", async () => {
  const states: boolean[] = [];
  const { run, messages } = startFixture({ steer: true, tools: [{ toolCall: { kind: "execute",
    rawInput: { command: "grep -n hello ." } } }] }, {
    workspacePath: workspace, accessMode: "agent", requestApproval: async ({ options }) =>
      options.some((o) => o.kind === "allow_search") ? "allow_search" : "reject",
  }, undefined, (send) => { states.push(!!send); send?.("correction"); });
  const usage = await run;
  expect(states).toEqual([true, false]);
  expect(usage.outputTokens).toBe(9);
  const log: FixtureLog = JSON.parse(messages.join(""));
  expect(log.decisions).toEqual(selected("permit-once"));
  const prompts = log.requests.filter((r) => r.method === "session/prompt");
  expect(prompts).toHaveLength(2);
  expect(prompts[1].params).toEqual({ sessionId: prompts[0].params.sessionId, prompt: [{ type: "text", text: "correction" }] });
});

test("search grants exclude wrappers, shell operators, external targets and persistent-only choices", async () => {
  const commands = ["rg -n MarkdownView .", "grep -rin 'test' .", "rg query . | tee out", "rg --pre other pattern",
    "grep -f /tmp/pattern .", "rg test ../other", "grep term . >log", "echo grep", "rg $(pwd)", "rg -n words ."];
  const offered: string[] = [];
  await runFixture({ tools: commands.map((command, i) => ({ toolCall: { kind: "execute", rawInput: { command } },
    ...(i === commands.length - 1 ? { options: permissionOptions.slice(1) } : {}) })) }, {
    workspacePath: workspace, accessMode: "agent", requestApproval: async (prompt) => {
      if (prompt.options.some((o) => o.kind === "allow_search")) offered.push(prompt.command!);
      return "reject";
    },
  });
  expect(offered).toEqual(commands.slice(0, 2));
});

test("a nonzero command exit overrides ACP completion and empty errors have a useful fallback", async () => {
  const { toolEvents } = await runFixture({ updates: [
    { sessionUpdate: "tool_call", toolCallId: "s", kind: "execute", rawInput: { command: "grep test src" } },
    { sessionUpdate: "tool_call_update", toolCallId: "s", status: "completed",
      rawOutput: { stdout: "partial", stderr: "sandbox errors", exit_code: 2 } },
    { sessionUpdate: "tool_call_update", toolCallId: "s", status: "completed" },
    { sessionUpdate: "tool_call_update", toolCallId: "b", status: "failed", rawOutput: { output: "" } },
    { sessionUpdate: "tool_call_update", toolCallId: "a", name: "grep", status: "completed",
      rawOutput: { output: "sandbox errors\nExit code: 2" } },
  ] });
  expect(toolEvents[2].meta).toMatchObject({ status: "error", output: "Код выхода 2\nsandbox errors\npartial" });
  expect(toolEvents[3].meta).toMatchObject({ status: "error", output: expect.stringContaining("не передал причину") });
  expect(toolEvents[4].meta?.status).toBe("error");
});

test("structured tool updates carry forward metadata and cap output at 4 KiB", async () => {
  const output = "x".repeat(4095) + "🦊".repeat(128);
  const { toolEvents } = await runFixture({ updates: [
    { sessionUpdate: "tool_call", toolCallId: "exec1", name: "shell", title: "Run formatter", kind: "execute",
      rawInput: { command: ["echo", "fixture"] }, locations: [{ path: "/fixture" }], summary: "Format files" },
    { sessionUpdate: "tool_call_update", toolCallId: "exec1", status: "completed", rawOutput: { stdout: output } },
    { sessionUpdate: "tool_call", toolCallId: "read1", title: "read_file", kind: "read" },
    { sessionUpdate: "tool_call_update", toolCallId: "read1", status: "failed",
      content: [{ type: "content", content: { type: "text", text: "File missing" } }] },
  ] });
  const meta = { id: "exec1", name: "shell", kind: "shell", path: "/fixture", command: "echo fixture", summary: "Format files" };
  expect(toolEvents).toMatchObject([
    { title: "Run formatter", meta: { ...meta, status: "running" } },
    { title: "Run formatter", meta: { ...meta, status: "done", output: "x".repeat(4095) } },
    { title: "read_file", meta: { id: "read1", name: "read_file", kind: "read", status: "running" } },
    { title: "read_file", meta: { id: "read1", kind: "read", status: "error", output: "File missing" } },
  ]);
});

test.each(["cached_input_tokens", "cacheReadInputTokens"])("reads %s usage", async (alias) => {
  const { usage } = await runFixture({ usage: { input_tokens: 12, [alias]: 3, output_tokens: 5 } });
  expect(usage).toMatchObject({ inputTokens: 12, cachedInputTokens: 3, outputTokens: 5 });
});

test("reads Antigravity cachedReadTokens and single-underscore mcp_uya_* tools", async () => {
  const { usage, log, toolEvents } = await runFixture({
    tools: [{
      toolCall: {
        toolCallId: "agy-mcp-1",
        name: "mcp_uya_uya_get_workbench",
        kind: "other",
        title: "Run mcp_uya_uya_get_workbench",
        rawInput: { toolSummary: "Get workbench context" },
      },
    }],
    updates: [{
      sessionUpdate: "tool_call_update",
      toolCallId: "agy-mcp-1",
      name: "mcp_uya_uya_get_workbench",
      kind: "other",
      status: "completed",
      title: "Run mcp_uya_uya_get_workbench",
      rawInput: { toolSummary: "Get workbench context" },
    }],
    usage: { inputTokens: 4000, cachedReadTokens: 16000, outputTokens: 200 },
  }, { accessMode: "read-only", workspacePath: workspace, mcpServers: [uyaMcpServer] });
  expect(log.decisions).toEqual(selected("permit-once"));
  expect(usage).toMatchObject({ inputTokens: 20000, cachedInputTokens: 16000, outputTokens: 200 });
  expect(toolEvents).toMatchObject([{
    title: "uya_get_workbench",
    meta: { id: "agy-mcp-1", kind: "other", summary: "Get workbench context", status: "done" },
  }]);
});

test("a process that exits mid-turn sheds its scratch dir and can be replaced", async () => {
  const pool = new CapturingPool();
  const request = { conversationKey: "interrupted" };
  const { run } = startFixture({ exitDuringPrompt: true }, request, pool);
  await expect(run).rejects.toMatchObject({ message: "The ACP fixture stopped early.", exitCode: 17 });
  const stopped = pool.session;
  expect(stopped?.tempDir).toBeDefined();
  expect(existsSync(stopped!.cwd)).toBe(false);
  const fresh = await runFixture({}, request, pool);
  expect(fresh.usage.providerSessionId).not.toBe(stopped?.sessionId);
  expect(fresh.log.requests.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/prompt"]);
});

test("the shared pool supports closing a conversation and shutting down", async () => {
  const request = { conversationKey: "shared" };
  const first = await runFixture({}, request);
  expect(existsSync(first.log.cwd)).toBe(true);
  await closeAcpConversation(request.conversationKey);
  expect(existsSync(first.log.cwd)).toBe(false);
  const second = await runFixture({}, request);
  expect(second.usage.providerSessionId).not.toBe(first.usage.providerSessionId);
  await shutdownAcpSessions();
  expect(existsSync(second.log.cwd)).toBe(false);
});

test("read-only mode allows search_web and web_search even without an explicit search kind", async () => {
  const { log } = await runFixture({
    tools: [
      { toolCall: { name: "search_web", title: "Search web" } },
      { toolCall: { name: "web_search", title: "Web search" } },
    ],
  }, { accessMode: "read-only", workspacePath: workspace });
  expect(log.decisions).toEqual(selected("permit-once", "permit-once"));
});

test("ACP isolates PWD to sessionCwd and strips OLDPWD", async () => {
  const { log } = await runFixture({}, { workingDirectory: workspace });
  expect(log.oldpwd).toBeUndefined();
  expect(basename(log.pwd ?? "")).toBe(basename(log.cwd));
  expect(log.pwd).not.toBe(workspace);
});

test("ACP resumes persisted sessions via session/load without re-emitting history or replaying old turns", async () => {
  const { usage, log } = await runFixture({
    loadSession: true,
    loadUpdates: [
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED HISTORY SHOULD NOT EMIT" } },
    ],
  }, {
    accessMode: "read-only",
    workspacePath: workspace,
    providerSessionId: "persisted-session-42",
    prompt: "Single new turn",
    messages: [
      { role: "user", content: "Old user turn" },
      { role: "assistant", content: "Old assistant reply" },
      { role: "user", content: "Single new turn" },
    ],
  });
  expect(usage.providerSessionId).toBe("persisted-session-42");
  expect(log.requests.map(({ method }) => method)).toEqual(["initialize", "session/load", "session/prompt"]);
  expect(log.requests[1].params).toMatchObject({ sessionId: "persisted-session-42", cwd: workspace, mcpServers: [] });
  expect(log.requests[2].params.prompt).toEqual([{ type: "text", text: "Single new turn" }]);
});

test("ACP uses session/resume when only resume capability is advertised and falls back to session/new on load failure", async () => {
  const resumed = await runFixture({
    resumeCapability: true,
  }, {
    accessMode: "agent",
    workspacePath: workspace,
    providerSessionId: "resumed-session-99",
    prompt: "Next turn",
    messages: [{ role: "assistant", content: "Earlier" }, { role: "user", content: "Next turn" }],
  });
  expect(resumed.usage.providerSessionId).toBe("resumed-session-99");
  expect(resumed.log.requests.map(({ method }) => method)).toEqual(["initialize", "session/resume", "session/prompt"]);
  expect(resumed.log.requests[2].params.prompt).toEqual([{ type: "text", text: "Next turn" }]);

  const fallback = await runFixture({
    loadSession: true,
    failLoad: "not-found",
  }, {
    accessMode: "read-only",
    workspacePath: workspace,
    providerSessionId: "missing-session",
    prompt: "Current turn",
    messages: [{ role: "assistant", content: "Earlier answer" }, { role: "user", content: "Current turn" }],
  });
  expect(fallback.log.requests.map(({ method }) => method)).toEqual(["initialize", "session/load", "session/new", "session/prompt"]);
  expect(fallback.log.requests[3].params.prompt).toEqual([
    { type: "text", text: expect.stringContaining("Earlier answer") },
  ]);
});

test("ACP selects plan mode in read-only and build mode in agent via session/set_mode or configOptions", async () => {
  const planViaSetMode = await runFixture({
    modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] },
  }, { accessMode: "read-only", workspacePath: workspace });
  expect(planViaSetMode.log.requests.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
  expect(planViaSetMode.log.requests[2].params).toMatchObject({ modeId: "plan" });

  const planViaConfig = await runFixture({
    modeOption: { currentValue: "build", options: ["build", "plan"] },
  }, { accessMode: "read-only", workspacePath: workspace });
  expect(planViaConfig.log.requests.map(({ method }) => method)).toEqual([
    "initialize", "session/new", "session/set_config_option", "session/prompt",
  ]);
  expect(planViaConfig.log.requests[2].params).toMatchObject({ configId: "mode", value: "plan" });

  const buildViaConfig = await runFixture({
    modeOption: { currentValue: "plan", options: ["build", "plan"] },
  }, { accessMode: "agent", workspacePath: workspace });
  expect(buildViaConfig.log.requests.map(({ method }) => method)).toEqual([
    "initialize", "session/new", "session/set_config_option", "session/prompt",
  ]);
  expect(buildViaConfig.log.requests[2].params).toMatchObject({ configId: "mode", value: "build" });
});

test("ACP passes safe external additionalDirectories when advertised and omits protected or isolated dirs", async () => {
  const safeDir = join(tmpdir(), "uya-acp-external-safe");
  const secretDir = join(tmpdir(), ".ssh");
  const fileAttachments = [
    { name: "spec.txt", path: join(safeDir, "spec.txt") },
    { name: "inside.txt", path: join(workspace, "inside.txt") },
    { name: "id_rsa", path: join(secretDir, "id_rsa") },
  ];
  const withCap = await runFixture({ additionalDirectories: true }, {
    accessMode: "read-only", workspacePath: workspace, fileAttachments,
  });
  expect(withCap.log.requests.find(({ method }) => method === "session/new")?.params.additionalDirectories)
    .toEqual([safeDir]);

  const isolated = await runFixture({ additionalDirectories: true }, {
    accessMode: "isolated", workspacePath: workspace, fileAttachments,
  });
  expect(isolated.log.requests.find(({ method }) => method === "session/new")?.params.additionalDirectories)
    .toBeUndefined();

  const withoutCap = await runFixture({ additionalDirectories: false }, {
    accessMode: "read-only", workspacePath: workspace, fileAttachments,
  });
  expect(withoutCap.log.requests.find(({ method }) => method === "session/new")?.params.additionalDirectories)
    .toBeUndefined();
});

test("ACP accounts for thoughtTokens and cachedWriteTokens without double-counting combined totals", async () => {
  const separate = await runFixture({
    usage: { inputTokens: 100, cachedReadTokens: 40, cachedWriteTokens: 25, outputTokens: 20, thoughtTokens: 15 },
  });
  expect(separate.usage).toMatchObject({ inputTokens: 165, cachedInputTokens: 40, outputTokens: 35 });

  // Antigravity reports outputTokens already including thoughtTokens when inputTokens + outputTokens === totalTokens.
  const combined = await runFixture({
    usage: { inputTokens: 14982, outputTokens: 20, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 18, totalTokens: 15002 },
  });
  expect(combined.usage).toMatchObject({ inputTokens: 14982, cachedInputTokens: 0, outputTokens: 20 });

  const separateWithTotal = await runFixture({
    usage: { inputTokens: 100, cacheCreationTokens: 50, outputTokens: 20, reasoningTokens: 30, totalTokens: 200 },
  });
  expect(separateWithTotal.usage).toMatchObject({ inputTokens: 150, outputTokens: 50 });
});
