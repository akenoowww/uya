import { relative } from "node:path";
import type { ToolMeta } from "@ide/protocol";
import { commandUpdate, planUpdate, usageUpdate } from "./agent-updates";
import { CliResponseError, type CliDialog } from "./agents";
import { mcpServersForMode } from "./claude";
import { classifyCliDiagnostic } from "./cli-diagnostics";
import { isSafeCliModelName } from "./cli-models";
import { offerTurnSearch } from "./search-permission";
import { promptForCli } from "./conversation";
import { approvalChoices, askQuestions, InteractiveRequests, list, nativePrompt, number, object, str, type Packet } from "./interactive-tools";
import { AdapterError, type AdapterRequest, type Usage } from "./provider-adapter";

function declineFor(data: Packet) {
  const options = list(data.availableDecisions);
  return { decision: !options.includes("decline") && options.includes("cancel") ? "cancel" : "decline" };
}
const noPermissions = { permissions: {}, scope: "turn" };

async function permission(request: AdapterRequest, method: string, data: Packet, signal: AbortSignal, changes: Map<string, string>) {
  const grant = request.requestApproval;
  const permitted = request.accessMode === "agent" && grant && !signal.aborted;
  if (method === "item/permissions/requestApproval") {
    if (!permitted || !grant) return noPermissions;
    const profile = object(data.permissions);
    const permissions = Object.fromEntries(["network", "fileSystem"].flatMap((key) =>
      profile[key] && typeof profile[key] === "object" ? [[key, profile[key]]] : []));
    const detail = JSON.stringify(permissions, null, 2);
    if (detail.length > 12_000 || !Object.keys(permissions).length) return noPermissions;
    const decision = await grant({
      manualOnly: true, toolName: "request_permissions", toolKind: "other",
      title: "Предоставить доступ до конца этого хода?",
      detail: [str(data.reason), detail].filter(Boolean).join("\n"), path: str(data.cwd) || undefined, options: approvalChoices(),
    }, signal);
    return decision === "allow_once" ? { permissions, scope: "turn" } : noPermissions;
  }
  const decline = declineFor(data);
  if (!permitted || !grant) return decline;
  const file = method === "item/fileChange/requestApproval";
  const command = str(data.command);
  const target = changes.get(str(data.itemId));
  const candidates = list(data.availableDecisions);
  const once = !candidates.length || candidates.includes("accept");
  const session = candidates.includes("acceptForSession");
  if (!once && !session) return decline;
  const extra = data.additionalPermissions || data.networkApprovalContext;
  const detail = [str(data.reason), target, extra && JSON.stringify(extra, null, 2)].filter(Boolean).join("\n");
  if (command.length + detail.length > 64_000) return decline;
  const choices = approvalChoices(once, session);
  const cwd = request.workingDirectory ?? request.workspacePath;
  if (!file && !extra && !data.grantRoot && cwd && data.cwd === cwd) offerTurnSearch(choices, command, cwd);
  const decision = await grant({
    manualOnly: !!extra || !!data.grantRoot || (!file && !command) || (file && !target),
    toolName: file ? "apply_patch" : "shell", toolKind: file ? "edit" : command ? "shell" : "other",
    title: file ? "Применить изменения файлов?" : command ? command : "Разрешить действие Codex?",
    path: str(file ? data.grantRoot : data.cwd) || undefined, detail: detail || undefined,
    command: command || undefined, options: choices,
  }, signal);
  if (once && (decision === "allow_once" || decision === "allow_search" && choices.some((o) => o.kind === decision))) return { decision: "accept" };
  if (decision === "allow_session" && session) return { decision: "acceptForSession" };
  return decline;
}

