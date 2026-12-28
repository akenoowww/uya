import type { ApprovalDecision, ApprovalOption, EffortLevel, ToolKind, ToolMeta, ToolStatus } from "@ide/protocol";
import { spawn } from "node:child_process";
import { commandUpdate, planUpdate, usageUpdate } from "./agent-updates";
import { chmodSync, copyFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { version as clientVersion } from "../package.json";
import { cliEnv, spawnTarget } from "./agents";
import { extractOptionValues } from "./antigravity";
import { mcpServersForMode, safeExternalAttachmentDirs } from "./claude";
import { classifyCliDiagnostic, drainCliDiagnostics } from "./cli-diagnostics";
import { commandExitCode, NO_TOOL_DIAGNOSTIC } from "./tool-result";
import { eligibleSearch } from "./search-permission";
import { isSafeCliModelName } from "./cli-models";
import { promptForCli } from "./conversation";
import { nativePrompt } from "./interactive-tools";
import { asObject, tokenCount, type JsonObject } from "./json-utils";
import {
  AdapterError, normalizeEffortLevel, normalizeExecutionMode,
  type AdapterApprovalPrompt, type AdapterRequest, type McpStdioServerSpec, type Usage,
} from "./provider-adapter";
import { AcpSessionPool, type AcpOptionMeta, type AcpSession } from "./session-pool";
import { isSynapseToolName } from "./synapse-broker";

type RpcId = string | number | null;

export interface AcpRunOptions {
  args: string[];
  command?: string;
  env?: NodeJS.ProcessEnv;
  prepareSession?: (scratchDir: string) => { args: string[]; env?: NodeJS.ProcessEnv };
  encode?: (text: string) => string;
  fallbackError: string;
  pool?: AcpSessionPool;
}

const MAX_ACP_LINE_BYTES = 2_000_000;
const MAX_TOOL_OUTPUT_BYTES = 4 * 1024;
const cancelledPermission = { outcome: { outcome: "cancelled" } };

function isBridgeConfigPath(arg: string): boolean {
  return basename(arg) === "uya-mcp-bridge.json";
}

function mcpSessionKey(servers: readonly McpStdioServerSpec[]): string | undefined {
  if (!servers.length) return;
  return JSON.stringify(servers.map(({ name, command, args, env = {} }) => ({
    name, command,
    args: args.map((arg) => (isBridgeConfigPath(arg) ? null : arg)),
    env: Object.keys(env).sort().map((key) => [key, env[key]]),
  })));
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseOptionValues(value: unknown): string[] {
  return extractOptionValues(value).filter((val): val is string => typeof val === "string" && val.length > 0);
}

function parseConfigOptions(value: readonly unknown[]): AcpOptionMeta[] {
  const result: AcpOptionMeta[] = [];
  for (const raw of value) {
    const entry = asObject(raw);
    if (!entry) continue;
    const id = typeof entry.id === "string"
      ? entry.id
      : typeof entry.configId === "string" ? entry.configId : undefined;
    if (!id) continue;
    result.push({
      id,
      category: typeof entry.category === "string" ? entry.category : undefined,
      currentValue: typeof entry.currentValue === "string" ? entry.currentValue : undefined,
      values: parseOptionValues(entry.options),
    });
  }
  return result;
}

function findModelOption(options: readonly AcpOptionMeta[]): AcpOptionMeta | undefined {
  return options.find((opt) => opt.category === "model" || opt.id === "model");
}

function findModeOption(options: readonly AcpOptionMeta[]): AcpOptionMeta | undefined {
  return options.find((opt) =>
    opt.category === "mode" || opt.id === "mode" || opt.id === "permission_mode" || opt.id === "approval_mode",
  );
}

function findEffortOption(options: readonly AcpOptionMeta[]): AcpOptionMeta | undefined {
  return options.find((opt) =>
    opt.category === "thought_level"
    || opt.category === "effort"
    || opt.category === "reasoning_effort"
    || opt.id === "thought_level"
    || opt.id === "effort"
    || opt.id === "reasoning_effort",
  );
}

function resolveAcpEffortValue(requested: EffortLevel, allowed: readonly string[]): string | undefined {
  if (!allowed.length) return requested;
  if (allowed.includes(requested)) return requested;
  if (requested === "max") {
    if (allowed.includes("xhigh")) return "xhigh";
    if (allowed.includes("high")) return "high";
  }
  if (requested === "xhigh" && allowed.includes("high")) return "high";
  if (requested === "minimal" && allowed.includes("low")) return "low";
  return undefined;
}

function selectPermissionRejection(params: JsonObject | undefined): JsonObject {
  // A cancellation or a one-time rejection must never change CLI preferences.
  const once = approvalOptions(params).find((o) => o.kind === "reject_once");
  return once ? permissionOutcome(once.id) : cancelledPermission;
}

function extractErrorText(error: unknown): string | undefined {
  const obj = asObject(error);
  if (!obj) return typeof error === "string" ? error : undefined;
  const parts: string[] = [];
  if (typeof obj.message === "string" && obj.message.trim()) parts.push(obj.message.trim());
  const data = obj.data;
  if (typeof data === "string" && data.trim()) {
    parts.push(data.trim());
  } else {
    const dataObj = asObject(data);
    if (typeof dataObj?.message === "string" && dataObj.message.trim()) {
      parts.push(dataObj.message.trim());
    }
    if (typeof dataObj?.details === "string" && dataObj.details.trim()) {
      parts.push(dataObj.details.trim());
    }
  }
  return parts.length ? parts.join(" ") : undefined;
}

function firstText(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && !!value.trim());
}

function normalizeToolName(name: string): string {
  return name.trim().replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().replace(/[\s-]+/g, "_");
}

const readTools = new Set(["read", "read_file", "list_dir", "list_directory", "list_files", "view_file"]);
const searchTools = new Set(["search", "glob", "grep", "find_by_name", "search_files", "search_web", "web_search"]);

function namedToolKind(value: string | undefined): ToolKind | undefined {
  if (!value) return;
  const name = normalizeToolName(value);
  if (/^(?:shell|bash|sh|terminal|exec|execute|run|powershell|cmd)(?:\b|_)/.test(name)) return "shell";
  if (/^(?:edit|apply_patch|patch|replace|str_replace|update_file)(?:\b|_)/.test(name)) return "edit";
  if (/^(?:write|delete|remove|move|rename|save|create_file|mkdir|rmdir|rm|mv|cp|touch|truncate)(?:\b|_)/.test(name)) {
    return "write";
  }
  if (/^(?:fetch|web_fetch|download)(?:\b|_)/.test(name)) return "fetch";
  if (readTools.has(name)) return "read";
  if (searchTools.has(name)) return "search";
}

function isReadTool(kind: ToolKind): boolean {
  return kind === "read" || kind === "search";
}

function unsafeToolHint(value: string | undefined): ToolKind | undefined {
  const kind = namedToolKind(value);
  if (kind && !isReadTool(kind)) return kind;
}

function kindForTool(
  kinds: (ToolKind | undefined)[], command: string | undefined, input: JsonObject | undefined, reportedKind?: string,
): ToolKind {
  if (command || kinds.includes("shell")) return "shell";
  const mutation = kinds.find((kind) => kind === "edit" || kind === "write");
  if (mutation) return mutation;
  if (input?.patch != null || input?.newText != null || input?.new_text != null || input?.new_string != null) return "edit";
  if (input?.content != null && firstText(input.path, input.filePath, input.file_path)) return "write";
  if (kinds.includes("fetch")) return "fetch";
  if (reportedKind === "switch_mode" || reportedKind === "think") return "other";
  return kinds.find((kind) => kind !== undefined && isReadTool(kind)) ?? "other";
}

function commandText(value: unknown): string | undefined {
  if (typeof value === "string") return firstText(value);
  const args = asArray(value);
  if (args.length) return args.every((arg) => typeof arg === "string") ? args.join(" ") : JSON.stringify(args);
  if (asObject(value)) return JSON.stringify(value);
}

function pathIn(value: unknown): string | undefined {
  for (const entry of asArray(value)) {
    const path = firstText(asObject(entry)?.path);
    if (path) return path;
  }
}

function toolResult(call: JsonObject, kind: ToolKind, previous?: AcpToolCall) {
  const value = call.rawOutput ?? call.output;
  let raw = asObject(value);
  if (typeof value === "string" && value.trimStart().startsWith("{") && (kind === "shell" || kind === "search")) {
    try {
      const parsed = asObject(JSON.parse(value));
      if (parsed && ("output" in parsed || "exitCode" in parsed || "exit_code" in parsed)) raw = parsed;
    } catch { /* Plain command output can start with a brace. */ }
  }
  const result = asObject(raw?.result);
  const blocks = asArray(call.content).map((item) => {
    const entry = asObject(item);
    return entry?.type === "content" ? asObject(entry.content) : entry;
  });
  const content = blocks.map((block) => block?.type === "text" ? firstText(block.text) : undefined)
    .filter(Boolean).join("\n");
  const stdout = firstText(raw ? undefined : value, raw?.output, raw?.stdout, raw?.text, result?.stdout, result?.output);
  const stderr = firstText(raw?.stderr, result?.stderr, call.stderr, raw?.err, raw?.errorMessage, call.errorMessage);
  const error = extractErrorText(call.error) ?? extractErrorText(raw?.error) ?? extractErrorText(result?.error);
  // ACP can report successful transport even when the command itself failed.
  const explicit = [raw, result, call].flatMap((obj) => [obj?.exitCode, obj?.exit_code, obj?.ExitCode,
    obj?.returnCode, obj?.returncode, asObject(obj?.exitStatus)?.exitCode]);
  const diagnostic = [stdout, stderr, content, error].filter(Boolean).join("\n");
  const footer = commandExitCode(diagnostic, kind);
  const codes = [...explicit, footer].filter((v) => (typeof v === "number" && Number.isInteger(v))
    || (typeof v === "string" && /^-?\d+$/.test(v)));
  const code = codes.find((v) => Number(v) !== 0);
  const failed = code !== undefined || !!error || raw?.success === false
    || raw?.isError === true || call.isError === true || blocks.some((block) => block?.isError === true);
  const status = failed || previous?.status === "error" ? "error" : toolStatus(call.status) ?? previous?.status ?? "running";
  const reason = status === "error" ? firstText(error, raw?.message, call.message, call.failureReason, call.detail) : undefined;
  const parts = [code !== undefined && (String(code) !== footer || diagnostic.length >= MAX_TOOL_OUTPUT_BYTES)
    ? "Код выхода " + code : undefined,
    reason, stderr, content, stdout].filter((part): part is string => !!part?.trim());
  const text = [...new Set(parts)].join("\n") || previous?.output ||
    (status === "error" ? NO_TOOL_DIAGNOSTIC : undefined);
  if (!text) return { status, output: undefined };
  const bytes = Buffer.from(text.slice(0, MAX_TOOL_OUTPUT_BYTES));
  return { status, output: new StringDecoder("utf8").write(bytes.subarray(0, MAX_TOOL_OUTPUT_BYTES)) };
}

function toolStatus(status: unknown): ToolStatus | undefined {
  if (status === "completed" || status === "done") return "done";
  if (status === "failed" || status === "error" || status === "cancelled" || status === "rejected") return "error";
  if (status === "pending" || status === "in_progress" || status === "running") return "running";
}

interface AcpToolCall extends Omit<ToolMeta, "name"> {
  name?: string;
  title?: string;
  detail?: string;
  reportedKind?: string;
}

function extractUyaMcpToolName(name?: string, title?: string): string | undefined {
  const identifier = name?.trim() ?? title?.trim();
  if (!identifier) return undefined;
  const prefixed = /^(?:(?:run|call)\s+)?mcp(?:__|_|:|\/)uya(?:__|_|:|\/)([a-z0-9_]+)$/i.exec(identifier);
  const suffix = prefixed?.[1]?.toLowerCase();
  const candidate = suffix && !suffix.startsWith("uya_") ? `uya_${suffix}`
    : suffix ?? identifier.replace("/", "_").toLowerCase();
  return isSynapseToolName(candidate) ? candidate : undefined;
}

function describeTool(call: JsonObject, id: string | undefined, previous?: AcpToolCall): AcpToolCall {
  const raw = asObject(call.rawInput);
  const input = asObject(raw?.arguments) ?? asObject(raw?.input) ?? raw;
  const name = firstText(call.name, call.toolName, raw?.toolName, raw?.tool_name, raw?.tool, previous?.name);
  const rawTitle = firstText(call.title, previous?.title)?.trim();
  const uyaTool = extractUyaMcpToolName(name, rawTitle);
  const title = uyaTool && rawTitle && /^(?:run|call)\s+mcp_/i.test(rawTitle) ? uyaTool : rawTitle;
  const reportedKind = firstText(call.kind, previous?.reportedKind);
  const rawText = firstText(call.rawInput);
  const command = uyaTool ? undefined : [
    call.command, call.commandLine, input?.command, input?.cmd, input?.command_line, input?.commandLine,
    input?.CommandLine, input?.commands, input?.argv, input?.script, raw?.command, raw?.cmd,
  ].map(commandText).find(Boolean) ?? previous?.command;
  const kinds = uyaTool ? ["other" as const] : [
    ...[reportedKind, name, title].map(namedToolKind),
    ...[firstText(raw?.name), firstText(input?.operation), firstText(input?.action), rawText].map(unsafeToolHint),
    previous?.kind,
  ];
  const kind = uyaTool ? "other" : kindForTool(kinds, command, input, reportedKind);
  return {
    id, name, title, kind, reportedKind,
    command: command ?? (kind === "shell" ? rawText : undefined),
    path: firstText(call.path, input?.path, input?.filePath, input?.file_path, input?.file, input?.TargetFile, input?.target_file,
      pathIn(call.locations), pathIn(call.content), previous?.path),
    detail: firstText(call.detail, call.description, previous?.detail),
    summary: firstText(call.summary, raw?.toolSummary, input?.toolSummary, asObject(call.rawOutput)?.summary, previous?.summary),
    ...toolResult(call, kind, previous),
  };
}

function approvalOptions(params: JsonObject | undefined): ApprovalOption[] {
  const parsed: ApprovalOption[] = [];
  const ids = new Set<string>();
  for (const item of asArray(params?.options)) {
    const option = asObject(item);
    const id = firstText(option?.optionId);
    if (!id || id.length > 512 || id.includes("\0")) continue;
    // The ACP response identifies the selection by ID alone.
    if (ids.has(id)) return [];
    ids.add(id);
    const kind = option?.kind;
    if (kind === "allow_once" || kind === "allow_session" || kind === "allow_always"
      || kind === "reject_once" || kind === "reject_always") {
      parsed.push({ id, kind, label: firstText(option?.name, option?.label) ?? id });
    }
  }
  return parsed;
}

function permissionOutcome(optionId: string): JsonObject {
  return { outcome: { outcome: "selected", optionId } };
}

function isPlaceholderAcpModel(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === "default" || lower === "auto";
}

function safeAcpSessionId(value: string | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 256
    && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)
    ? value
    : undefined;
}

