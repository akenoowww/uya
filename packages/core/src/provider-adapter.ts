import type {
  AgentAnswers, AgentQuestion, AgentUpdate, ApprovalDecision, ApprovalOption, ApprovalPolicy, ConversationMessage, EffortLevel, ExecutionMode, FileAttachment, MediaAttachment, Provider,
  RunSummary, ToolKind, ToolMeta,
} from "@ide/protocol";

export const effortLevels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly EffortLevel[];
export const executionModes = ["isolated", "read-only", "agent"] as const satisfies readonly ExecutionMode[];

export function normalizeEffortLevel(value: unknown): EffortLevel | undefined {
  return effortLevels.find((level) => level === value);
}

export function normalizeExecutionMode(value: unknown): ExecutionMode | undefined {
  return executionModes.find((mode) => mode === value);
}

export interface Usage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  model?: string;
  providerSessionId?: string;
}

/** Full contents from a completed provider edit. Never persisted in the event stream. */
export interface ReportedEdit {
  path: string;
  before?: string | null;
  after?: string | null;
}

export interface AdapterOutput {
  edited?(edit: ReportedEdit): void;
  setSteering?(send: ((text: string) => void) | undefined, restart?: boolean): void;
  /** The process can now execute the request, even if its next reply is lost. */
  submitted?(): void;
  /** Progress without a new journal entry, e.g. a throttled stdout chunk. */
  activity?(): void;
  update?(event: AgentUpdate): void;
  emit(type: "text" | "thinking" | "tool", text: string, meta?: ToolMeta): void;
  raw(line: string): void;
}

export interface AdapterApprovalPrompt {
  /** Broader than a one-off tool call, e.g. enabling network for a whole turn. */
  manualOnly?: boolean;
  toolName: string;
  toolKind: ToolKind;
  title: string;
  detail?: string;
  path?: string;
  command?: string;
  options: ApprovalOption[];
}

export interface McpStdioServerSpec {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface AdapterRequest {
  provider: Provider;
  prompt: string;
  model?: string;
  effort?: EffortLevel;
  accessMode?: ExecutionMode;
  approvalPolicy?: ApprovalPolicy;
  cliAgent?: string;
  planMode?: boolean;
  nativeCommand?: { name: string; original: string };
  workspacePath?: string;
  workingDirectory?: string;
  conversationKey?: string;
  providerSessionId?: string;
  mcpServers?: readonly McpStdioServerSpec[];
  requestApproval?: (prompt: AdapterApprovalPrompt, signal?: AbortSignal) => Promise<ApprovalDecision>;
  requestInput?: (questions: AgentQuestion[], signal?: AbortSignal) => Promise<AgentAnswers>;
  signal: AbortSignal;
  output: AdapterOutput;
  messages?: readonly ConversationMessage[];
  mediaAttachments?: readonly MediaAttachment[];
  fileAttachments?: readonly FileAttachment[];
}

export interface ProviderAdapter {
  readonly id: string;
  discover(refresh?: boolean): Promise<Provider> | Provider;
  run?(request: AdapterRequest): Promise<Usage>;
  closeSession?(conversationKey: string): Promise<void> | void;
  shutdown?(): Promise<void> | void;
}

export class AdapterError extends Error {
  constructor(message: string, readonly exitCode?: number, readonly errorCode?: RunSummary["errorCode"]) {
    super(message);
    this.name = "AdapterError";
  }
}
