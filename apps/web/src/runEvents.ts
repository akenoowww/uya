import { createElement } from "react";
import { FileText, Globe, MagnifyingGlass, PencilSimple, Terminal, Wrench } from "@phosphor-icons/react";
import type {
  ApprovalRequest, ArtifactItem, MissionPlan, RunEvent, RunSummary, SynapseCallInfo, ToolKind, ToolMeta,
} from "@ide/protocol";

export type GroupedEvent =
  | { seq: number; type: "text"; text: string }
  | { seq: number; type: "thinking"; text: string }
  | { seq: number; type: "tool"; text: string; meta?: ToolMeta }
  | { seq: number; type: "synapse_call"; call: SynapseCallInfo }
  | { seq: number; type: "artifact"; artifact: ArtifactItem }
  | { seq: number; type: "mission_proposed"; mission: MissionPlan };

export function groupRunEvents(events: readonly RunEvent[]): GroupedEvent[] {
  const groups: GroupedEvent[] = [];
  const toolIndexById = new Map<string, number>();
  const synapseIndexById = new Map<string, number>();

  for (const event of events) {
    if (event.type === "text" || event.type === "thinking") {
      const last = groups.at(-1);
      if (last?.type === event.type) last.text += event.text;
      else groups.push({ seq: event.seq, type: event.type, text: event.text });
      continue;
    }
    if (event.type === "tool") {
      const toolId = event.meta?.id;
      if (toolId && toolIndexById.has(toolId)) {
        const existing = groups[toolIndexById.get(toolId)!];
        if (existing?.type === "tool") {
          existing.text = event.text || existing.text;
          existing.meta = { ...existing.meta, ...event.meta } as ToolMeta;
          continue;
        }
      }
      if (toolId) toolIndexById.set(toolId, groups.length);
      groups.push({ seq: event.seq, type: "tool", text: event.text, meta: event.meta });
      continue;
    }
    if (event.type === "synapse_call") {
      const existingIdx = synapseIndexById.get(event.call.id);
      if (existingIdx !== undefined) {
        const existing = groups[existingIdx];
        if (existing?.type === "synapse_call") {
          existing.call = event.call;
          continue;
        }
      }
      synapseIndexById.set(event.call.id, groups.length);
      groups.push({ seq: event.seq, type: "synapse_call", call: event.call });
      continue;
    }
    if (event.type === "artifact") {
      groups.push({ seq: event.seq, type: "artifact", artifact: event.artifact });
      continue;
    }
    if (event.type === "mission_proposed") {
      groups.push({ seq: event.seq, type: "mission_proposed", mission: event.mission });
    }
  }
  return groups;
}

export function pendingApprovalsForRun(
  events: readonly RunEvent[],
  status?: RunSummary["status"],
): ApprovalRequest[] {
  if (status !== undefined && status !== "running") return [];
  const resolved = new Set<string>();
  for (const event of events) {
    if (event.type === "approval_resolved") resolved.add(event.requestId);
  }
  const pending: ApprovalRequest[] = [];
  for (const event of events) {
    if (event.type === "approval_request" && !resolved.has(event.request.requestId)) {
      pending.push(event.request);
    }
  }
  return pending;
}

export function ToolKindIcon({
  kind,
  size = 12,
  variant = "colored",
}: {
  kind: ToolKind;
  size?: number;
  variant?: "colored" | "quiet";
}) {
  const Icon = kind === "read"
    ? FileText
    : kind === "search"
      ? MagnifyingGlass
      : kind === "edit" || kind === "write"
        ? PencilSimple
        : kind === "shell"
          ? Terminal
          : kind === "fetch"
            ? Globe
            : Wrench;

  if (variant === "quiet") {
    const className = kind === "edit" || kind === "write" ? "activity-icon edit" : "activity-icon";
    return createElement(Icon, { size, className, "aria-hidden": true });
  }

  const color = kind === "edit" || kind === "write"
    ? "var(--positive)"
    : kind === "shell"
      ? "var(--warning)"
      : kind === "read" || kind === "search" || kind === "fetch"
        ? "var(--accent)"
        : "var(--muted)";
  return createElement(Icon, { size, weight: "duotone", color, "aria-hidden": true });
}