function sessionCapabilitiesOf(agentCapabilities: Readonly<Record<string, unknown>> | undefined): JsonObject | undefined {
  return asObject(agentCapabilities?.sessionCapabilities) ?? asObject(agentCapabilities?.session_capabilities);
}

function supportsAdditionalDirectories(agentCapabilities: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!agentCapabilities) return false;
  const sessionCaps = sessionCapabilitiesOf(agentCapabilities);
  return asObject(sessionCaps?.additionalDirectories) !== undefined
    || sessionCaps?.additionalDirectories === true
    || asObject(sessionCaps?.additional_directories) !== undefined
    || sessionCaps?.additional_directories === true
    || agentCapabilities.additionalDirectories === true;
}

function updateConfigOptions(session: AcpSession, value: unknown): void {
  if (!Array.isArray(value)) return;
  const options = parseConfigOptions(value);
  session.configOptions = options;
  const model = findModelOption(options)?.currentValue;
  if (model && isSafeCliModelName(model) && !isPlaceholderAcpModel(model)) session.model = model;
  session.effort = findEffortOption(options)?.currentValue ?? session.effort;
  const mode = findModeOption(options)?.currentValue;
  if (mode) {
    session.mode = mode;
    session.currentMode = mode;
  }
}

class AcpRpcError extends Error {
  constructor(readonly detail: unknown) {
    super("ACP request failed.");
  }
}

