import type { NativeCatalog, NativeCommand, RunDetail, RunEvent, SynapseCallInfo } from "@ide/protocol";
import type { WorkbenchState } from "./workbenchStore";

export function latestUpdate<T extends "agent_plan" | "usage_update" | "native_commands" | "access_update">(
  details: readonly RunDetail[], type: T, providerId?: string,
): Extract<RunEvent, { type: T }> | undefined {
  for (let i = details.length - 1; i >= 0; i--) {
    if (providerId && details[i].run.providerId !== providerId) continue;
    if (details[i].run.forkedFromRunId && (type === "usage_update" || type === "native_commands")) continue;
    const update = details[i].events.findLast((event) => event.type === type);
    if (update) return update as Extract<RunEvent, { type: T }>;
  }
}

export function activeSpecialists(detail: RunDetail | undefined) {
  const calls = new Map<string, SynapseCallInfo>();
  if (detail?.run.status === "running") {
    for (const event of detail.events) {
      if (event.type !== "synapse_call") continue;
      const { call } = event;
      if (call.kind !== "consult" && call.kind !== "red_team") continue;
      if (call.status === "running") calls.set(call.id, call);
      else calls.delete(call.id);
    }
  }
  return [...calls.values()];
}

export function sessionUsage(details: readonly RunDetail[]) {
  let input = 0, output = 0, cached = 0, amount = 0, measured = 0, priced = 0, runs = 0;
  for (const { run } of details) {
    if (run.forkedFromRunId) continue;
    runs++;
    if (run.inputTokens !== undefined || run.outputTokens !== undefined) measured++;
    if (run.estimatedCostUsd !== undefined) priced++;
    input += run.inputTokens ?? 0;
    output += run.outputTokens ?? 0;
    cached += run.cachedInputTokens ?? 0;
    amount += run.estimatedCostUsd ?? 0;
  }
  return { input, output, total: input + output, cached, amount, measured, priced, runs };
}

export function nativeCatalog(
  runs: readonly RunDetail[], providerId: string, workspace: string | null, cached: WorkbenchState["cliCatalog"],
): NativeCatalog | undefined {
  const live = latestUpdate(runs, "native_commands", providerId);
  if (!cached || cached.workspace !== workspace || cached.providerId !== providerId) return live;
  const { commands, skills, agents } = cached.value;
  return {
    commands: [...(commands ?? []), ...(live?.commands ?? [])],
    skills: [...new Set([...(skills ?? []), ...(live?.skills ?? [])])],
    agents: [...new Set([...(agents ?? []), ...(live?.agents ?? [])])],
  };
}

export function nativeCommandList(info: NativeCatalog | undefined): NativeCommand[] {
  const commands = new Map((info?.commands ?? []).map((item) => [item.name, item]));
  for (const skill of info?.skills ?? []) if (!commands.has(skill)) {
    commands.set(skill, { name: skill, description: "Навык CLI" });
  }
  return [...commands.values()];
}

/** A local, inspectable hand-off, never an implicit new model request. */
export function compactTranscript(details: readonly RunDetail[], maxChars = 12_000) {
  const parts: string[] = [];
  let remaining = maxChars;
  for (let i = details.length - 1; i >= 0 && remaining > 80; i--) {
    const { run, events } = details[i];
    if (run.status !== "succeeded") continue;
    const answer = events.flatMap((e) => e.type === "text" ? [e.text] : []).join("").trim();
    const files = run.changeTracking && run.changedFiles?.slice(0, 18).map((f) => f.path).join(", ");
    const prompt = [run.prompt, ...events.flatMap((e) => e.type === "steer" ? [e.text] : [])]
      .join("\n").slice(0, Math.min(1200, Math.floor(remaining / 3)));
    const prefix = ["Запрос", prompt, files && "Файлы · " + files, "Ответ"].filter(Boolean).join("\n");
    const available = Math.max(0, Math.min(3200, remaining - prefix.length - 8));
    const tail = (available && answer.length > available) ? "… " + answer.slice(-available) : answer;
    const text = (prefix + "\n" + tail).slice(0, remaining);
    parts.unshift(text);
    remaining -= text.length + 2;
  }
  return parts.join("\n\n");
}
