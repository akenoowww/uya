import { describe, expect, test } from "bun:test";
import {
  parseAgyUsage,
  parseClaudeAuth,
  parseCodexAuth,
  parseGeminiApiWhoami,
  parseGhAuthStatus,
  parseKimiProviders,
  parseOllamaPs,
  parseOpenCodeAuth,
  parseVersionLine,
  runCliDoctor,
  sanitizeDoctorText,
  type CliCommandRunner,
} from "./cli-doctor";

describe("CLI doctor parsers", () => {
  test("extracts semver versions across all supported CLI version banners", () => {
    expect(parseVersionLine("1.6.4\n")).toBe("1.6.4");
    expect(parseVersionLine("codex-cli 0.171.0\n")).toBe("0.171.0");
    expect(parseVersionLine("2.1.91 (Claude Code)\n")).toBe("2.1.91");
    expect(parseVersionLine("gemini-api 0.5.0\nBuilt: 2026-11-20T00:48:16Z\n")).toBe("0.5.0");
    expect(parseVersionLine("Warning: could not connect to a running Ollama instance\nWarning: client version is 0.34.3\n")).toBe("0.34.3");
    expect(parseVersionLine("gh version 2.108.0 (2026-12-16)\nhttps://github.com/cli/cli/releases/tag/v2.108.0\n")).toBe("2.108.0");
    expect(parseVersionLine("git version 2.51.0\n")).toBe("2.51.0");
    expect(parseVersionLine("ripgrep 15.0.0 (rev 3a612f88b8)\n")).toBe("15.0.0");
    expect(parseVersionLine("\u001b[32mv1.2.3-beta.1\u001b[0m")).toBe("1.2.3-beta.1");
    expect(parseVersionLine("")).toBeUndefined();
  });

  test("redacts tokens, masked keys, bearer headers, and emails", () => {
    const raw = "Bearer sk-proj-1234567890abcdef user@example.com AQ******gA gho_secret1234567890 api_key=topsecret";
    const clean = sanitizeDoctorText(raw);
    expect(clean).not.toContain("sk-proj-1234567890abcdef");
    expect(clean).not.toContain("user@example.com");
    expect(clean).not.toContain("AQ******gA");
    expect(clean).not.toContain("gho_secret1234567890");
    expect(clean).not.toContain("topsecret");
  });

  test("parses agy usage --json structured groups, TSV fallback, limited, and unauthenticated states", () => {
    const json = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9074, reset_time: "2026-12-27T15:11:29Z" },
                { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.8099, reset_time: "2026-12-27T03:13:52Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    });
    const parsed = parseAgyUsage(json, true);
    expect(parsed.authStatus).toBe("authenticated");
    expect(parsed.quotas).toEqual([
      { label: "Gemini (нед.)", remainingPct: 91, resetAt: "2026-12-27T15:11:29Z", detail: "Недельный лимит" },
      { label: "Gemini (5ч)", remainingPct: 81, resetAt: "2026-12-27T03:13:52Z", detail: "5-часовой лимит" },
      { label: "Claude/GPT (нед.)", remainingPct: 100, detail: "Недельный лимит" },
    ]);

    const tsvFallback = JSON.stringify({
      status: "SUCCESS",
      response: "Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-27T05:00:00Z\n",
    });
    const limited = parseAgyUsage(tsvFallback, true);
    expect(limited.authStatus).toBe("limited");
    expect(limited.quotas?.[0]).toMatchObject({ label: "Gemini (5ч)", remainingPct: 0 });

    expect(parseAgyUsage("Error: Not logged in. Please sign in to continue.", false).authStatus).toBe("unauthenticated");
  });

  test("parses codex login status from stdout/stderr", () => {
    expect(parseCodexAuth("Logged in using ChatGPT\n", true)).toEqual({
      authStatus: "authenticated",
      account: "ChatGPT",
      detail: "Вход выполнен (ChatGPT)",
    });
    expect(parseCodexAuth("Not logged in\n", false).authStatus).toBe("unauthenticated");
    const withEmail = parseCodexAuth("Logged in as alice@example.com\n", true);
    expect(withEmail.authStatus).toBe("authenticated");
    expect(JSON.stringify(withEmail)).not.toContain("alice@example.com");
  });

  test("parses claude auth status JSON without leaking email or org metadata", () => {
    const logged = parseClaudeAuth(JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      email: "private@example.com",
      orgId: "org-secret-id",
      orgName: "private@example.com's Organization",
      subscriptionType: "max",
    }), true);
    expect(logged.authStatus).toBe("authenticated");
    expect(logged.account).toBe("claude.ai · max");
    expect(JSON.stringify(logged)).not.toContain("private@example.com");
    expect(JSON.stringify(logged)).not.toContain("org-secret-id");

    const loggedOut = parseClaudeAuth(JSON.stringify({ loggedIn: false }), false);
    expect(loggedOut.authStatus).toBe("unauthenticated");
  });

  test("parses gemini-api whoami without exposing masked API key fragments or paths", () => {
    const configured = parseGeminiApiWhoami([
      "Configuration",
      "Config file: /Users/test/.config/gemini-api/config.yaml",
      "Credentials:",
      "  --api-key                   [keyring] AQ******gA",
      "  --access-token              [unset  ] (not set)",
    ].join("\n"), true);
    expect(configured.authStatus).toBe("authenticated");
    expect(configured.account).toBe("API-ключ (keyring)");
    expect(JSON.stringify(configured)).not.toContain("AQ******gA");
    expect(JSON.stringify(configured)).not.toContain("config.yaml");

    const unset = parseGeminiApiWhoami([
      "Credentials:",
      "  --api-key                   [unset  ] (not set)",
      "  --access-token              [unset  ] (not set)",
    ].join("\n"), true);
    expect(unset.authStatus).toBe("unauthenticated");
  });

  test("parses opencode auth list provider names and strips paths/ANSI", () => {
    const out = [
      "\u001b[1m┌  Credentials ~/.local/share/opencode/auth.json\u001b[0m",
      "│",
      "●  OpenAI oauth",
      "│",
      "●  Google api",
      "│",
      "└  2 credentials",
    ].join("\n");
    const parsed = parseOpenCodeAuth(out, true);
    expect(parsed.authStatus).toBe("authenticated");
    expect(parsed.account).toBe("OpenAI, Google");
    expect(parsed.detail).toBe("Настроено провайдеров: 2");
    expect(JSON.stringify(parsed)).not.toContain("auth.json");

    expect(parseOpenCodeAuth("└  0 credentials\n", true).authStatus).toBe("unauthenticated");
  });

  test("parses kimi provider list", () => {
    const out = "managed:kimi-code  type=kimi  models=4  source=oauth\n\nDefault model: kimi-code/k3\n";
    const parsed = parseKimiProviders(out, true);
    expect(parsed.authStatus).toBe("authenticated");
    expect(parsed.account).toBe("kimi-code (oauth)");
    expect(parsed.detail).toContain("kimi-code/k3");

    expect(parseKimiProviders("No providers configured\n", true).authStatus).toBe("unauthenticated");
  });

  test("parses gh auth status selecting active account and stripping tokens", () => {
    const out = [
      "github.com",
      "  ✓ Logged in to github.com account inactiveUser (keyring)",
      "  - Active account: false",
      "  - Token: gho_1234567890abcdef1234567890abcdef",
      "",
      "  ✓ Logged in to github.com account activeUser (keyring)",
      "  - Active account: true",
      "  - Token: gho_secretsecretsecretsecretsecret",
    ].join("\n");
    const parsed = parseGhAuthStatus(out, true);
    expect(parsed.authStatus).toBe("authenticated");
    expect(parsed.account).toBe("@activeUser");
    expect(parsed.detail).toContain("github.com");
    expect(parsed.detail).toContain("2");
    expect(JSON.stringify(parsed)).not.toContain("gho_");

    expect(parseGhAuthStatus("You are not logged into any GitHub hosts.", false).authStatus).toBe("unauthenticated");
  });

  test("parses ollama /api/ps payload", () => {
    expect(parseOllamaPs({ models: [{ name: "qwen2.5-coder:14b" }, { name: "llama3.2:latest" }] })).toEqual({
      loadedModels: ["qwen2.5-coder:14b", "llama3.2:latest"],
      account: "Загружено моделей: 2",
      detail: "Активны: qwen2.5-coder:14b, llama3.2:latest",
    });
    expect(parseOllamaPs({ models: [] }).account).toBe("Сервер запущен");
  });
});