class AcpConnectionClosed extends Error {}

interface AcpReply {
  result?: JsonObject;
  line: string;
}

interface PendingRpc {
  id: number;
  method: string;
  resolve(reply: AcpReply): void;
  reject(reason: unknown): void;
}

class AcpConnection {
  readonly diagnostic: ReturnType<typeof drainCliDiagnostics>;
  turn?: AcpTurn;
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private failure?: { reason: unknown };
  private mcpScratchDir?: string;

  constructor(
    private readonly session: AcpSession,
    args: readonly string[],
    readonly mcpKey: string | undefined,
    private readonly onFailure: () => void,
  ) {
    const { child, closed } = session;
    this.diagnostic = drainCliDiagnostics(child.stderr, args);
    child.stdout.on("data", (chunk: Buffer | string) => {
      this.receive(typeof chunk === "string" ? chunk : this.decoder.write(chunk));
    });
    child.stdout.once("end", () => {
      this.receive(this.decoder.end() + "\n");
      this.fail(new AcpConnectionClosed());
    });
    void closed.then(() => this.fail(new AcpConnectionClosed()));
  }

  stageMcpServers(servers: readonly McpStdioServerSpec[]): readonly McpStdioServerSpec[] {
    if (this.session.key === undefined) return servers;
    return servers.map((server, serverIndex) => ({
      ...server,
      args: server.args.map((arg, argIndex) => {
        if (!isBridgeConfigPath(arg)) return arg;
        try {
          const dir = this.mcpScratchDir ??= this.createMcpScratchDir();
          const configPath = join(dir, `uya-mcp-bridge-${server.name}-${serverIndex}-${argIndex}.json`);
          const nextPath = `${configPath}.next`;
          copyFileSync(resolve(this.session.cwd, arg), nextPath);
          chmodSync(nextPath, 0o600);
          renameSync(nextPath, configPath);
          return configPath;
        } catch {
          throw new AdapterError("Could not stage the ACP MCP bridge configuration.");
        }
      }),
    }));
  }