function asTool(item: Packet, complete: boolean): ToolMeta | undefined {
  const id = str(item.id);
  const state = str(item.status);
  const status = !complete ? "running" : ["failed", "declined", "cancelled", "canceled"].includes(state)
    || (typeof item.exitCode === "number" && item.exitCode !== 0) ? "error" : "done";
  const base = { id, status } as const;
  const path = str(item.path) || undefined;
  switch (item.type) {
    case "commandExecution": return { ...base, name: "shell", kind: "shell", command: str(item.command),
      summary: str(item.command), output: str(item.aggregatedOutput).slice(0, 64_000) || undefined };
    case "fileChange": {
      const files = list(item.changes).map(object);
      const names = files.map((f) => str(f.path)).filter(Boolean);
      return { ...base, name: "file_change", kind: "edit", path: names[0], summary: names.join(", ") || "Изменения файлов",
        output: files.map((f) => str(f.diff)).join("\n").slice(0, 64_000) || undefined };
    }
    case "mcpToolCall": case "dynamicToolCall":
      return { ...base, name: str(item.tool) || "MCP", kind: "other",
        summary: [str(item.server), str(item.tool)].filter(Boolean).join(" · "),
        output: str(object(item.error).message) || list(object(item.result).content)
          .map((part) => str(object(part).text)).join("\n").slice(0, 16_000) || undefined };
    case "webSearch": return { ...base, name: "web_search", kind: "fetch", summary: str(item.query) || "Поиск в интернете" };
    case "imageView": return { ...base, name: "view_image", kind: "read", path, summary: path };
    case "imageGeneration": return { ...base, name: "image_generation", kind: "other", path: str(item.savedPath) || path, summary: "Генерация изображения" };
    case "collabAgentToolCall": case "subAgentActivity": return { ...base, name: str(item.tool) || "subagent", kind: "other",
      summary: "Субагент · " + (str(item.agentPath) || str(item.tool) || "работа над задачей") };
    case "contextCompaction": return { ...base, name: "context_compaction", kind: "other", summary: "Сжатие контекста" };
  }
}

function cliFailure(reason: unknown): never {
  const text = str(object(reason).message) || str(reason);
  throw new CliResponseError("Codex не смог завершить запрос. Проверьте подключение и версию CLI.", classifyCliDiagnostic(text));
}

/** v2 app-server over a private stdio pipe. Each Uya run owns a process, with
 * thread/resume for continuity. Never fall back after a turn has been submitted. */
