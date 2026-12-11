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
  "diagnostics.check": [{ workspacePath?: string; refreshProviders?: boolean }, DiagnosticReport];
  "extensions.catalog": [Record<string, never>, CapabilityPack[]];
  "extensions.inspect": [ExtensionRequest, CapabilityPack];
  "extensions.install": [ExtensionRequest, CapabilityPack];
}
