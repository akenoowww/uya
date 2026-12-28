import { createStore } from "zustand/vanilla";
import type {
  ApprovalPolicy, ArenaSummary, CheckpointSummary, ConversationSummary, EditorSelection, EffortLevel, ExecutionMode,
  GitFileChange, MissionPlan, NativeCatalog, ProjectRuleFile, Provider, RenderedPrompt, RoutingMode, RoutingRule,
  RpcCall, RunDetail, RunSummary, TextContext, VerifyPreset, VerifyRun, WorkspaceInfo,
} from "@ide/protocol";
import { pendingInputsFor } from "./approvals";
import { browserOnly, type Bridge } from "./bridge";
import type { DiffTarget } from "./DiffEditorPanel";
import type { EditorDrafts } from "./editorDrafts";
import type { EditorTab } from "./editorTabs";
import type { ComposerFileAttachment, ComposerMediaAttachment } from "./fileAttachments";
import { pendingApprovalsForRun } from "./runEvents";

export type WorkbenchToastTone = "info" | "success" | "warning" | "error";

export interface WorkbenchToast {
  id: string;
  message: string;
  tone: WorkbenchToastTone;
  createdAt: number;
}

export interface QueuedPrompt {
  id: string;
  text: string;
  createdAt: number;
}

export type ThreadAttentionState = "approval" | "running" | "error" | "idle";

export const AGENT_SIDEBAR_MIN_WIDTH = 190;
export const AGENT_SIDEBAR_MAX_WIDTH = 380;
export const AGENT_SIDEBAR_DEFAULT_WIDTH = 236;
const AGENT_SIDEBAR_WIDTH_KEY = "uya:agent-sidebar-width:v1";
const PINNED_CONVERSATIONS_KEY = "uya:pinned-conversations:v1";

export function clampAgentSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return AGENT_SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.max(AGENT_SIDEBAR_MIN_WIDTH, Math.min(AGENT_SIDEBAR_MAX_WIDTH, width)));
}

export function loadAgentSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(AGENT_SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= AGENT_SIDEBAR_MIN_WIDTH && raw <= AGENT_SIDEBAR_MAX_WIDTH) {
      return Math.round(raw);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return AGENT_SIDEBAR_DEFAULT_WIDTH;
}

export function saveAgentSidebarWidth(width: number): void {
  try {
    localStorage.setItem(AGENT_SIDEBAR_WIDTH_KEY, String(clampAgentSidebarWidth(width)));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function loadPinnedConversations(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_CONVERSATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0))];
  } catch {
    return [];
  }
}