  private createMcpScratchDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "uya-acp-mcp-"));
    void this.session.closed.then(() => rmSync(dir, { force: true, recursive: true, maxRetries: 2 })).catch(() => undefined);
    return dir;
  }

  steer(sessionId: string, text: string) {
    if (!this.turn || this.failure || sessionId !== this.session.sessionId || !this.session.supportsSteering ||
      !this.pending.size || ![...this.pending.values()].every((rpc) => rpc.method === "session/prompt")) {
      throw new AdapterError("Текущий ход уже завершён или не принимает уточнения.");
    }
    return this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, true);
  }

  request(method: string, params: JsonObject, steering = false): Promise<AcpReply> {
    if (this.failure) return Promise.reject(this.failure.reason);
    if (this.pending.size && !steering) return Promise.reject(new AdapterError("An ACP request is already pending."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { id, method, resolve, reject });
      this.send({ id, method, params });
    });
  }

  respond(id: RpcId, result: JsonObject): void {
    this.send({ id, result });
  }

  cancelPrompt(): void {
    const sessionId = this.session.sessionId;
    if (sessionId) this.send({ method: "session/cancel", params: { sessionId } });
  }

  private send(message: JsonObject): void {
    if (this.failure) return;
    const stdin = this.session.child.stdin;
    try {
      if (!stdin.writable) throw new AcpConnectionClosed();
      stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    } catch {
      this.fail(new AcpConnectionClosed());
    }
  }

  private fail(reason: unknown): void {
    if (this.failure) return;
    this.failure = { reason };
    this.buffer = "";
    for (const rpc of this.pending.values()) rpc.reject(reason);
    this.pending.clear();
    this.onFailure();
  }

  private receive(text: string): void {
    if (this.failure) return;
    try {
      this.buffer += text;
      let offset = 0;
      for (let end = this.buffer.indexOf("\n"); end !== -1; end = this.buffer.indexOf("\n", offset)) {
        const line = this.buffer.slice(offset, end);
        this.checkLineSize(line);
        this.handleLine(line.trim());
        if (this.failure) return;
        offset = end + 1;
      }
      this.buffer = this.buffer.slice(offset);
      if (this.buffer.length > MAX_ACP_LINE_BYTES) this.checkLineSize(this.buffer);
    } catch (error) {
      this.fail(error);
    }
  }

  private checkLineSize(line: string): void {
    if (Buffer.byteLength(line) > MAX_ACP_LINE_BYTES) {
      throw new AdapterError("A CLI event exceeded the output limit.");
    }
  }

  private handleLine(line: string): void {
    if (!line.startsWith("{")) return;
    let message: JsonObject | undefined;
    try {
      message = asObject(JSON.parse(line));
    } catch {
      return;
    }
    if (!message) return;
    if (typeof message.method === "string") {
      this.handleAgentMessage(line, message.method, message.id, asObject(message.params));
      return;
    }
    const pending = typeof message.id === "number" ? this.pending.get(message.id) : undefined;
    if (!pending) return;
    this.pending.delete(pending.id);
    if (pending.method === "session/prompt" && !this.pending.size) this.turn = undefined;
    // session/update can share a single transport chunk with the session/new reply.
    if (pending.method === "session/new" && !message.error) this.session.sessionId = firstText(asObject(message.result)?.sessionId);
    if (message.error) pending.reject(new AcpRpcError(message.error));
    else pending.resolve({ result: asObject(message.result), line });
  }

  private handleAgentMessage(line: string, method: string, id: unknown, params: JsonObject | undefined): void {
    const matchesSession = params?.sessionId === undefined || params.sessionId === this.session.sessionId;
    if (id === undefined) {
      if (!matchesSession || method !== "session/update") return;
      const update = asObject(params?.update);
      if (!update) return;
      if (update.sessionUpdate === "config_option_update") updateConfigOptions(this.session, update.configOptions);
      else if (update.sessionUpdate === "current_mode_update") {
        const mode = firstText(update.currentModeId);
        if (mode) {
          this.session.mode = mode;
          this.session.currentMode = mode;
        }
      } else this.turn?.update(line, update);
      return;
    }
    if (typeof id !== "string" && typeof id !== "number" && id !== null) return;
    if (method === "session/request_permission") {
      if (matchesSession && this.session.sessionId && this.turn) this.turn.requestPermission(id, params);
      else this.respond(id, selectPermissionRejection(params));
      return;
    }
    this.send({ id, error: { code: -32601, message: "Method not supported in structured mode." } });
  }
}

interface PendingApproval {
  complete?: (decision: ApprovalDecision) => void;
}

function askForApproval(
  requestApproval: NonNullable<AdapterRequest["requestApproval"]>,
  prompt: AdapterApprovalPrompt,
  approval: PendingApproval,
): void {
  const complete = (decision: ApprovalDecision) => approval.complete?.(decision);
  try {
    void Promise.resolve(requestApproval(prompt)).then(complete, () => complete("reject"));
  } catch {
    complete("reject");
  }
}

class AcpTurn {
  private readonly tools = new Map<string, AcpToolCall>();
  private readonly pendingDiffs = new Map<string, JsonObject[]>();
  private readonly pendingApprovals = new Map<RpcId, PendingApproval>();

  constructor(
    private readonly session: AcpSession,
    private readonly connection: AcpConnection,
    private readonly request: AdapterRequest,
    private readonly hasUyaMcp: boolean,
  ) {}

