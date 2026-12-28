import type { AgentUpdate, NativeCommand, PlanEntry } from "@ide/protocol";

type Data = Record<string, unknown>;
function record(value: unknown): Data {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Data : {};
}
function string(value: unknown, max = 512) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function planUpdate(value: unknown): AgentUpdate | undefined {
  if (!Array.isArray(value)) return;
  const entries: PlanEntry[] = value.slice(0, 100).flatMap((raw) => {
    const item = record(raw);
    const text = string(item.content ?? item.text ?? item.step ?? raw, 1024);
    if (!text) return [];
    const status = item.completed === true || item.status === "completed" ? "completed"
      : item.status === "in_progress" || item.status === "inProgress" ? "in_progress" : "pending";
    return [{ text, status }];
  });
  if (value.length && !entries.length) return;
  return { type: "agent_plan", entries };
}

export function commandUpdate(value: unknown, agents?: unknown, skills?: unknown): Extract<AgentUpdate, { type: "native_commands" }> | undefined {
  if (![value, agents, skills].some(Array.isArray)) return;
  function validName(raw: unknown) {
    const name = string(record(raw).name ?? raw, 256).replace(/^\//, "");
    return /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(name) ? name : undefined;
  }
  function list(input: unknown): string[] | undefined {
    return Array.isArray(input) ? [...new Set(input.slice(0, 150).flatMap((item) => validName(item) ?? []))] : undefined;
  }
  const unique = new Map<string, NativeCommand>();
  for (const raw of Array.isArray(value) ? value.slice(0, 180) : []) {
    const name = validName(raw);
    if (!name || unique.has(name)) continue;
    const cmd = record(raw);
    const description = string(cmd.description, 260);
    const hint = string(record(cmd.input).hint, 96);
    unique.set(name, { name, ...(description && { description }), ...(hint && { hint }) });
  }
  return { type: "native_commands", commands: [...unique.values()], agents: list(agents), skills: list(skills) };
}

export function usageUpdate(value: Data): AgentUpdate | undefined {
  const { used, size } = value;
  if (typeof used !== "number" || !Number.isSafeInteger(used) || used < 0
    || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return;
  const { amount, currency } = record(value.cost);
  const cost = typeof amount === "number" && Number.isFinite(amount) && amount >= 0
    && typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? { amount, currency } : undefined;
  return { type: "usage_update", used, size, ...(cost && { cost }) };
}
