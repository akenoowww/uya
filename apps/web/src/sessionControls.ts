import type { ApprovalPolicy, ExecutionMode, SplitPresence, WorkbenchSnapshot } from "@ide/protocol";
import { supportsNativeEditPolicy } from "@ide/protocol";
import {
  isPaneBusy, paneAlias, providerForPane, resolveAccessMode, resolveLeadProvider, resolveModel, resolveRaceProviders,
} from "./workbenchStore";
import type { WorkbenchState, WorkbenchStore } from "./workbenchStore";

export const agentApprovalKey = "$chat";
export type ChatMode = ExecutionMode | "plan" | Exclude<ApprovalPolicy, "ask">;

export function parseAccessModeArg(raw: string): ChatMode | "default" | undefined {
  switch (raw.trim().toLowerCase()) {
    case "isolated": case "chat": case "sandbox": return "isolated";
    case "read-only": case "readonly": case "ro": case "explore": case "ask": return "read-only";
    case "agent": case "edit": case "write": return "agent";
    case "edits": case "accept-edits": return "accept-edits";
    case "auto": return "auto";
    case "all": case "allow-all": return "allow-all";
    case "plan": return "plan";
    case "default": return "default";
  }
}

export function chatProviders(state: WorkbenchState, paneId = agentApprovalKey) {
  if (paneId !== agentApprovalKey) {
    const index = state.dock.chatPanes.findIndex((pane) => pane.id === paneId);
    const pane = state.dock.chatPanes[index];
    if (!pane || pane.config.mode === "terminal") return [];
    const provider = providerForPane(state.providers, pane.config, index);
    return provider?.structured ? [provider] : [];
  }
  if (state.workMode === "race") return resolveRaceProviders(state.providers, state.raceProviderIds);
  const lead = resolveLeadProvider(state.providers, state.leadProviderId);
  return lead ? [lead] : [];
}

export function canAcceptEdits(state: WorkbenchState, paneId = agentApprovalKey) {
  const providers = chatProviders(state, paneId);
  return providers.length > 0 && providers.every((provider) => supportsNativeEditPolicy(provider.id));
}

/** The saved preference is never raised by a temporary, chat-specific choice. */
function baseAccess(state: WorkbenchState, paneId: string): ExecutionMode {
  if (paneId === agentApprovalKey) return state.workspace || state.permissionModeExplicit ? state.permissionMode : "isolated";
  return state.dock.chatPanes.find((pane) => pane.id === paneId)?.config.accessMode
    ?? (state.workspace ? "agent" : "isolated");
}

/** Bind a choice to the recipients, their capabilities and the access it replaces. */
export function chatScope(state: WorkbenchState, paneId = agentApprovalKey): string | undefined {
  const root = state.workspace?.path;
  const providers = chatProviders(state, paneId);
  const targets = providers.map((p) => [p.id, resolveAccessMode(p, "agent", !!root)]);
  if (paneId !== agentApprovalKey) {
    const pane = state.dock.chatPanes.find((p) => p.id === paneId);
    if (!pane?.config.conversationId || !targets.length) return;
    return JSON.stringify([state.uiMode, root, pane.id, pane.config.conversationId, targets, pane.config.accessMode]);
  }
  return JSON.stringify([state.uiMode, root, state.activeConversationId, state.workMode,
    targets, state.cliAgent, state.permissionMode, state.permissionModeExplicit]);
}

export function isPlanning(state: WorkbenchState, paneId = agentApprovalKey) {
  if (paneId === agentApprovalKey) return state.planMode;
  const scope = state.panePlans[paneId];
  return !!scope && scope === chatScope(state, paneId);
}

// This checks eligibility before the user confirms. Do not require switching to Agent first.
export function approvalScope(state: WorkbenchState, paneId = agentApprovalKey) {
  if (!state.workspace?.path || !chatProviders(state, paneId).some((p) => p.supportedModes?.includes("agent"))) return;
  return chatScope(state, paneId);
}

export function selectedApproval(state: WorkbenchState, paneId = agentApprovalKey): ApprovalPolicy {
  const selection = state.approvals[paneId];
  return selection && !isPlanning(state, paneId) && selection.scope === approvalScope(state, paneId) ? selection.policy : "ask";
}