export function savePinnedConversations(keys: readonly string[]): void {
  try {
    localStorage.setItem(PINNED_CONVERSATIONS_KEY, JSON.stringify([...new Set(keys)]));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function togglePinnedKey(pinned: readonly string[], key: string): string[] {
  return pinned.includes(key)
    ? pinned.filter((item) => item !== key)
    : [...pinned, key];
}

export function enqueuePromptInMap(
  map: Readonly<Record<string, QueuedPrompt[]>>,
  key: string,
  text: string,
  id?: string,
  createdAt = Date.now(),
): { nextMap: Record<string, QueuedPrompt[]>; item: QueuedPrompt | null } {
  const trimmed = text.trim();
  if (!trimmed) return { nextMap: { ...map }, item: null };
  const item: QueuedPrompt = {
    id: id ?? crypto.randomUUID(),
    text: trimmed,
    createdAt,
  };
  const existing = map[key] ?? [];
  return {
    nextMap: { ...map, [key]: [...existing, item] },
    item,
  };
}

export function removeQueuedPromptInMap(
  map: Readonly<Record<string, QueuedPrompt[]>>,
  key: string,
  id: string,
): Record<string, QueuedPrompt[]> {
  const existing = map[key];
  if (!existing?.length) return { ...map };
  const filtered = existing.filter((item) => item.id !== id);
  const next = { ...map };
  if (filtered.length > 0) next[key] = filtered;
  else delete next[key];
  return next;
}

export function updateQueuedPromptInMap(
  map: Readonly<Record<string, QueuedPrompt[]>>,
  key: string,
  id: string,
  text: string,
): Record<string, QueuedPrompt[]> {
  const trimmed = text.trim();
  if (!trimmed) return removeQueuedPromptInMap(map, key, id);
  const existing = map[key];
  if (!existing?.length) return { ...map };
  return {
    ...map,
    [key]: existing.map((item) => (item.id === id ? { ...item, text: trimmed } : item)),
  };
}

export function popLastQueuedPromptInMap(
  map: Readonly<Record<string, QueuedPrompt[]>>,
  key: string,
): { nextMap: Record<string, QueuedPrompt[]>; popped: QueuedPrompt | null } {
  const existing = map[key];
  if (!existing?.length) return { nextMap: { ...map }, popped: null };
  const popped = existing[existing.length - 1] ?? null;
  const rest = existing.slice(0, -1);
  const nextMap = { ...map };
  if (rest.length > 0) nextMap[key] = rest;
  else delete nextMap[key];
  return { nextMap, popped };
}

export function shiftQueuedPromptInMap(
  map: Readonly<Record<string, QueuedPrompt[]>>,
  key: string,
): { nextMap: Record<string, QueuedPrompt[]>; shifted: QueuedPrompt | null } {
  const existing = map[key];
  if (!existing?.length) return { nextMap: { ...map }, shifted: null };
  const [shifted, ...rest] = existing;
  const nextMap = { ...map };
  if (rest.length > 0) nextMap[key] = rest;
  else delete nextMap[key];
  return { nextMap, shifted: shifted ?? null };
}

const ACCESS_MODE_CYCLE: readonly ExecutionMode[] = ["agent", "read-only", "isolated"];

export function nextAccessMode(
  current: ExecutionMode,
  supported?: readonly ExecutionMode[],
): ExecutionMode {
  const allowed = supported?.length
    ? ACCESS_MODE_CYCLE.filter((mode) => supported.includes(mode))
    : ACCESS_MODE_CYCLE;
  const cycle = allowed.length > 0 ? allowed : (["isolated"] as const);
  const index = cycle.indexOf(current);
  return cycle[(index + 1) % cycle.length] ?? cycle[0];
}

export function computeThreadAttentionState(
  conv: Pick<ConversationSummary, "lastRunAt" | "lastStatus">,
  loadedDetails: readonly RunDetail[],
): ThreadAttentionState {
  if (loadedDetails.length > 0) {
    const latestLoaded = loadedDetails.reduce(
      (latest, item) => (item.run.startedAt >= latest.run.startedAt ? item : latest),
      loadedDetails[0],
    );
    const hasPendingApproval = loadedDetails.some(
      (detail) => detail.run.status === "running"
        && (pendingApprovalsForRun(detail.events, detail.run.status).length > 0 || pendingInputsFor(detail).length > 0),
    );
    if (hasPendingApproval) return "approval";
    if (latestLoaded.run.startedAt >= conv.lastRunAt) {
      if (loadedDetails.some((detail) => detail.run.status === "running")) return "running";
      if (latestLoaded.run.status === "failed") return "error";
      return "idle";
    }
  }
  if (conv.lastStatus === "running") return "running";
  if (conv.lastStatus === "failed") return "error";
  return "idle";
}

export interface RunMediaPreview {
  name: string;
  mimeType: string;
  previewUrl: string;
}

/** Only the text of an unsent message is kept, and only in this window. */
export interface AgentDraft {
  id: string;
  workspacePath: string | null;
  text: string;
  updatedAt: number;
}

/** Only kept in memory. A follow-up owns its attachments independently of the next draft. */
export type FollowUpDraft = Pick<WorkbenchState, "composer" | "template" | "contextPaths" | "contextSizes"
  | "attachments" | "mediaAttachments" | "fileAttachments" | "selection">;
export interface FollowUpQueue {
  afterId: string;
  scope: string;
  items: Array<{ id: string; draft: FollowUpDraft }>;
  paused?: string;
  sending?: boolean;
}

export type WorkMode = "team" | "race" | "single";
export const COMPACT_TERMINAL_QUERY = "(max-width: 1040px)";
export const NARROW_WINDOW = "(max-width: 720px)";
export type UiLayoutMode = "agent" | "classic";
export type RightPanelView = "overview" | "files" | "subagents" | "subagent" | "diff" | "file" | "git" | "search";

export interface OpenSubagentTab {
  id: string;
  title: string;
  providerId?: string;
}

const TEAM_PREFS_KEY = "uya:agent-prefs:v1";

interface AccessPreferences {
  legacyDefault?: ExecutionMode;
  byWorkspace: Record<string, ExecutionMode | "auto">;
}

function isExecutionMode(value: unknown): value is ExecutionMode {
  return value === "isolated" || value === "read-only" || value === "agent";
}

export function workspacePermission(preferences: AccessPreferences, path: string | null) {
  const saved = preferences.byWorkspace[path ?? ""] ?? preferences.legacyDefault;
  return {
    permissionMode: isExecutionMode(saved) ? saved : "agent" as const,
    permissionModeExplicit: isExecutionMode(saved),
  };
}

interface PersistedAgentPrefs {
  uiMode?: UiLayoutMode;
  workMode?: WorkMode;
  leadProviderId?: string | null;
  leadModel?: string;
  leadEffort?: EffortLevel;
  teamProviderIds?: string[];
  raceProviderIds?: string[];
  raceModels?: Record<string, string>;
  permissionMode?: ExecutionMode;
  workspacePermissions?: AccessPreferences["byWorkspace"];
  rightPanelOpen?: boolean;
}

function loadAgentPrefs(): PersistedAgentPrefs {
  if (browserOnly) return {};
  try {
    const raw = localStorage.getItem(TEAM_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedAgentPrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveAgentPrefs(prefs: PersistedAgentPrefs): void {
  if (browserOnly) return;
  try {
    localStorage.setItem(TEAM_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function createInitialConversationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface PaneConfig {
  conversationId?: string;
  providerId?: string;
  model?: string;
  effort?: EffortLevel;
  accessMode?: ExecutionMode;
  mode?: "structured" | "terminal";
  alias?: string;
  role?: string;
}

export interface ChatPane {
  id: string;
  config: PaneConfig;
}

export interface DockSnapshot {
  chatPanes: ChatPane[];
  activePaneId?: string;
  lastChatPaneId?: string;
  editorId?: string;
  filePath?: string;
  hasTerminalTool?: boolean;
}

export type SidebarView = "explorer" | "search" | "git" | "history" | null;

export const MAX_CONTEXT_BYTES = 256 * 1024;

export interface WorkspaceTerminalSession {
  id: string;
  title: string;
  cwd: string | null;
  program?: string;
  args?: string[];
}

export interface WorkbenchState {
  studioPage: import("./studio/navigation").StudioPage | null;
  studioDirty: boolean;
  topModalCount: number;
  promptDirty: boolean;
  dirtyPatches: Map<string, DiffTarget>;
  pendingPatches: Set<string>;
  historyRunId: string | null;
  taskSeed: { workspacePath: string; text: string } | null;
  promptLibraryOpen: boolean;
  agentDrafts: Record<string, AgentDraft>;
  followUps: Record<string, FollowUpQueue>;
  bridge: Bridge | null;
  connectionError: string;
  connectionAttempt: number;
  providers: Provider[];
  providersReady: boolean;
  rules: RoutingRule[];
  workspace: WorkspaceInfo | null;
  recentWorkspaces: string[];
  gitBranch: string | null;
  gitChangeCount: number;
  gitChanges: GitFileChange[];
  projectRules: ProjectRuleFile[];
  projectMemoryShared: boolean;
  includeProjectRules: boolean;
  includeWorkspaceMap: boolean;
  checkpoints: CheckpointSummary[];
  verifyPresets: VerifyPreset[];
  activeVerify: VerifyRun | null;
  arenaEnabled: boolean;
  activeArena: ArenaSummary | null;
  synapseEnabled: boolean;
  missionsById: Record<string, MissionPlan>;
  pendingTerminalCommand: { command: string; nonce: number } | null;
  searchQuerySeed: { query: string; nonce: number } | null;
  editorDrafts: EditorDrafts;
  choosingProject: boolean;
  refreshKey: number;
  dock: DockSnapshot;
  sidebar: SidebarView;
  history: RunSummary[];
  conversations: ConversationSummary[];
  allConversations: ConversationSummary[];
  details: Record<string, RunDetail>;
  paneRuns: Record<string, string[]>;
  paneDrafts: Record<string, string>;
  panePromptHistory: Record<string, string[]>;
  composer: string;
  template: RenderedPrompt | null;
  broadcast: boolean;
  broadcastCollapsed: boolean;
  broadcastTargets: string[];
  lastBroadcastGroupId: string | null;
  lastBroadcastRunIds: string[];
  routing: RoutingMode;
  tags: string;
  fallbackIds: string[];
  contextPaths: string[];
  contextSizes: Record<string, number>;
  attachments: TextContext[];
  mediaAttachments: ComposerMediaAttachment[];
  fileAttachments: ComposerFileAttachment[];
  runMediaPreviews: Record<string, RunMediaPreview[]>;
  agentPromptHistory: string[];
  selection: EditorSelection | null;
  submitting: boolean;
  submittingPanes: string[];
  error: string;
  // Redesigned Agent Workbench state
  uiMode: UiLayoutMode;
  workMode: WorkMode;
  activeConversationId: string;
  leadProviderId: string | null;
  leadModel?: string;
  leadEffort?: EffortLevel;
  teamProviderIds: string[];
  raceProviderIds: string[];
  raceModels: Record<string, string>;
  raceRunIds: string[];
  raceReviewId: string | null;
  permissionMode: ExecutionMode;
  permissionModeExplicit: boolean;
  /** In-memory only, never part of saved layout or workspace preferences. */
  approvals: Record<string, { policy: ApprovalPolicy; scope: string }>;
  panePlans: Record<string, string>;
  agentPanel?: "commands" | "skills" | "agents" | "sessions" | "compact" | "context";
  planMode: boolean;
  cliAgent?: string;
  cliCatalog?: { workspace: string; providerId: string; value: NativeCatalog };
  accessPreferences: AccessPreferences;
  leftSidebarOpen: boolean;
  mobileSidebarOpen: boolean;
  chatSearchRequested?: boolean;
  rightPanelOpen: boolean;
  rightPanelPreference?: boolean;
  rightPanelView: RightPanelView;
  rightPanelWide: boolean;
  inspectorFilePath: string | null;
  editorTabs: EditorTab[];
  inspectorFileLine?: number;
  inspectorFileNonce: number;
  inspectorDiffTarget: DiffTarget | null;
  openSubagentTabs: OpenSubagentTab[];
  activeSubagentTabId: string | null;
  terminalOpen: boolean;
  terminalSessions: WorkspaceTerminalSession[];
  activeTerminalSessionId: string | null;
  highlightedCallId: string | null;
  toasts: WorkbenchToast[];
  promptQueue: Record<string, QueuedPrompt[]>;
  agentSidebarWidth: number;
  pinnedConversations: string[];
}

export function createWorkbenchStore() {
  const prefs = loadAgentPrefs();
  const rightPanelPreference = typeof prefs.rightPanelOpen === "boolean" ? prefs.rightPanelOpen : undefined;
  const accessPreferences: AccessPreferences = {
    legacyDefault: isExecutionMode(prefs.permissionMode) ? prefs.permissionMode : undefined,
    byWorkspace: {},
  };
  if (prefs.workspacePermissions && typeof prefs.workspacePermissions === "object" && !Array.isArray(prefs.workspacePermissions)) {
    for (const [path, value] of Object.entries(prefs.workspacePermissions)) {
      if (value === "auto" || isExecutionMode(value)) accessPreferences.byWorkspace[path] = value;
    }
  }
  return createStore<WorkbenchState>(() => ({
    studioPage: null,
    studioDirty: false,
    topModalCount: 0,
    promptDirty: false,
    dirtyPatches: new Map(),
    pendingPatches: new Set(),
    historyRunId: null,
    taskSeed: null,
    promptLibraryOpen: false,
    agentDrafts: {},
    followUps: {},
    bridge: null,
    connectionError: "",
    connectionAttempt: 0,
    providers: [],
    providersReady: false,
    rules: [],
    workspace: null,
    recentWorkspaces: [],
    gitBranch: null,
    gitChangeCount: 0,
    gitChanges: [],
    projectRules: [],
    projectMemoryShared: false,
    includeProjectRules: true,
    includeWorkspaceMap: true,
    checkpoints: [],
    verifyPresets: [],
    activeVerify: null,
    arenaEnabled: false,
    activeArena: null,
    synapseEnabled: true,
    missionsById: {},
    pendingTerminalCommand: null,
    searchQuerySeed: null,
    editorDrafts: new Map(),
    choosingProject: false,
    refreshKey: 0,
    dock: { chatPanes: [] },
    sidebar: "explorer",
    history: [],
    conversations: [],
    allConversations: [],
    details: {},
    paneRuns: {},
    paneDrafts: {},
    panePromptHistory: {},
    composer: "",
    template: null,
    broadcast: true,
    broadcastCollapsed: true,
    broadcastTargets: [],
    lastBroadcastGroupId: null,
    lastBroadcastRunIds: [],
    routing: "manual",
    tags: "",
    fallbackIds: [],
    contextPaths: [],
    contextSizes: {},
    attachments: [],
    mediaAttachments: [],
    fileAttachments: [],
    runMediaPreviews: {},
    agentPromptHistory: [],
    selection: null,
    submitting: false,
    submittingPanes: [],
    error: "",
    uiMode: browserOnly ? "agent" : prefs.uiMode ?? "agent",
    workMode: prefs.workMode === "single" || prefs.workMode === "race" ? prefs.workMode : "team",
    activeConversationId: createInitialConversationId(),
    leadProviderId: prefs.leadProviderId ?? null,
    leadModel: prefs.leadModel,
    leadEffort: prefs.leadEffort,
    teamProviderIds: prefs.teamProviderIds ?? [],
    raceProviderIds: prefs.raceProviderIds ?? [],
    raceModels: prefs.raceModels ?? {},
    raceRunIds: [],
    raceReviewId: null,
    approvals: {},
    panePlans: {},
    planMode: false,
    accessPreferences,
    ...workspacePermission(accessPreferences, null),
    leftSidebarOpen: true,
    mobileSidebarOpen: false,
    rightPanelOpen: !browserOnly && (rightPanelPreference ?? false),
    rightPanelPreference,
    rightPanelView: "overview",
    rightPanelWide: false,
    inspectorFilePath: null,
    editorTabs: [],
    inspectorFileLine: undefined,
    inspectorFileNonce: 0,
    inspectorDiffTarget: null,
    openSubagentTabs: [],
    activeSubagentTabId: null,
    terminalOpen: false,
    terminalSessions: [],
    activeTerminalSessionId: null,
    highlightedCallId: null,
    toasts: [],
    promptQueue: {},
    agentSidebarWidth: loadAgentSidebarWidth(),
    pinnedConversations: loadPinnedConversations(),
  }));
}

export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>;

export const unavailable: RpcCall = async () => { throw new Error("The local runtime is disconnected."); };

export function workspaceLabel(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

/**
 * Pure data-driven sidebar ordering (Antigravity / Codex pattern, zero localStorage):
 * orders projects by most recent conversation activity (`lastRunAt`), breaking ties
 * alphabetically by folder name. Clicking or switching a folder never reorders the list.
 */
export function sortSidebarProjects(
  paths: Iterable<string | null | undefined>,
  latestActivityByPath: ReadonlyMap<string, number>,
): string[] {
  const unique = new Set<string>();
  for (const path of paths) {
    if (path) unique.add(path);
  }
  return [...unique].sort((a, b) => {
    const activityDiff = (latestActivityByPath.get(b) ?? 0) - (latestActivityByPath.get(a) ?? 0);
    if (activityDiff !== 0) return activityDiff;
    return workspaceLabel(a).localeCompare(workspaceLabel(b), undefined, { sensitivity: "base" }) || a.localeCompare(b);
  });
}

export const SIDEBAR_CHAT_LIMIT = 6;

export function visibleSidebarChats<T extends { id: string }>(threads: T[], expanded: boolean, activeId?: string) {
  if (expanded || threads.length <= SIDEBAR_CHAT_LIMIT) return threads;
  const recent = threads.slice(0, SIDEBAR_CHAT_LIMIT);
  const active = activeId && threads.find((thread) => thread.id === activeId);
  if (active && !recent.includes(active)) recent[recent.length - 1] = active;
  return recent;
}

export function isSubagentConversation(conv: { id: string }): boolean {
  return conv.id.startsWith("sub_");
}

export function subagentConversationPrefix(conversationId: string | undefined): string | null {
  if (!conversationId) return null;
  const sanitized = conversationId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
  return sanitized ? `sub_${sanitized}_` : null;
}

export function isSubagentRunForConversation(
  run: { workspacePath?: string | null; conversationId?: string },
  activeWorkspacePath: string | null,
  activeConversationId: string | undefined,
): boolean {
  if (!activeConversationId) return false;
  if ((run.workspacePath ?? null) !== activeWorkspacePath) return false;
  if (run.conversationId === activeConversationId) return true;
  const prefix = subagentConversationPrefix(activeConversationId);
  return Boolean(prefix && run.conversationId?.startsWith(prefix));
}

export function conversationKey(root: string | null, id: string | undefined) {
  return JSON.stringify([root, id]);
}

export function draftTitle(text: string) {
  const firstLine = text.trimStart().slice(0, 180).split(/\r?\n/, 1)[0].trim();
  return firstLine.replace(/^#{1,6}\s+/, "") || "Новый черновик";
}

// Keep the active message in composer, never in two places. Folder-scoped files,
// selected code, terminal output and media must be attached again explicitly.
export function switchAgentDraft(state: WorkbenchState, root: string | null, id: string) {
  const workspacePath = state.workspace?.path ?? null;
  const agentDrafts = { ...state.agentDrafts };
  const currentKey = conversationKey(workspacePath, state.activeConversationId);
  const nextKey = conversationKey(root, id);
  if (state.uiMode === "agent" && state.composer.trim()) {
    agentDrafts[currentKey] = {
      id: state.activeConversationId, workspacePath, text: state.composer, updatedAt: Date.now(),
    };
  }
  const composer = state.uiMode === "agent" ? agentDrafts[nextKey]?.text ?? "" : "";
  if (state.uiMode === "agent") delete agentDrafts[nextKey];
  return { activeConversationId: id, agentDrafts, composer };
}

export function providerForPane(providers: Provider[], config: PaneConfig, index: number) {
  if (config.providerId) return providers.find((provider) => provider.id === config.providerId && provider.available);
  const available = providers.filter((provider) => provider.available);
  const structured = available.filter((provider) => provider.structured);
  const choices = structured.length ? structured : available;
  return choices.length ? choices[Math.max(0, index) % choices.length] : undefined;
}

export function resolveModel(provider: Provider | undefined, configuredModel: string | undefined): string | undefined {
  if (!provider) return undefined;
  const trimmed = configuredModel?.trim() || undefined;
  if (trimmed && trimmed === provider.unlistedConfiguredModel) return undefined;
  if (provider.kind === "runtime") {
    return trimmed && provider.models?.includes(trimmed) ? trimmed : provider.models?.[0];
  }
  return trimmed;
}

export function resolveAccessMode(
  provider: Provider | undefined,
  configuredMode: ExecutionMode | undefined,
  hasWorkspace = true,
): ExecutionMode {
  const supported = provider?.supportedModes ?? ["isolated"];
  if (configuredMode) {
    if (supported.includes(configuredMode)) return configuredMode;
    // Never escalate permissions beyond what the user requested.
    if (configuredMode === "agent" && supported.includes("read-only")) return "read-only";
    return "isolated";
  }
  if (!hasWorkspace) return "isolated";
  if (supported.includes("agent")) return "agent";
  if (supported.includes("read-only")) return "read-only";
  return "isolated";
}

export function shortModelName(model: string | undefined): string {
  if (!model) return "";
  return model.includes("/") ? model.split("/").at(-1) ?? model : model;
}

export { formatDurationCompact, formatRelativeAge } from "./formatters";

export interface KeyboardLikeEvent {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

export function isImeComposing(event: KeyboardLikeEvent): boolean {
  return Boolean(
    event.isComposing
    || event.nativeEvent?.isComposing
    || event.keyCode === 229
    || event.nativeEvent?.keyCode === 229,
  );
}

export function paneAlias(provider: Provider | undefined, config: PaneConfig, index: number): string {
  const custom = config.alias?.trim();
  if (custom) return custom;
  return provider ? `${provider.id}-${index + 1}` : `split-${index + 1}`;
}

export function paneDisplayTitle(provider: Provider | undefined, config: PaneConfig, index: number): string {
  if (!provider) return `Split ${index + 1}`;
  const model = resolveModel(provider, config.model);
  if (config.mode === "terminal") return `${provider.name} (TUI)`;
  return model ? `${provider.name} · ${shortModelName(model)}` : provider.name;
}

export function activeChatPane(dock: DockSnapshot): ChatPane | undefined {
  return dock.chatPanes.find((pane) => pane.id === dock.activePaneId)
    ?? dock.chatPanes.find((pane) => pane.id === dock.lastChatPaneId)
    ?? dock.chatPanes[0];
}

export function routingTargets(
  providers: Provider[],
  dock: DockSnapshot,
  broadcast: boolean,
  broadcastTargets: readonly string[] = [],
) {
  const targets = dock.chatPanes.flatMap((pane, index) => {
    const provider = providerForPane(providers, pane.config, index);
    return provider?.structured && pane.config.mode !== "terminal" ? [{ ...pane, provider, index }] : [];
  });
  const currentChat = activeChatPane(dock);
  const selected = currentChat ? targets.find((pane) => pane.id === currentChat.id) ?? targets[0] : targets[0];
  const useBroadcast = broadcast && targets.length > 1;
  const selectedSubset = broadcastTargets.length
    ? targets.filter((pane) => broadcastTargets.includes(pane.id))
    : targets;
  const destinations = useBroadcast
    ? (selectedSubset.length ? selectedSubset : targets)
    : selected ? [selected] : [];
  return { targets, currentChat, selected, destinations, useBroadcast };
}

export function isPaneBusy(state: WorkbenchState, pane: ChatPane): boolean {
  if (state.submittingPanes.includes(pane.id)) return true;
  const root = state.workspace?.path ?? null;
  return (state.paneRuns[conversationKey(root, pane.config.conversationId)] ?? [])
    .some((id) => state.details[id]?.run.status === "running");
}

export function hasBusyDestination(state: WorkbenchState, destinations: ChatPane[]) {
  return destinations.some((pane) => isPaneBusy(state, pane));
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function estimateContextBudget(state: Pick<
  WorkbenchState,
  "contextPaths" | "contextSizes" | "attachments" | "selection" | "projectRules" | "includeProjectRules"
>) {
  let bytes = 0;
  for (const path of state.contextPaths) {
    bytes += state.contextSizes[path] ?? 0;
  }
  for (const attachment of state.attachments) {
    bytes += utf8Bytes(attachment.text);
  }
  if (state.selection) {
    bytes += utf8Bytes(state.selection.text);
  }
  if (state.includeProjectRules) {
    for (const rule of state.projectRules) {
      bytes += rule.bytes;
    }
  }
  return {
    bytes,
    approxTokens: Math.max(0, Math.round(bytes / 4)),
    limitBytes: MAX_CONTEXT_BYTES,
    ratio: bytes / MAX_CONTEXT_BYTES,
  };
}

const LEAD_PRIORITY = ["claude", "codex", "antigravity", "gemini", "opencode"];

export function resolveLeadProvider(providers: readonly Provider[], leadProviderId: string | null | undefined): Provider | undefined {
  const structured = providers.filter((provider) => provider.available && provider.structured);
  if (leadProviderId) return structured.find((provider) => provider.id === leadProviderId);
  for (const id of LEAD_PRIORITY) {
    const match = structured.find((provider) => provider.id === id);
    if (match) return match;
  }
  return structured[0];
}

export function resolveTeamProviders(providers: readonly Provider[], teamProviderIds: readonly string[]): Provider[] {
  const structured = providers.filter((provider) => provider.available && provider.structured);
  if (!teamProviderIds.length) return structured;
  const selected = structured.filter((provider) => teamProviderIds.includes(provider.id));
  return selected.length ? selected : structured;
}

export function raceModelAvailable(provider: Provider, model: string | undefined): boolean {
  return !model || (provider.models?.includes(model) === true && resolveModel(provider, model) === model);
}

export function resolveRaceProviders(providers: readonly Provider[], raceProviderIds: readonly string[]): Provider[] {
  const structured = providers.filter((provider) => provider.available && provider.structured);
  if (raceProviderIds.length) {
    // Never substitute another provider for an explicitly selected recipient.
    return [...new Set(raceProviderIds)].slice(0, 4)
      .map((id) => structured.find((provider) => provider.id === id))
      .filter((provider): provider is Provider => Boolean(provider));
  }
  return structured.slice(0, Math.min(3, structured.length));
}
export function providerDefaultRole(providerId: string, isLead: boolean): string {
  if (isLead) return "Оркестратор";
  switch (providerId) {
    case "codex": return "Код и тесты";
    case "claude": return "Архитектура";
    case "antigravity": return "Аудит и UI";
    case "gemini":
    case "gemini-api": return "Анализ и поиск";
    case "opencode": return "Разработка";
    default: return "Специалист";
  }
}