describe("runCliDoctor orchestration", () => {
  test("handles missing binaries, parallel probes, alias filtering, and Ollama loopback", async () => {
    const calls: string[] = [];
    const runner: CliCommandRunner = async (command, args) => {
      calls.push(`${command} ${args.join(" ")}`);
      if (command.endsWith("codex") && args[0] === "--version") {
        return { ok: true, exitCode: 0, stdout: "codex-cli 0.171.0\n", stderr: "", timedOut: false };
      }
      if (command.endsWith("codex") && args[0] === "login") {
        return { ok: true, exitCode: 0, stdout: "", stderr: "Logged in using ChatGPT\n", timedOut: false };
      }
      if (command.endsWith("ollama") && args[0] === "--version") {
        return { ok: true, exitCode: 0, stdout: "ollama version is 0.34.3\n", stderr: "", timedOut: false };
      }
      return { ok: false, exitCode: 1, stdout: "", stderr: "", timedOut: false };
    };

    const report = await runCliDoctor({
      ids: ["antigravity", "codex", "ollama"],
      runner,
      which: (bin) => (bin === "codex" ? "/usr/local/bin/codex" : bin === "ollama" ? "/usr/local/bin/ollama" : null),
      loopbackFetch: async () => Response.json({ models: [{ name: "deepseek-r1:8b" }] }),
    });

    expect(report.entries.map((entry) => entry.id)).toEqual(["agy", "codex", "ollama"]);
    expect(report.entries[0]).toMatchObject({ id: "agy", installed: false, authStatus: "not_installed", loginCommand: ["agy"] });
    expect(report.entries[1]).toMatchObject({
      id: "codex",
      installed: true,
      version: "0.171.0",
      authStatus: "authenticated",
      account: "ChatGPT",
      loginCommand: ["codex", "login"],
    });
    expect(report.entries[2]).toMatchObject({
      id: "ollama",
      installed: true,
      version: "0.34.3",
      authStatus: "authenticated",
      account: "Загружено моделей: 1",
    });
    expect(calls.length).toBe(3);
  });
});
