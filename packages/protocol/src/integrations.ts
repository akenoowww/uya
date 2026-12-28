import type { CapabilityPack } from "./index";

export interface GitHubRepo {
  repo: string | null;
  ghAvailable: boolean;
}

export type GitHubFeed = "issues" | "pulls" | "actions";

export interface GitHubItem {
  id: number;
  title: string;
  author?: string;
  branch?: string;
  updatedAt?: string;
  status?: string;
}

export interface GitHubComment {
  author: string;
  body: string;
  createdAt?: string;
}

export interface GitHubStatusCheck {
  name: string;
  status: string;
  conclusion?: string;
}

export interface GitHubItemDetail {
  kind: "issue" | "pull";
  number: number;
  title: string;
  body: string;
  author?: string;
  state: string;
  url?: string;
  labels: string[];
  comments: GitHubComment[];
  headRefName?: string;
  baseRefName?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  checks?: GitHubStatusCheck[];
  diff?: string;
  diffTruncated?: boolean;
}

export interface GitHubRunLog {
  runId: number;
  log: string;
  truncated: boolean;
}

export interface GitHubCheckoutResult {
  number: number;
  branch?: string;
}

export interface GitHubCreatePrResult {
  url: string;
  number?: number;
}

export interface CliQuotaItem {
  label: string;
  remainingPct?: number;
  resetAt?: string;
  detail?: string;
}

export type CliAuthStatus =
  | "authenticated"
  | "unauthenticated"
  | "limited"
  | "unknown"
  | "not_installed";

export interface CliDoctorEntry {
  id: string;
  name: string;
  installed: boolean;
  command?: string;
  version?: string;
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
  loginCommand?: string[];
  quotas?: CliQuotaItem[];
  latencyMs?: number;
}

export interface CliDoctorReport {
  checkedAt: number;
  entries: CliDoctorEntry[];
}

export interface DiagnosticCheck {
  group: "environment" | "project" | "connections";
  status: "ok" | "info" | "warning" | "error";
  label: string;
  detail: string;
  action?: "providers" | "capabilities" | "git" | "terminal" | "project";
}

export interface DiagnosticReport {
  checks: DiagnosticCheck[];
  checkedAt: number;
}

type ExtensionRequest = { manifest: string; workspacePath?: string };

export interface IntegrationsRpc {
  "github.repo": [{ workspacePath: string }, GitHubRepo];
  "github.list": [{
    workspacePath: string;
    repo: string;
    feed: GitHubFeed;
    access: "public" | "gh";
  }, GitHubItem[]];
  "github.itemDetail": [{
    workspacePath: string;
    kind: "issue" | "pull";
    number: number;
    includeDiff?: boolean;
  }, GitHubItemDetail];
  "github.runLog": [{
    workspacePath: string;
    runId: number;
  }, GitHubRunLog];
  "github.checkoutPr": [{
    workspacePath: string;
    number: number;
  }, GitHubCheckoutResult];
  "github.createPr": [{
    workspacePath: string;
    title: string;
    body: string;
    base?: string;
    draft?: boolean;
  }, GitHubCreatePrResult];
  "diagnostics.check": [{ workspacePath?: string; refreshProviders?: boolean }, DiagnosticReport];
  "diagnostics.cliDoctor": [{ ids?: string[] }, CliDoctorReport];
  "extensions.catalog": [Record<string, never>, CapabilityPack[]];
  "extensions.inspect": [ExtensionRequest, CapabilityPack];
  "extensions.install": [ExtensionRequest, CapabilityPack];
}
