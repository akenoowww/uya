import type { AgentQuestion, ApprovalOption } from "@ide/protocol";
import type { AdapterRequest } from "./provider-adapter";

export type Packet = Record<string, unknown>;
export const object = (value: unknown): Packet => value && typeof value === "object" && !Array.isArray(value) ? value as Packet : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const str = (value: unknown) => typeof value === "string" ? value : "";
export const number = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** A provider command is only active when chosen in the draft. Keep contextual
 * file contents and earlier turns behind its arguments, never in command position. */
export function nativePrompt(request: AdapterRequest, text: string, encode?: (input: string) => string) {
  const native = request.nativeCommand;
  if (!native || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(native.name)
    || request.accessMode === "isolated" || native.original.split(/\s/, 1)[0] !== "/" + native.name) {
    return encode ? encode(text) : text;
  }
  const at = text.lastIndexOf(native.original);
  if (at < 0) return encode ? encode(text) : text;
  const prefix = request.provider.id === "codex" ? "$" : "/";
  const args = native.original.slice(native.name.length + 1).trimStart();
  const context = [text.slice(0, at).trim(), text.slice(at + native.original.length).trim()].filter(Boolean).join("\n\n");
  const extra = context && (encode ? encode(context) : context);
  return (prefix + native.name + (args ? " " + args : "")) + (extra ? "\n\n" + extra : "");
}

export function approvalChoices(once = true, session = false): ApprovalOption[] {
  const choices: ApprovalOption[] = [];
  if (once) choices.push({ kind: "allow_once", id: "once", label: "Разрешить один раз" });
  if (session) choices.push({ kind: "allow_session", id: "session", label: "Разрешить на сеанс" });
  choices.push({ kind: "reject_once", id: "decline", label: "Отклонить" });
  return choices;
}

/** Keep provider keys outside the UI and never collect a provider's secret field as ordinary text. */
export async function askQuestions(request: AdapterRequest, raw: unknown, signal: AbortSignal, format: "codex" | "claude") {
  if (!request.requestInput || signal.aborted || request.accessMode === "isolated") return;
  const rows = list(raw);
  if (!rows.length || rows.length > 8) return;
  const keys: string[] = [];
  const questions: AgentQuestion[] = [];
  for (const row of rows) {
    const q = object(row);
    const question = str(q.question);
    const key = format === "codex" ? str(q.id) : question;
    if (!key.trim() || keys.includes(key) || !question.trim() || q.isSecret || q.secret || q.is_secret) return;
    const options = list(q.options).map((option) => ({
      label: str(object(option).label), description: str(object(option).description) || undefined,
    }));
    if (options.length > 12 || options.some((option) => !option.label.trim() || option.label.length > 4096)
      || new Set(options.map((o) => o.label)).size !== options.length) return;
    questions.push({
      question, header: str(q.header) || undefined, options,
      allowCustom: format === "claude" || !!q.isOther || !options.length, multiple: format === "claude" && !!q.multiSelect,
    });
    keys.push(key);
  }
  const answers = await request.requestInput(questions, signal);
  if (!answers || signal.aborted) return;
  return Object.fromEntries(keys.map((key, i) => [key, format === "codex" ? { answers: answers[i] } : answers[i].join(", ")]));
}

/** A server may retract a question while the user is looking at it. */
export class InteractiveRequests {
  private readonly pending = new Map<number | string, AbortController>();
  constructor(private readonly parent: AbortSignal) {}
  answer(id: number | string, result: (signal: AbortSignal) => Promise<unknown>, send: (result: unknown) => void, fallback: unknown) {
    if (this.pending.has(id) || this.parent.aborted) return;
    const controller = new AbortController();
    this.pending.set(id, controller);
    const signal = AbortSignal.any([controller.signal, this.parent]);
    void result(signal).catch(() => fallback).then((reply) => {
      if (signal.aborted || this.pending.get(id) !== controller) return;
      this.pending.delete(id);
      send(reply);
    });
  }
  cancel(id: unknown) {
    if (typeof id !== "number" && typeof id !== "string") return;
    this.pending.get(id)?.abort();
    this.pending.delete(id);
  }
  close() {
    for (const id of this.pending.keys()) this.cancel(id);
  }
}
