import type { RunEvent, ToolKind } from "@ide/protocol";

export const NO_TOOL_DIAGNOSTIC = "Инструмент завершился с ошибкой. Провайдер не передал причину.";

// Antigravity may put the command's exit code in the output rather than in
// tool_call.status. Match a diagnostic line, never an arbitrary code snippet.
export function commandExitCode(text: string, kind: ToolKind) {
  const explicit = /^(?:[ \t]*)(?:command|process) (?:exited|failed) with (?:exit )?code[: ]+(-?\d+)\b/im.exec(text)?.[1];
  if (explicit || (kind !== "shell" && kind !== "search")) return explicit;
  return /^[ \t]*(?:exit[ _]?code|exit status|exited with code)[ \t]*[:=]?[ \t]*(-?\d+)\b/im.exec(text)?.[1];
}

// Older runs saved transport status and sometimes an empty output envelope.
// Correct only the read model. Do not migrate or overwrite the stored journal.
export function readRunEvent(value: string): RunEvent {
  const event: RunEvent = JSON.parse(value);
  if (event.type !== "tool" || !event.meta) return event;
  const meta = event.meta;
  const output = meta.output?.trim() ?? "";
  const code = commandExitCode(output, meta.kind);
  if (code && Number(code) !== 0) meta.status = "error";
  if (meta.status === "error" && (!output || /^\{\s*"output"\s*:\s*"\s*"\s*\}$/.test(output))) {
    meta.output = NO_TOOL_DIAGNOSTIC;
  }
  return event;
}
