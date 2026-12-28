import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { CapabilityPack } from "@ide/protocol";
import { CapabilityHub } from "./capability-hub";
import { History } from "./history";
import { createIntegrationHandlers } from "./integrations";
import { extensionCatalog, inspectExtension } from "./integrations-extensions";
import { gitHubItems, normalizeGitHubItemDetail, parseCreatedPrUrl, parseGitHubRemote } from "./integrations-github";
import { parseRpcParams, RpcError } from "./validation";

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "uya-integrations-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const history = new History(data);
  cleanup.push(() => history.close());
  const capabilities = new CapabilityHub(data, history);
  let discoveries = 0;
  const handlers = createIntegrationHandlers({
    requireRoot: (requested) => {
      if (requested !== root) throw new RpcError(-32009, "stale workspace");
      return root;
    },
    providers: {
      list: async () => {
        discoveries++;
        return [{ id: "test", available: true, name: "Fixture", kind: "cli", terminal: true, structured: true, command: "redacted-command" }];
      },
    },
    capabilities,
  });
  return { handlers, capabilities, root, discoveries: () => discoveries };
}

describe("GitHub integration", () => {
  test("accepts known GitHub origins only and never returns embedded credentials", () => {
    for (const url of [
      "https://github.com/owner-name/repo.v2.git", "git@github.com:owner-name/repo.v2",
      "ssh://git@github.com/owner-name/repo.v2.git", "https://github.com/owner-name/repo.v2/",
    ]) expect(parseGitHubRemote(url)).toBe("owner-name/repo.v2");
    for (const url of [
      "https://token@github.com/a/b", "https://github.com.evil.test/a/b", "https://github.com/a/..",
      "git@other.test:a/b", "https://github.com/a/b?secret=token", "https://github.com/a/-repo/extra",
    ]) expect(parseGitHubRemote(url)).toBeNull();
    expect(() => parseRpcParams("github.list", { workspacePath: "x", repo: "a/..", access: "public", feed: "issues" })).toThrow();
  });

  test("validates the selected origin, reads only the fixed endpoint and filters PRs from issues", async () => {
    const { root, handlers } = setup();
    execFileSync("git", ["init", "-q", "--template="], { cwd: root });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:owner/name.git"], { cwd: root });
    const urls: string[] = [];
    const request = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      urls.push(String(url));
      return Response.json([
        { number: 1, title: "Issue", body: "not returned", user: { login: "writer" }, html_url: "https://other.test" },
        { number: 2, title: "PR", pull_request: { url: "https://other.test" } },
      ]);
    }, { preconnect: () => undefined }));
    cleanup.push(() => request.mockRestore());
    expect((await handlers["github.repo"]({ workspacePath: root })).repo).toBe("owner/name");
    const query = { workspacePath: root, repo: "owner/name", access: "public", feed: "issues" } as const;
    try {
      await handlers["github.list"]({ ...query, repo: "other/repo" });
      throw new Error("unexpected success");
    } catch (error) {
      expect(error).toBeInstanceOf(RpcError);
    }
    expect(urls).toHaveLength(0);
    const result = await handlers["github.list"](query);
    expect(urls).toEqual(["https://api.github.com/repos/owner/name/issues?state=open&sort=updated&per_page=50"]);
    expect(result).toEqual([{ id: 1, title: "Issue", author: "writer", status: "open" }]);
  });

  test("limits response data and normalizes workflows and drafts", () => {
    const run = { id: 81, display_title: "Build", head_branch: "main", actor: { login: "bot" }, conclusion: "failure" };
    expect(gitHubItems("actions", { workflow_runs: [run, { id: -1 }, null] })).toEqual([
      { id: 81, title: "Build", branch: "main", author: "bot", status: "failure" },
    ]);
    const pulls = gitHubItems("pulls", Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: "Title", draft: true })));
    expect(pulls).toHaveLength(25);
    expect(pulls[0].status).toBe("draft");
    expect(() => gitHubItems("pulls", {})).toThrow(RpcError);
  });

  test("validates expanded github.* and diagnostics.cliDoctor RPC parameters", () => {
    expect(parseRpcParams("github.itemDetail", { workspacePath: "/repo", kind: "pull", number: 42, includeDiff: true }))
      .toEqual({ workspacePath: "/repo", kind: "pull", number: 42, includeDiff: true });
    expect(parseRpcParams("github.runLog", { workspacePath: "/repo", runId: 9999999999 }))
      .toEqual({ workspacePath: "/repo", runId: 9999999999 });
    expect(parseRpcParams("github.checkoutPr", { workspacePath: "/repo", number: 7 }))
      .toEqual({ workspacePath: "/repo", number: 7 });
    expect(parseRpcParams("github.createPr", { workspacePath: "/repo", title: "Fix bug", body: "", base: "main", draft: true }))
      .toEqual({ workspacePath: "/repo", title: "Fix bug", body: "", base: "main", draft: true });
    expect(parseRpcParams("diagnostics.cliDoctor", undefined)).toEqual({});
    expect(parseRpcParams("diagnostics.cliDoctor", { ids: ["agy", "gh"] })).toEqual({ ids: ["agy", "gh"] });

    for (const invalid of [
      () => parseRpcParams("github.itemDetail", { workspacePath: "/repo", kind: "pull", number: 0 }),
      () => parseRpcParams("github.itemDetail", { workspacePath: "/repo", kind: "commit", number: 1 }),
      () => parseRpcParams("github.runLog", { workspacePath: "/repo", runId: -5 }),
      () => parseRpcParams("github.checkoutPr", { workspacePath: "/repo", number: 1.5 }),
      () => parseRpcParams("github.createPr", { workspacePath: "/repo", title: "  ", body: "" }),
      () => parseRpcParams("github.createPr", { workspacePath: "/repo", title: "ok", body: "", base: "-bad" }),
      () => parseRpcParams("github.createPr", { workspacePath: "/repo", title: "ok", body: "bad\0body" }),
      () => parseRpcParams("diagnostics.cliDoctor", { ids: ["../evil"] }),
    ]) {
      expect(invalid).toThrow(expect.objectContaining({ code: -32602 }));
    }
  });

  test("normalizes PR details, rejects untrusted URLs, parses created PR URL, and guards dirty checkoutPr", async () => {
    const detail = normalizeGitHubItemDetail("pull", {
      number: 12,
      title: "Add CLI doctor",
      body: "Details here",
      author: { login: "alice" },
      state: "OPEN",
      url: "https://github.com/owner/repo/pull/12",
      labels: [{ name: "enhancement" }],
      comments: [{ author: { login: "bob" }, body: "LGTM", createdAt: "2026-12-26T00:00:00Z" }],
      headRefName: "feat/doctor",
      baseRefName: "main",
      additions: 120,
      deletions: 10,
      changedFiles: 4,
      statusCheckRollup: [{ name: "CI", status: "COMPLETED", conclusion: "SUCCESS" }],
    }, { text: "diff --git a/a b/a", truncated: false });

    expect(detail).toMatchObject({
      kind: "pull",
      number: 12,
      title: "Add CLI doctor",
      author: "alice",
      url: "https://github.com/owner/repo/pull/12",
      labels: ["enhancement"],
      headRefName: "feat/doctor",
      baseRefName: "main",
      additions: 120,
      deletions: 10,
      changedFiles: 4,
      checks: [{ name: "CI", status: "COMPLETED", conclusion: "SUCCESS" }],
      diff: "diff --git a/a b/a",
      diffTruncated: false,
    });

    const untrustedUrl = normalizeGitHubItemDetail("issue", {
      number: 5,
      title: "Bug",
      url: "https://evil.example/owner/repo/issues/5",
    });
    expect(untrustedUrl.url).toBeUndefined();

    expect(parseCreatedPrUrl("https://github.com/owner/repo/pull/77\n", "owner/repo")).toEqual({
      url: "https://github.com/owner/repo/pull/77",
      number: 77,
    });
    expect(() => parseCreatedPrUrl("not a url", "owner/repo")).toThrow(RpcError);

    const { root, handlers } = setup();
    execFileSync("git", ["init", "-q", "--template="], { cwd: root });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:owner/repo.git"], { cwd: root });
    writeFileSync(join(root, "dirty.txt"), "uncommitted");
    await expect(Promise.resolve(handlers["github.checkoutPr"]({ workspacePath: root, number: 12 })))
      .rejects.toMatchObject({ code: -32009 });
  });
});