  update(line: string, update: JsonObject): void {
    if (this.request.signal.aborted) return;
    const kind = update.sessionUpdate;
    if (kind === "plan" || kind === "available_commands_update" || kind === "usage_update") {
      const event = kind === "plan" ? planUpdate(update.entries)
        : kind === "usage_update" ? usageUpdate(update) : commandUpdate(update.availableCommands);
      if (event) this.request.output.update?.(event);
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const { title, detail, name, reportedKind, ...meta } = this.rememberTool(update);
      const diffs = asArray(update.content).map(asObject).filter((v): v is JsonObject => v?.type === "diff");
      if (meta.id && diffs.length && meta.status === "running") this.pendingDiffs.set(meta.id, diffs);
      if (meta.status === "done" && (meta.kind === "edit" || meta.kind === "write")) {
        for (const diff of diffs.length ? diffs : (meta.id && this.pendingDiffs.get(meta.id)) || []) {
          if (typeof diff.path === "string" && (diff.oldText === null || typeof diff.oldText === "string")
            && (diff.newText === null || typeof diff.newText === "string")) {
            this.request.output.edited?.({ path: diff.path, before: diff.oldText, after: diff.newText });
          }
        }
      }
      if (meta.id && meta.status !== "running") this.pendingDiffs.delete(meta.id);
      const text = title ?? name ?? reportedKind?.replaceAll("_", " ") ?? "tool call";
      this.request.output.emit("tool", text, { ...meta, name: name ?? title ?? meta.kind, summary: meta.summary ?? detail ?? text });
    } else if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const content = asObject(update.content);
      if (content?.type === "text" && typeof content.text === "string" && content.text) {
        this.request.output.raw(line);
        this.request.output.emit(kind === "agent_message_chunk" ? "text" : "thinking", content.text);
      }
    }
  }

  requestPermission(id: RpcId, params: JsonObject | undefined): void {
    if (this.request.signal.aborted || !this.session.busy) {
      this.connection.respond(id, cancelledPermission);
      return;
    }
    if (this.session.accessMode === "isolated") {
      this.reply(id, params);
      return;
    }
    const call = asObject(params?.toolCall) ?? {};
    const tool = this.rememberTool(call);
    const options = approvalOptions(params);
    if (!options.some((o) => o.kind !== "reject_once")) {
      this.reply(id, params);
      return;
    }
    const once = options.find((option) => option.kind === "allow_once")?.id;
    const toolName = tool.name?.trim() ?? tool.title ?? tool.kind;
    // ACP's *_always can outlive this conversation. Even a read or a bridged
    // tool must not silently remember a grant when the CLI omits allow_once.
    if (once && (isReadTool(tool.kind) || (this.hasUyaMcp && extractUyaMcpToolName(tool.name, tool.title)))) {
      this.reply(id, params, once);
      return;
    }
    if (once && this.session.accessMode === "agent" && this.request.workspacePath === this.session.cwd &&
      tool.kind === "shell" && eligibleSearch(call, tool.command, this.session.cwd)) {
      // A local decision is always translated to the provider's one-off option.
      options.push({ kind: "allow_search", id: once, label: "Разрешить поиск до конца хода" });
    }
    const grantKey = JSON.stringify([tool.kind, normalizeToolName(toolName), tool.command, tool.path]);
    if (this.session.accessMode === "read-only") this.reply(id, params);
    else if (once && this.session.sessionAllowTools.has(grantKey)) this.reply(id, params, once);
    else if (this.request.requestApproval) this.requestInteractivePermission(id, params, tool, options, grantKey);
    else this.reply(id, params);
  }

  cancelApprovals(): void {
    for (const [id, approval] of this.pendingApprovals) {
      approval.complete = undefined;
      this.connection.respond(id, cancelledPermission);
    }
    this.pendingApprovals.clear();
  }

  private rememberTool(update: JsonObject): AcpToolCall {
    const id = firstText(update.toolCallId, update.id);
    const tool = describeTool(update, id, id ? this.tools.get(id) : undefined);
    if (id) this.tools.set(id, tool);
    return tool;
  }

  private reply(id: RpcId, params: JsonObject | undefined, optionId?: string): void {
    this.connection.respond(id, optionId ? permissionOutcome(optionId) : selectPermissionRejection(params));
  }

  private requestInteractivePermission(
    id: RpcId,
    params: JsonObject | undefined,
    tool: AcpToolCall,
    options: ApprovalOption[],
    grantKey: string,
  ): void {
    const requestApproval = this.request.requestApproval;
    if (!requestApproval || this.pendingApprovals.has(id)) return;
    const approval: PendingApproval = {};
    approval.complete = (decision) => {
      approval.complete = undefined;
      this.pendingApprovals.delete(id);
      if (!this.session.busy) return;
      const selected = typeof decision === "object"
        ? options.find((o) => o.kind === decision.kind && o.id === decision.optionId)?.id
        : options.find((o) => o.kind === decision)?.id;
      if (selected && decision === "allow_session" && (tool.name || tool.title || tool.kind !== "other")) {
        this.session.sessionAllowTools.add(grantKey);
      }
      this.reply(id, params, selected);
    };
    this.pendingApprovals.set(id, approval);
    const toolName = tool.name ?? tool.title ?? tool.kind;
    askForApproval(requestApproval, {
      toolName, toolKind: tool.kind, title: tool.title ?? toolName, path: tool.path, command: tool.command,
      detail: tool.detail ?? tool.summary ?? firstText(params?.detail),
      options,
    }, approval);
  }
}

function applySessionMetadata(
  session: AcpSession,
  sessionId: string,
  result: JsonObject | undefined,
  additionalDirs: readonly string[],
): void {
  session.sessionId = sessionId;
  for (const dir of additionalDirs) session.additionalDirectories.add(dir);
  const models = asObject(result?.models);
  if (models) {
    session.availableModelIds = new Set(asArray(models.availableModels).flatMap((entry) => {
      const model = asObject(entry);
      const id = firstText(entry, model?.modelId, model?.id);
      return id ? [id] : [];
    }));
    const currentModel = firstText(models.currentModelId);
    if (currentModel && isSafeCliModelName(currentModel) && !isPlaceholderAcpModel(currentModel)) {
      session.model = currentModel;
    }
  }
  const modes = asObject(result?.modes);
  if (modes) {
    const modeIds = asArray(modes.availableModes).flatMap((entry) => {
      const mode = asObject(entry);
      const id = firstText(entry, mode?.id, mode?.modeId);
      return id ? [id] : [];
    });
    session.availableModeIds = new Set(modeIds);
    session.availableModes = modeIds;
    const currentMode = firstText(modes.currentModeId);
    if (currentMode) {
      session.mode = currentMode;
      session.currentMode = currentMode;
    }
  }
  updateConfigOptions(session, result?.configOptions);
}