export function chatAccess(state: WorkbenchState, paneId = agentApprovalKey): ExecutionMode {
  const base = baseAccess(state, paneId);
  if (isPlanning(state, paneId)) return base === "isolated" ? "isolated" : "read-only";
  return selectedApproval(state, paneId) === "ask" ? base : "agent";
}

export function modeForRun(access: ExecutionMode, policy?: ApprovalPolicy, plan?: boolean): ChatMode {
  return plan ? "plan" : access === "agent" && policy && policy !== "ask" ? policy : access;
}

export function currentChatMode(state: WorkbenchState, paneId = agentApprovalKey): ChatMode {
  const requested = chatAccess(state, paneId);
  const providers = chatProviders(state, paneId);
  const effective = providers.map((p) => resolveAccessMode(p, requested, !!state.workspace));
  // In a comparison the same choice can be downgraded for only some recipients.
  const access = effective.includes("agent") ? "agent" : effective.includes("read-only") ? "read-only"
    : effective.length ? "isolated" : requested;
  return modeForRun(access, selectedApproval(state, paneId), isPlanning(state, paneId));
}

export function availableChatModes(state: WorkbenchState, paneId = agentApprovalKey): ChatMode[] {
  const providers = chatProviders(state, paneId);
  const modes: ChatMode[] = ["isolated", "plan"];
  if (!providers.length || providers.some((p) => p.supportedModes?.includes("read-only"))) modes.push("read-only");
  if (!providers.length || providers.some((p) => p.supportedModes?.includes("agent"))) modes.push("agent");
  if (approvalScope(state, paneId)) {
    if (canAcceptEdits(state, paneId)) modes.push("accept-edits");
    modes.push("auto", "allow-all");
  }
  return modes;
}

export function runPolicy(state: WorkbenchState, access: ExecutionMode, paneId?: string) {
  const policy = selectedApproval(state, paneId);
  return access === "agent" && policy !== "ask" ? { approvalPolicy: policy } : {};
}

export function buildWorkbenchSnapshot(state: WorkbenchState): WorkbenchSnapshot {
  const hasWorkspace = Boolean(state.workspace);
  const splits: SplitPresence[] = state.dock.chatPanes.flatMap((pane, index) => {
    const provider = providerForPane(state.providers, pane.config, index);
    if (!provider || pane.config.mode === "terminal") return [];
    return [{
      paneId: pane.id,
      alias: paneAlias(provider, pane.config, index),
      ...(pane.config.role ? { role: pane.config.role } : {}),
      providerId: provider.id,
      providerName: provider.name,
      model: resolveModel(provider, pane.config.model),
      effort: pane.config.effort,
      accessMode: resolveAccessMode(provider, chatAccess(state, pane.id), hasWorkspace),
      busy: isPaneBusy(state, pane),
    }];
  });
  return {
    workspacePath: state.workspace?.path ?? null,
    gitBranch: state.gitBranch,
    activeFilePath: state.dock.filePath,
    selectionPath: state.selection?.path,
    splits,
  };
}

export function keepSessionScope(store: WorkbenchStore) {
  store.subscribe((state, previous) => {
    const switched = previous.uiMode !== state.uiMode || previous.activeConversationId !== state.activeConversationId
      || previous.workspace?.path !== state.workspace?.path || previous.workMode !== state.workMode
      || previous.leadProviderId !== state.leadProviderId
      || (previous.providers !== state.providers && resolveLeadProvider(previous.providers, previous.leadProviderId)?.id
        !== resolveLeadProvider(state.providers, state.leadProviderId)?.id);
    const stale = Object.keys(state.approvals).filter((key) =>
      (switched && key === agentApprovalKey) || isPlanning(state, key) || state.approvals[key].scope !== approvalScope(state, key));
    const stalePlans = Object.keys(state.panePlans).filter((key) => !isPlanning(state, key));
    if (!stale.length && !stalePlans.length && !(switched && (state.cliAgent || state.planMode))) return;
    const approvals = { ...state.approvals };
    for (const key of stale) delete approvals[key];
    const panePlans = { ...state.panePlans };
    for (const key of stalePlans) delete panePlans[key];
    store.setState({ approvals, panePlans, ...(switched && { cliAgent: undefined, planMode: false }) });
  });
}
