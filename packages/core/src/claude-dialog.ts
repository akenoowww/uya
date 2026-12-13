import type { ToolKind } from "@ide/protocol";
import { commandUpdate } from "./agent-updates";
import { CliResponseError, type CliDialog } from "./agents";
import { promptForCli } from "./conversation";
import { approvalChoices, askQuestions, InteractiveRequests, nativePrompt, object, str, type Packet } from "./interactive-tools";
import type { AdapterRequest } from "./provider-adapter";

const denied = { behavior: "deny", message: "Разрешение не предоставлено." };

async function answerTool(request: AdapterRequest, data: Packet, signal: AbortSignal, kind: (name: string) => ToolKind) {
  const name = str(data.tool_name);
  const input = object(data.input);
  if (!name || signal.aborted) return denied;
  if (name === "AskUserQuestion") {
    const answers = await askQuestions(request, input.questions, signal, "claude");
    return answers ? { behavior: "allow", updatedInput: { ...input, answers } } : denied;
  }
  if (request.accessMode !== "agent" || !request.requestApproval || request.planMode) return denied;
  const command = str(input.command);
  const path = str(input.file_path) || str(input.path) || str(input.dir_path) || str(data.blocked_path);
  const description = str(data.description) || str(input.description);
  const detail = [description, !command && JSON.stringify(input, null, 2)].filter(Boolean).join("\n");
  if (command.length + detail.length > 64_000) return denied;
  const decision = await request.requestApproval({
    toolName: name, toolKind: kind(name), path: path || undefined, command: command || undefined,
    title: str(data.title) || str(data.display_name) || name, detail: detail || undefined, options: approvalChoices(),
    manualOnly: ["ExitPlanMode", "EnterPlanMode", "EnterWorktree", "ExitWorktree"].includes(name) || !!data.blocked_path,
  }, signal);
  return decision === "allow_once" ? { behavior: "allow", updatedInput: input } : denied;
}

export function claudeDialog(
  request: AdapterRequest, resume: boolean, parse: (line: string) => boolean,
  encode: (text: string) => string, kind: (name: string) => ToolKind,
): CliDialog {
  return (write, ready) => {
    const active = new InteractiveRequests(request.signal);
    const initialId = crypto.randomUUID();
    let started = false;
    write({ type: "control_request", request_id: initialId, request: {
      subtype: "initialize", hooks: null, askWhenAutoModeCannotCheck: true,
    } });
    return (line) => {
      let message: Packet;
      try { message = object(JSON.parse(line)); } catch { return false; }
      if (message.type === "control_response") {
        const response = object(message.response);
        if (response.request_id !== initialId || started) return false;
        if (response.subtype !== "success") throw new CliResponseError("Claude Code не смог открыть интерактивный сеанс.");
        const init = object(response.response);
        const update = commandUpdate(init.commands, init.agents, init.skills);
        if (update) request.output.update?.(update);
        started = true;
        ready();
        const text = resume ? request.prompt : promptForCli(request.prompt, request.messages);
        write(JSON.parse(encode(nativePrompt(request, text))));
        return false;
      }
      if (message.type === "control_cancel_request") {
        active.cancel(message.request_id);
        return false;
      }
      if (message.type === "control_request") {
        const id = str(message.request_id);
        const data = object(message.request);
        if (data.subtype !== "can_use_tool") {
          write({ type: "control_response", response: { subtype: "error", request_id: id, error: "Unsupported control request" } });
          return false;
        }
        active.answer(id, async (signal) => started ? answerTool(request, data, signal, kind) : denied, (response) =>
          write({ type: "control_response", response: { subtype: "success", request_id: id, response } }), denied);
        return false;
      }
      if (message.type === "result") active.close();
      return parse(line);
    };
  };
}