async function initializeSession(
  session: AcpSession,
  connection: AcpConnection,
  servers: readonly McpStdioServerSpec[],
  request: AdapterRequest,
): Promise<{ sessionId: string; resumed: boolean }> {
  const { result: initialization } = await connection.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "uya", version: clientVersion },
  });
  const agentCapabilities = asObject(initialization?.agentCapabilities);
  session.agentCapabilities = agentCapabilities;
  session.promptCapabilities = asObject(agentCapabilities?.promptCapabilities);
  const info = asObject(initialization?.agentInfo);
  const version = /^(?:agy_acp_server_)?(\d+)\.(\d+)\./.exec(firstText(info?.version) ?? "");
  const agy = !!asObject(agentCapabilities?._meta)?.antigravity
    || /antigravity|agy_acp_server/i.test(firstText(info?.name) ?? "");
  session.supportsSteering = agy && !!version && (+version[1] > 1 || (+version[1] === 1 && +version[2] >= 5));

  const additionalDirs = session.accessMode !== "isolated" && supportsAdditionalDirectories(agentCapabilities)
    ? safeExternalAttachmentDirs(session.cwd, request.fileAttachments)
    : [];
  const baseParams: JsonObject = {
    cwd: session.cwd,
    mcpServers: servers.map(({ name, command, args, env }) => ({
      name, command, args, env: Object.entries(env ?? {}).map(([name, value]) => ({ name, value })),
    })),
    ...(additionalDirs.length ? { additionalDirectories: additionalDirs } : {}),
  };

  const resumeId = session.accessMode !== "isolated" ? safeAcpSessionId(request.providerSessionId) : undefined;
  if (resumeId && agentCapabilities) {
    const sessionCaps = sessionCapabilitiesOf(agentCapabilities);
    const canLoad = agentCapabilities.loadSession === true
      || agentCapabilities.load_session === true
      || asObject(sessionCaps?.load) !== undefined;
    const canResume = asObject(sessionCaps?.resume) !== undefined || sessionCaps?.resume === true;
    const tryResume = async (method: "session/load" | "session/resume") => {
      const { result } = await connection.request(method, { sessionId: resumeId, ...baseParams });
      const loadedId = firstText(result?.sessionId) ?? resumeId;
      applySessionMetadata(session, loadedId, result, additionalDirs);
      return { sessionId: loadedId, resumed: true };
    };
    if (canLoad) {
      try {
        return await tryResume("session/load");
      } catch (error) {
        if (!(error instanceof AcpRpcError)) throw error;
        if (asObject(error.detail)?.code === -32601 && canResume) {
          try {
            return await tryResume("session/resume");
          } catch (resumeError) {
            if (!(resumeError instanceof AcpRpcError)) throw resumeError;
          }
        }
      }
    } else if (canResume) {
      try {
        return await tryResume("session/resume");
      } catch (error) {
        if (!(error instanceof AcpRpcError)) throw error;
      }
    }
  }

  const { result } = await connection.request("session/new", baseParams);
  const sessionId = firstText(result?.sessionId);
  if (!sessionId) throw new AcpRpcError("ACP session missing sessionId.");
  applySessionMetadata(session, sessionId, result, additionalDirs);
  return { sessionId, resumed: false };
}

function selectPreferredMode(available: readonly string[], preferred: readonly string[]): string | undefined {
  for (const candidate of preferred) {
    const exact = available.find((mode) => mode === candidate);
    if (exact) return exact;
    const folded = available.find((mode) => mode.toLowerCase() === candidate);
    if (folded) return folded;
  }
}

async function configureMode(
  session: AcpSession, connection: AcpConnection, sessionId: string, request: AdapterRequest,
): Promise<void> {
  if (session.accessMode === "isolated") return;
  const explicitPolicy = session.accessMode === "agent"
    && (request.approvalPolicy === "accept-edits" || request.approvalPolicy === "auto")
    ? request.approvalPolicy
    : undefined;
  const modeOptions = session.configOptions.filter((opt) =>
    opt.category === "mode" || opt.id === "mode" || opt.id === "permission_mode" || opt.id === "approval_mode",
  );
  if (explicitPolicy) {
    const option = modeOptions.find((opt) => opt.values.includes(explicitPolicy));
    if (option) {
      if (option.currentValue === explicitPolicy) return;
      const { result } = await connection.request("session/set_config_option", {
        sessionId, configId: option.id, value: explicitPolicy,
      });
      option.currentValue = explicitPolicy;
      session.mode = explicitPolicy;
      session.currentMode = explicitPolicy;
      updateConfigOptions(session, result?.configOptions);
      const current = session.configOptions.find((entry) => entry.id === option.id)?.currentValue;
      if (current && current !== explicitPolicy) {
        throw new AdapterError("CLI не применил выбранный режим. Проверьте настройки доступа перед повторным запуском.");
      }
      return;
    }
    if (session.availableModeIds.has(explicitPolicy)) {
      if (session.mode !== explicitPolicy) {
        await connection.request("session/set_mode", { sessionId, modeId: explicitPolicy });
        session.mode = explicitPolicy;
        session.currentMode = explicitPolicy;
      }
      return;
    }
    if (explicitPolicy === "accept-edits" && session.mode !== explicitPolicy) {
      throw new AdapterError("Установленный CLI не предлагает автоматическое принятие правок. Выберите «Спрашивать меня».");
    }
    return;
  }

  const option = modeOptions.find((opt) => opt.values.length > 0) ?? modeOptions[0];
  const available = option?.values.length ? option.values : [...session.availableModeIds];
  if (!available.length) return;
  const preferred = session.accessMode === "read-only"
    ? ["plan", "read-only", "readonly", "read_only"]
    : ["build", "code", "default"];
  const target = selectPreferredMode(available, preferred);
  if (!target || target === (option?.currentValue ?? session.mode)) return;
  const useConfig = option && (option.values.includes(target) || !session.availableModeIds.has(target));
  const strict = Boolean(request.planMode || session.mode === "auto" || session.mode === "accept-edits");
  try {
    if (useConfig) {
      const { result } = await connection.request("session/set_config_option", {
        sessionId, configId: option.id, value: target,
      });
      option.currentValue = target;
      session.mode = target;
      session.currentMode = target;
      updateConfigOptions(session, result?.configOptions);
      const current = session.configOptions.find((entry) => entry.id === option.id)?.currentValue;
      if (current && current !== target) {
        throw new AdapterError("CLI не применил выбранный режим. Проверьте настройки доступа перед повторным запуском.");
      }
    } else {
      await connection.request("session/set_mode", { sessionId, modeId: target });
      session.mode = target;
      session.currentMode = target;
    }
  } catch (error) {
    if (strict || !(error instanceof AcpRpcError)) throw error;
  }
}

