import type { AgentInputRequest, ApprovalRequest, RunStatus, RunSummary } from "./index";

export interface ProjectNotes {
  architecture: string;
  conventions: string;
  pitfalls: string;
  focus: string;
}

export interface ProjectMemory {
  notes: ProjectNotes;
  share: boolean;
  revision: number;
  updatedAt: number | null;
}

export interface AgentActivity {
  id: string;
  conversationId?: string;
  provider: string;
  model?: string;
  prompt: string;
  status: RunStatus;
  startedAt: number;
  finishedAt?: number;
  cost?: number;
  error?: string;
  errorCode?: RunSummary["errorCode"];
  tool?: string;
  approvals: ApprovalRequest[];
  inputs?: AgentInputRequest[];
}

export interface StudioRpc {
  "memory.get": [{ workspacePath: string }, ProjectMemory];
  "memory.save": [{ workspacePath: string } & Omit<ProjectMemory, "updatedAt">, ProjectMemory];
  "studio.activity": [{ workspacePath: string }, AgentActivity[]];
}
