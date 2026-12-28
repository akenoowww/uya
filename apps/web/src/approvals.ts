import type { AgentInputRequest, ApprovalRequest, RunDetail } from "@ide/protocol";

export function pendingInputsFor(detail: RunDetail | undefined): AgentInputRequest[] {
  if (!detail || detail.run.status !== "running") return [];
  const pending = new Map<string, AgentInputRequest>();
  for (const event of detail.events) {
    if (event.type === "input_request") pending.set(event.request.requestId, event.request);
    if (event.type === "input_resolved") pending.delete(event.requestId);
  }
  return [...pending.values()];
}

export function pendingApprovalsFor(detail: RunDetail | undefined): ApprovalRequest[] {
  if (!detail || detail.run.status !== "running") return [];
  const pending = new Map<string, ApprovalRequest>();
  for (const event of detail.events) {
    if (event.type === "approval_request") pending.set(event.request.requestId, event.request);
    if (event.type === "approval_resolved") pending.delete(event.requestId);
  }
  return [...pending.values()];
}

export function approvalText(request: ApprovalRequest) {
  const shell = request.toolKind === "shell";
  // Some ACP clients send a shell command as the title and its purpose as the detail.
  const command = request.command || (shell ? request.title : undefined);
  const title = shell ? "Запустить команду?" : request.title || request.toolName;
  const details = [...new Set([request.title, request.detail, request.path])]
    .filter((text): text is string => !!text && text !== command && text !== title);
  return { command, title, details };
}