async function configureModel(
  session: AcpSession, connection: AcpConnection, sessionId: string, model: string | undefined,
): Promise<void> {
  if (!model || model === session.model) return;
  const option = findModelOption(session.configOptions);
  const useConfig = option && (option.values.includes(model) || !session.availableModelIds.has(model));
  const { result } = useConfig
    ? await connection.request("session/set_config_option", { sessionId, configId: option.id, value: model })
    : await connection.request("session/set_model", { sessionId, modelId: model });
  session.model = model;
  if (useConfig) option.currentValue = model;
  updateConfigOptions(session, result?.configOptions);
}

async function configureEffort(
  session: AcpSession, connection: AcpConnection, sessionId: string, effort: EffortLevel | undefined,
): Promise<void> {
  const option = effort && findEffortOption(session.configOptions);
  if (!option) return;
  const value = resolveAcpEffortValue(effort, option.values);
  if (!value || value === session.effort) return;
  const { result } = await connection.request("session/set_config_option", { sessionId, configId: option.id, value });
  session.effort = value;
  option.currentValue = value;
  updateConfigOptions(session, result?.configOptions);
}

function readUsage(session: AcpSession, result: JsonObject | undefined): Usage {
  const usage: Usage = { providerSessionId: session.sessionId };
  if (session.model) usage.model = session.model;
  const stats = asObject(result?.usage);
  if (stats) {
    const rawInput = tokenCount(stats.inputTokens ?? stats.input_tokens);
    const separateCachedRead = tokenCount(stats.cachedReadTokens ?? stats.cached_read_tokens);
    const cachedWrite = tokenCount(
      stats.cachedWriteTokens ?? stats.cached_write_tokens
      ?? stats.cacheCreationTokens ?? stats.cache_creation_tokens
      ?? stats.cacheCreationInputTokens ?? stats.cache_creation_input_tokens,
    );
    const cached = tokenCount(stats.cachedInputTokens ?? stats.cached_input_tokens ?? stats.cacheReadInputTokens)
      ?? separateCachedRead;
    const rawOutput = tokenCount(stats.outputTokens ?? stats.output_tokens);
    const thought = tokenCount(
      stats.thoughtTokens ?? stats.thought_tokens
      ?? stats.reasoningTokens ?? stats.reasoning_tokens,
    );
    const totalTokens = tokenCount(stats.totalTokens ?? stats.total_tokens);
    const totalsAlreadyCombined = totalTokens !== undefined && rawInput !== undefined && rawOutput !== undefined
      && rawInput + rawOutput === totalTokens;

    if (rawInput !== undefined) {
      usage.inputTokens = totalsAlreadyCombined
        ? rawInput
        : rawInput + (separateCachedRead ?? 0) + (cachedWrite ?? 0);
    } else if (separateCachedRead !== undefined || cachedWrite !== undefined) {
      usage.inputTokens = (separateCachedRead ?? 0) + (cachedWrite ?? 0);
    }
    if (cached !== undefined) usage.cachedInputTokens = cached;

    if (rawOutput !== undefined) {
      const addThought = thought !== undefined && !totalsAlreadyCombined && (
        totalTokens === undefined
        || usage.inputTokens === undefined
        || usage.inputTokens + rawOutput + thought <= totalTokens
      );
      usage.outputTokens = addThought ? rawOutput + thought : rawOutput;
    } else if (thought !== undefined) {
      usage.outputTokens = thought;
    }
  }
  return usage;
}

async function promptSession(
  session: AcpSession,
  connection: AcpConnection,
  turn: AcpTurn,
  request: AdapterRequest,
  activeMcpServers: readonly McpStdioServerSpec[],
  encode?: AcpRunOptions["encode"],
): Promise<Usage> {
  const priorSessionId = session.sessionId;
  const servers = connection.stageMcpServers(activeMcpServers);
  const { sessionId, resumed } = priorSessionId
    ? { sessionId: priorSessionId, resumed: false }
    : await initializeSession(session, connection, servers, request);
  const media = request.mediaAttachments ?? [];
  if (media.length && session.promptCapabilities?.image !== true) {
    throw new AdapterError(`${request.provider.name} does not support image attachments in this session.`);
  }
  await configureModel(session, connection, sessionId, request.model);
  await configureEffort(session, connection, sessionId, normalizeEffortLevel(request.effort));
  await configureMode(session, connection, sessionId, request);
  request.signal.throwIfAborted();
  const useSingleTurnPrompt = Boolean(priorSessionId || resumed);
  const prompt = useSingleTurnPrompt ? request.prompt : promptForCli(request.prompt, request.messages);
  // Attach the turn after initialization/load so replayed history chunks during session/load are not re-emitted.
  connection.turn = turn;
  request.output.submitted?.();
  const initial = connection.request("session/prompt", {
    sessionId,
    prompt: [
      { type: "text", text: nativePrompt(request, prompt, encode) },
      ...media.map(({ mimeType, base64 }) => ({ type: "image", mimeType, data: base64 })),
    ],
  });
  // Antigravity 1.5+ accepts another prompt in the active turn. Each prompt has
  // its own RPC id. Permissions and streaming remain active until all settle.
  const extra: Promise<AcpReply | undefined>[] = [];
  if (session.supportsSteering) {
    request.output.setSteering?.((text) => {
      request.signal.throwIfAborted();
      if (extra.length >= 32) throw new AdapterError("Достигнут предел уточнений за один ход.");
      const reply = connection.steer(sessionId, encode ? encode(text) : text);
      extra.push(reply.catch(() => {
        if (!request.signal.aborted) {
          const reason = "Antigravity не подтвердил уточнение. Проверьте ответ перед повторной отправкой.";
          request.output.emit("tool", reason, { name: "Уточнение", kind: "other", status: "error", output: reason });
        }
        return undefined;
      }));
    });
  }
  try {
    let reply = await initial;
    for (const pending of extra) {
      const response = await pending;
      if (response) reply = response;
    }
    request.signal.throwIfAborted();
    if (reply.result?.stopReason === "cancelled") throw new AcpRpcError("The run was cancelled by the provider.");
    if (reply.result?.stopReason === "refusal") throw new AcpRpcError("The provider refused to complete the request.");
    request.output.raw(reply.line);
    return readUsage(session, reply.result);
  } finally {
    request.output.setSteering?.(undefined);
  }
}