export function codexDialog(request: AdapterRequest, usage: Usage, cwd: string, resume?: string): CliDialog {
  const agent = request.accessMode === "agent" && !request.planMode;
  const options = {
    cwd, model: request.model,
    approvalPolicy: agent ? "on-request" : "never",
    approvalsReviewer: agent && request.approvalPolicy === "auto" ? "auto_review" : "user",
    sandbox: agent ? "workspace-write" : "read-only",
  };
  const mcp = mcpServersForMode(request.accessMode ?? "isolated", request.mcpServers);
  const config = mcp.length ? { mcp_servers: Object.fromEntries(mcp.map(({ name, ...server }) => [name, server])) } : undefined;
  return (write, ready) => {
    const active = new InteractiveRequests(request.signal);
    const changes = new Map<string, string>();
    const streamed = new Set<string>();
    const commands = new Map<string, { meta: ToolMeta; text: string; lastPreview: number; previews: number }>();
    const output = request.output;
    let threadId = "";
    let turnId = "";
    let started = false;
    let startWithSkill: ((path: string) => void) | undefined;
    let lastTotal = -1;
    const send = (id: number, method: string, params: unknown) => write({ id, method, params });
    let nextSteerId = 5;
    const steering = new Set<number>();
    function bindTurn(id: string) {
      if (!id || !started || turnId) return;
      turnId = id;
      output.setSteering?.((text) => {
        request.signal.throwIfAborted();
        const rpcId = nextSteerId++;
        steering.add(rpcId);
        send(rpcId, "turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text, text_elements: [] }] });
      });
    }
    function reportSteerFailure() {
      const reason = "Codex не подтвердил уточнение для этого хода. Проверьте ответ перед повторной отправкой.";
      output.emit("tool", reason, { name: "Уточнение", kind: "other", status: "error", output: reason });
    }
    send(1, "initialize", { clientInfo: { name: "uya", title: "Uya", version: "1.0.0" }, capabilities: { experimentalApi: true } });
    return (line) => {
      let msg: Packet;
      try { msg = object(JSON.parse(line)); } catch { return false; }
      const method = str(msg.method);
      const p = object(msg.params);
      const result = object(msg.result);
      if (!method) {
        if (typeof msg.id === "number" && steering.delete(msg.id)) {
          if (msg.error || result.turnId !== turnId) reportSteerFailure();
          return false;
        }
        if (msg.error && msg.id !== 4) cliFailure(msg.error);
        if (msg.id === 1 && !started && !threadId) {
          write({ method: "initialized" });
          send(2, resume ? "thread/resume" : "thread/start", { ...options, config,
            ...(resume ? { threadId: resume } : { ephemeral: !request.conversationKey }) });
        } else if (msg.id === 2 && !started && !threadId) {
          threadId = str(object(result.thread).id);
          const sandbox = str(object(result.sandbox).type);
          if (!/^[a-zA-Z0-9_-]{4,128}$/.test(threadId) || (resume && resume !== threadId)
            || !str(result.cwd) || relative(str(result.cwd), cwd) !== ""
            || (sandbox !== "readOnly" && !(agent && sandbox === "workspaceWrite"))) {
            throw new AdapterError("Codex вернул другую папку, сеанс или уровень доступа. Запрос не отправлен.");
          }
          if (agent && sandbox === "readOnly") output.update?.({ type: "access_update", accessMode: "read-only" });
          if (isSafeCliModelName(result.model)) usage.model = result.model;
          if (request.conversationKey) usage.providerSessionId = threadId;
          const model = usage.model ?? request.model;
          const effort = request.effort === "minimal" ? "low" : request.effort;
          const text = nativePrompt(request, resume ? request.prompt : promptForCli(request.prompt, request.messages));
          const input: Packet[] = [
            ...(request.mediaAttachments ?? []).map(({ mimeType, base64 }) => ({ type: "image", url: "data:" + mimeType + ";base64," + base64 })),
            { type: "text", text, text_elements: [] },
          ];
          const start = () => {
            started = true;
            ready();
            send(3, "turn/start", {
              threadId, input, effort,
              ...(request.planMode && model ? { collaborationMode: { mode: "plan", settings: {
                model, reasoning_effort: effort ?? null, developer_instructions: null,
              } } } : {}),
            });
          };
          send(4, "skills/list", { cwds: [cwd] });
          const skill = request.nativeCommand?.name;
          if (!skill) start();
          else startWithSkill = (path) => {
            if (!path) throw new AdapterError("Этот навык Codex сейчас недоступен. Обновите список через /skills.");
            input.push({ type: "skill", name: skill, path });
            start();
          };
        } else if (msg.id === 3) {
          bindTurn(str(object(result.turn).id));
        } else if (msg.id === 4) {
          const skills = list(result.data).flatMap((entry) => list(object(entry).skills)).filter((s) => object(s).enabled !== false);
          const update = commandUpdate([], [], skills);
          if (update) output.update?.(update);
          if (startWithSkill && !started) {
            const skill = skills.map(object).find((entry) => entry.name === request.nativeCommand?.name);
            startWithSkill(str(skill?.path));
            startWithSkill = undefined;
          }
        }
        return false;
      }

      const belongs = started && (!p.threadId || p.threadId === threadId) && (!turnId || !p.turnId || p.turnId === turnId);
      if (typeof msg.id === "number" || typeof msg.id === "string") {
        const id = msg.id;
        const reply = (result: unknown) => write({ id, result });
        if (method === "item/tool/requestUserInput") {
          active.answer(id, async (signal) => ({ answers: belongs
            ? await askQuestions(request, p.questions, signal, "codex") ?? {} : {} }), reply, { answers: {} });
        } else if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"].includes(method)) {
          const reject = method === "item/permissions/requestApproval" ? noPermissions : declineFor(p);
          active.answer(id, async (signal) => belongs && agent ? permission(request, method, p, signal, changes) : reject, reply, reject);
        } else if (method === "mcpServer/elicitation/request") {
          // Account challenges, OAuth links and arbitrary schemas require the provider's own UI.
          reply({ action: "decline", content: null, _meta: null });
          if (belongs) output.emit("tool", "Для дополнительной авторизации откройте Codex в терминале.");
        } else {
          write({ id, error: { code: -32601, message: "Unsupported client request" } });
        }
        return false;
      }
      if (!belongs) return false;
      const item = object(p.item);
      const itemId = str(p.itemId) || str(item.id);
      if (method === "serverRequest/resolved") active.cancel(p.requestId);
      if (method === "turn/started") bindTurn(str(object(p.turn).id));
      if (method === "turn/plan/updated") {
        const plan = planUpdate(p.plan);
        if (plan) output.update?.(plan);
      }
      if (method === "thread/tokenUsage/updated") {
        const counts = object(p.tokenUsage);
        const last = object(counts.last);
        const total = number(object(counts.total).totalTokens);
        const used = number(last.totalTokens);
        const update = usageUpdate({ used, size: counts.modelContextWindow });
        if (update) output.update?.(update);
        // 'total' includes prior turns on resumed threads. Count distinct model calls in this turn.
        if (total === undefined || total > lastTotal) {
          lastTotal = total ?? lastTotal;
          if (number(last.inputTokens) !== undefined) usage.inputTokens = (usage.inputTokens ?? 0) + Number(last.inputTokens);
          if (number(last.outputTokens) !== undefined) usage.outputTokens = (usage.outputTokens ?? 0) + Number(last.outputTokens);
          if (number(last.cachedInputTokens) !== undefined) usage.cachedInputTokens = (usage.cachedInputTokens ?? 0) + Number(last.cachedInputTokens);
        }
      }
      if (method === "item/agentMessage/delta" || method === "item/plan/delta") {
        const delta = str(p.delta);
        if (delta) {
          streamed.add(itemId);
          output.emit("text", delta);
        }
      }
      if (method === "item/reasoning/summaryTextDelta" && str(p.delta)) {
        streamed.add(itemId);
        output.emit("thinking", str(p.delta));
      }
      if (method === "item/commandExecution/outputDelta" && str(p.delta)) {
        output.activity?.();
        const command = commands.get(itemId);
        if (command && command.text.length < 64_000) {
          command.text = (command.text + str(p.delta)).slice(0, 64_000);
          const now = Date.now();
          // Bound both the number and size of transient snapshots written to
          // history. A completed tool replaces the preview with the full output.
          if (command.previews < 20 && now - command.lastPreview >= 600) {
            command.lastPreview = now;
            command.previews++;
            const preview = command.text.length > 3000 ? "…\n" + command.text.slice(-3000) : command.text;
            output.emit("tool", command.meta.name, { ...command.meta, output: preview });
          }
        }
      }
      if (method === "item/started" || method === "item/completed") {
        const complete = method === "item/completed";
        if (complete && !streamed.has(itemId)) {
          if ((item.type === "agentMessage" || item.type === "plan") && str(item.text)) output.emit("text", str(item.text));
          if (item.type === "reasoning" && list(item.summary).length) output.emit("thinking", list(item.summary).map(str).join("\n"));
        }
        const meta = asTool(item, complete);
        if (meta) {
          if (item.type === "fileChange") {
            if (meta.status === "done") {
              for (const file of list(item.changes).map(object)) {
                if (str(file.path)) output.edited?.({ path: str(file.path) });
              }
            }
            if (complete) changes.delete(itemId);
            else changes.set(itemId, [meta.summary, meta.output].filter(Boolean).join("\n"));
          }
          if (item.type === "commandExecution") {
            if (complete) {
              meta.output ??= commands.get(itemId)?.text || undefined;
              commands.delete(itemId);
            } else if (itemId && commands.size < 150) {
              commands.set(itemId, { meta, text: "", lastPreview: 0, previews: 0 });
            }
          }
          output.emit("tool", meta.summary || meta.name, meta);
        }
      }
      if (method === "turn/completed") {
        const turn = object(p.turn);
        if (turnId && turn.id && turn.id !== turnId) return false;
        output.setSteering?.(undefined);
        if (steering.size) reportSteerFailure();
        active.close();
        if (turn.status !== "completed") cliFailure(turn.error);
        return true;
      }
      if (method === "error" && p.willRetry === false) {
        active.close();
        cliFailure(p.error);
      }
      return false;
    };
  };
}