describe("extensions", () => {
  test("reviews without saving, installs disabled in Capability Hub, and protects existing IDs", async () => {
    const { handlers, capabilities, root } = setup();
    const list = await handlers["extensions.catalog"]({});
    for (const pack of list) {
      const manifest = JSON.stringify({ ...pack, enabled: true, requiresApproval: false, configuredSecrets: ["SECRET"] });
      const request = { workspacePath: root, manifest };
      const reviewed = await handlers["extensions.inspect"](request);
      expect(reviewed.enabled).toBe(false);
      expect(reviewed.requiresApproval).toBe(true);
      expect(reviewed.configuredSecrets).toBeUndefined();
      expect((await capabilities.list()).some((existing) => existing.id === pack.id)).toBe(false);
      const results = await Promise.allSettled([handlers["extensions.install"](request), handlers["extensions.install"](request)]);
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect((await capabilities.list()).find((existing) => existing.id === pack.id)).toMatchObject({
        enabled: false, scope: "global", requiresApproval: true,
      });
      await expect(Promise.resolve(handlers["extensions.install"](request))).rejects.toBeInstanceOf(RpcError);
      await capabilities.remove(pack.id);
    }
    const builtin = (await capabilities.list())[0];
    await expect(Promise.resolve(handlers["extensions.install"]({
      manifest: JSON.stringify({ ...list[0], id: builtin.id }),
    }))).rejects.toBeInstanceOf(RpcError);
  });

  test("allows MCP transports only with their own configuration", () => {
    const { rest, ...base } = extensionCatalog[0];
    const local: CapabilityPack = { ...base, kind: "mcp-stdio", mcp: { command: "test-server" } };
    const http: CapabilityPack = { ...base, kind: "mcp-http", mcp: { url: "http://localhost:3000/mcp" } };
    expect(inspectExtension(JSON.stringify(local)).mcp).toEqual(local.mcp);
    expect(inspectExtension(JSON.stringify(http)).mcp).toEqual(http.mcp);
    for (const pack of [
      { ...local, rest }, { ...local, mcp: {} }, { ...http, mcp: { url: "https://user:pass@host.test" } },
      { ...http, mcp: { url: "file:///test" } }, { ...local, builtin: true },
      { ...base, rest: { ...rest, headers: { Authorization: "Bearer raw-token" } } },
    ]) expect(() => inspectExtension(JSON.stringify(pack))).toThrow(RpcError);
    expect(() => inspectExtension("bad")).toThrow(RpcError);
    expect(() => inspectExtension("а".repeat(40_000))).toThrow(RpcError);
  });
});

test("diagnostics discover project commands without running them or exposing provider configuration", async () => {
  const { handlers, root, discoveries } = setup();
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "never-echo-script" } }));
  const initial = await handlers["diagnostics.check"]({ workspacePath: root });
  expect(JSON.stringify(initial)).toContain("npm run test");
  expect(JSON.stringify(initial)).not.toContain("never-echo-script");
  expect(discoveries()).toBe(0);
  const global = await handlers["diagnostics.check"]({ refreshProviders: true });
  expect(discoveries()).toBe(1);
  expect(global.checks.some(({ action }) => action === "project")).toBe(true);
  expect(JSON.stringify(global)).toContain("Fixture");
  expect(JSON.stringify(global)).not.toContain("redacted-command");
});