async function runTurn(
  session: AcpSession,
  connection: AcpConnection,
  request: AdapterRequest,
  activeMcpServers: readonly McpStdioServerSpec[],
  options: AcpRunOptions,
  pool: AcpSessionPool,
): Promise<Usage> {
  const turn = new AcpTurn(session, connection, request, activeMcpServers.some(({ name }) => name === "uya"));
  const onAbort = () => {
    turn.cancelApprovals();
    connection.cancelPrompt();
    void pool.invalidate(session, true);
  };
  request.signal.addEventListener("abort", onAbort, { once: true });
  try {
    request.signal.throwIfAborted();
    return await promptSession(session, connection, turn, request, activeMcpServers, options.encode);
  } finally {
    connection.turn = undefined;
    request.signal.removeEventListener("abort", onAbort);
    turn.cancelApprovals();
  }
}

const sharedPool = new AcpSessionPool();
const connections = new WeakMap<AcpSession, AcpConnection>();

export function closeAcpConversation(conversationKey: string): Promise<void> {
  return sharedPool.closeConversation(conversationKey);
}

export function shutdownAcpSessions(): Promise<void> {
  return sharedPool.closeAll();
}

async function throwRunError(
  error: unknown,
  session: AcpSession,
  request: AdapterRequest,
  args: readonly string[],
  fallbackError: string,
  pool: AcpSessionPool,
): Promise<never> {
  await pool.invalidate(session, request.signal.aborted);
  request.signal.throwIfAborted();
  if (!(error instanceof AcpConnectionClosed || error instanceof AcpRpcError)) throw error;
  const code = await session.closed;
  const detail = error instanceof AcpRpcError ? extractErrorText(error.detail) : undefined;
  const rpcDiagnostic = detail && classifyCliDiagnostic(detail, args)?.message;
  const diagnostic = rpcDiagnostic ?? (await connections.get(session)?.diagnostic)?.message;
  const fallback = error instanceof AcpConnectionClosed && code === 0
    ? request.provider.name + " did not return a complete structured response."
    : fallbackError;
  throw new AdapterError(diagnostic ?? fallback, code ?? undefined);
}

function sessionNeedsAdditionalDirs(session: AcpSession, request: AdapterRequest): boolean {
  if (session.accessMode === "isolated" || !supportsAdditionalDirectories(session.agentCapabilities)) return false;
  return safeExternalAttachmentDirs(session.cwd, request.fileAttachments)
    .some((dir) => !session.additionalDirectories.has(dir));
}

export async function runAcpCli(request: AdapterRequest, options: AcpRunOptions): Promise<Usage> {
  const { provider, model, signal } = request;
  if (request.mediaAttachments?.some(({ mimeType }) => !mimeType.startsWith("image/"))) {
    throw new AdapterError(`${provider.name} only supports image attachments.`);
  }
  const executable = options.command ?? provider.command;
  if (!executable) throw new AdapterError("This provider has no executable for structured runs.");
  if (model && !isSafeCliModelName(model)) throw new AdapterError("Invalid model name.");
  signal.throwIfAborted();

  const cwd = request.workingDirectory ?? request.workspacePath;
  const accessMode = normalizeExecutionMode(request.accessMode) ?? "isolated";
  const activeMcpServers = mcpServersForMode(accessMode, request.mcpServers);
  const mcpKey = request.conversationKey !== undefined ? mcpSessionKey(activeMcpServers) : undefined;
  const pool = options.pool ?? sharedPool;
  const scope = {
    providerId: provider.id, conversationKey: request.conversationKey, cwd, accessMode,
    cliAgent: request.cliAgent, approvalPolicy: request.approvalPolicy, planMode: request.planMode,
  };
  let effectiveArgs = options.args;
  let pendingScratch: string | undefined;
  const spawnChild = (sessionCwd: string) => {
    let args = options.args;
    let extraEnv = options.env;
    if (options.prepareSession) {
      pendingScratch = mkdtempSync(join(tmpdir(), "uya-acp-cfg-"));
      try {
        const prepared = options.prepareSession(pendingScratch);
        args = prepared.args;
        extraEnv = prepared.env ? { ...extraEnv, ...prepared.env } : extraEnv;
      } catch (error) {
        rmSync(pendingScratch, { force: true, recursive: true });
        pendingScratch = undefined;
        throw error;
      }
    }
    effectiveArgs = args;
    const target = spawnTarget(executable, args);
    const env = cliEnv(extraEnv, sessionCwd);
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete env[key];
    }
    try {
      return spawn(target.command, target.args, {
        cwd: sessionCwd, env, detached: process.platform !== "win32",
        shell: target.shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      if (pendingScratch) {
        rmSync(pendingScratch, { force: true, recursive: true });
        pendingScratch = undefined;
      }
      throw error;
    }
  };
  const bindScratchCleanup = (targetSession: AcpSession) => {
    if (!pendingScratch) return;
    const dir = pendingScratch;
    pendingScratch = undefined;
    void targetSession.closed.then(() => rmSync(dir, { force: true, recursive: true, maxRetries: 2 })).catch(() => undefined);
  };

  let session = pool.acquire(scope, spawnChild);
  bindScratchCleanup(session);
  let connection = connections.get(session);
  // An ACP session's MCP servers and additionalDirectories are fixed by session/new.
  while (connection && (connection.mcpKey !== mcpKey || sessionNeedsAdditionalDirs(session, request))) {
    await pool.invalidate(session);
    signal.throwIfAborted();
    session = pool.acquire(scope, spawnChild);
    bindScratchCleanup(session);
    connection = connections.get(session);
  }

  try {
    if (!connection) {
      const currentSession = session;
      connection = new AcpConnection(session, effectiveArgs, mcpKey, () => void pool.invalidate(currentSession));
      connections.set(session, connection);
    }
    const usage = await runTurn(session, connection, request, activeMcpServers, options, pool);
    signal.throwIfAborted();
    await pool.release(session);
    if (session.key === undefined) signal.throwIfAborted();
    return usage;
  } catch (error) {
    return throwRunError(error, session, request, effectiveArgs, options.fallbackError, pool);
  }
}
