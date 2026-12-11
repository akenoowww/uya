export type TaskColumn = "todo" | "doing" | "review" | "done";
export type TaskPhase = "plan" | "execute" | "review" | "verify" | "repair";

export interface TaskWorkflow {
  providerId?: string;
  model?: string;
  reviewerId?: string;
  reviewerModel?: string;
  plan: boolean;
  mode: "read-only" | "agent" | "review";
  verifyCommand?: string;
  maxRepairs: number;
  minutes: number;
  budgetUsd?: number;
}

export interface TaskTemplate {
  id: string;
  name: string;
  workflow: TaskWorkflow;
}

export interface TaskDraft {
  title: string;
  description: string;
  dependsOn: string[];
  workflow: TaskWorkflow;
  arena?: { arenaId: string; arenaSlotId: string };
}

export interface TaskStep {
  phase: TaskPhase;
  status: "running" | "passed" | "failed" | "cancelled";
  startedAt: number;
  finishedAt?: number;
  runId?: string;
  providerId?: string;
  verifyId?: string;
  summary?: string;
  estimatedCostUsd?: number;
}

export interface BoardTask extends TaskDraft {
  id: string;
  revision: number;
  column: TaskColumn;
  updatedAt: number;
  steps: TaskStep[];
  outcome?: "running" | "ready" | "changes" | "failed" | "cancelled";
  message?: string;
}

export interface TaskBoardSnapshot {
  revision: number;
  tasks: BoardTask[];
  templates: TaskTemplate[];
}

type Project = { workspacePath: string };
type Version = { id: string; revision: number };
type TaskRef = Project & Version;

export interface TaskRpc {
  "tasks.list": [Project, TaskBoardSnapshot];
  "tasks.save": [Project & { task: TaskDraft; previous?: Version }, BoardTask];
  "tasks.move": [TaskRef & { column: TaskColumn }, BoardTask];
  "tasks.delete": [TaskRef, null];
  "tasks.start": [TaskRef & { approved: true }, BoardTask];
  "tasks.cancel": [Project & { id: string }, null];
  "tasks.saveTemplate": [Project & Omit<TaskTemplate, "id">, TaskTemplate];
  "tasks.deleteTemplate": [Project & { id: string }, null];
}
