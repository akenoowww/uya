import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { classifyCliDiagnostic, drainCliDiagnostics } from "./cli-diagnostics";
import { ProviderRegistry } from "./provider-registry";

test("reports an allowlisted adapter flag when the installed CLI rejects it", () => {
  const codex = classifyCliDiagnostic("error: unexpected argument '--ignore-user-config' found", ["--ignore-user-config"]);
  expect(codex).toEqual({
    kind: "unsupported-option",
    message: "The CLI rejected --ignore-user-config. Update the CLI to a compatible version or run it in Terminal.",
  });
  const claude = classifyCliDiagnostic("error: unknown option '\u001b[33m--no-chrome\u001b[0m'", ["--no-chrome"]);
  expect(claude?.message).toContain("--no-chrome");
});

test("returns fixed diagnostics without reflecting raw messages or custom argument names", () => {
  const syntheticMarker = "fixture-value-that-must-stay-private";
  const customOption = classifyCliDiagnostic(`Error: unknown option '--${syntheticMarker}'`, [`--${syntheticMarker}`]);
  expect(customOption?.kind).toBe("unsupported-option");
  expect(customOption?.message).not.toContain(syntheticMarker);
  expect(classifyCliDiagnostic("unknown option '--tools'", [])?.message).not.toContain("--tools");
  const auth = classifyCliDiagnostic(`API Error: 401 {"error":"invalid_api_key","fixture":"${syntheticMarker}"}`);
  expect(auth?.kind).toBe("authentication");
  expect(auth?.message).not.toContain(syntheticMarker);
  expect(classifyCliDiagnostic(`Unclassified failure. Debug value: ${syntheticMarker}`)).toBeUndefined();
});

test("distinguishes ChatGPT model restrictions without leaking the raw CLI message", () => {
  const issue = classifyCliDiagnostic("The 'private-name' model is not supported when using Codex with a ChatGPT account.");
  expect(issue?.kind).toBe("model-account");
  expect(issue?.message).toContain("ChatGPT");
  expect(issue?.message).not.toContain("private-name");
});

test("recognizes useful failure classes from CLI error syntax", () => {
  const examples = [
    ["Access token expired. Use the CLI login.", "authentication"],
    ['{"error_type":"authentication_error","status_code":403,"message":"Permission denied"}', "authentication"],
    ["auth_required: Not authenticated. Please log in.", "authentication"],
    ['{"error_type":"rate_limit_error","status":"RESOURCE_EXHAUSTED","status_code":429}', "rate-limit"],
    ['{"error":{"code":"too_many_requests","message":"Rate limit exceeded for model gemini-4-neon (limit: 0 input tokens per minute on Free Tier). Please upgrade your tier at https://ai.dev/rate-limit."},"error_type":"rate_limit_error","status_code":429}', "quota"],
    ['{"error":{"code":"quota_exceeded","message":"Daily limit reached"}}', "quota"],
    ['{"error":{"code":"payment_required","message":"Your Prepay credit balance is depleted."},"status_code":402}', "quota"],
    ["API Error: 429 insufficient_quota", "quota"],
    ["You’ve hit your usage limit. Upgrade or try again at 3:45 PM UTC.", "quota"],
    ["You've hit your usage limit. Please try again in 2 hours.", "quota"],
    ["Request failed with status code 429", "rate-limit"],
    ["403 Forbidden", "permission"],
    ["error EACCES: permission denied", "permission"],
    ["API error: model_not_found", "model-unavailable"],
    ["context_length_exceeded", "context-limit"],
    ["getaddrinfo ENOTFOUND synthetic.invalid", "network"],
  ] as const;
  for (const [stderr, kind] of examples) expect(classifyCliDiagnostic(stderr)?.kind).toBe(kind);
});

test("appends only bounded safe reset time hints on quota errors and recognizes adapter flags", () => {
  const curly = classifyCliDiagnostic("You’ve hit your usage limit. Try again at 3:45 PM UTC. secret-marker-123");
  expect(curly?.kind).toBe("quota");
  expect(curly?.message).toContain("Reset: 3:45 PM UTC.");
  expect(curly?.message).not.toContain("secret-marker-123");

  const duration = classifyCliDiagnostic("You've hit your usage limit. Resets in 2 hours 15 minutes.");
  expect(duration?.kind).toBe("quota");
  expect(duration?.message).toContain("Reset: 2 hours 15 minutes.");

  for (const flag of ["--enable", "--file", "--resume", "--title", "--allowedTools", "--permission-mode", "--include-directories", "--add-dir"]) {
    const issue = classifyCliDiagnostic(`error: unknown option '${flag}'`, [flag]);
    expect(issue?.kind).toBe("unsupported-option");
    expect(issue?.message).toContain(flag);
  }
});

test("consumes a long stderr pipe and recognizes a diagnostic split across writes", async () => {
  let count = 0;
  async function* writes(): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();
    yield encoder.encode("Opening connection\n");
    for (; count < 80; count++) yield encoder.encode("·".repeat(4000));
    yield encoder.encode("\nerror: connection ref");
    yield encoder.encode("used\n");
  }
  expect((await drainCliDiagnostics(Readable.from(writes())))?.kind).toBe("network");
  expect(count).toBe(80);
});

test("preserves startup errors and avoids classifying messages created by concatenating disjoint windows", async () => {
  const burst = "x".repeat(64 * 1024);
  const startup = Readable.from(["error: unknown option '--tools'\n", burst]);
  expect((await drainCliDiagnostics(startup, ["--tools"]))?.message).toContain("--tools");

  const split = Readable.from([" ".repeat(8182) + "connection", burst, " refused" + " ".repeat(8184)]);
  expect(await drainCliDiagnostics(split)).toBeUndefined();
});

test("structured CLI failures surface a safe diagnostic after draining the actual stderr pipe", async () => {
  const directory = await mkdtemp(join(tmpdir(), "uya-diagnostic-test-"));
  const command = join(directory, process.platform === "win32" ? "claude-fixture.cmd" : "claude-fixture");
  const syntheticMarker = "fixture-value-that-must-stay-private";
  try {
    if (process.platform === "win32") {
      await writeFile(join(directory, "fixture.js"), `
const i = process.argv.indexOf("--effort");
if (i === -1 || process.argv[i + 1] !== "medium") process.exit(3);
await Bun.stdin.text();
await Bun.write(Bun.stderr, "x".repeat(1024 * 1024) + "\\nerror: unknown option '--effort'\\n${syntheticMarker}\\n");
process.exit(2);
`);
      await writeFile(command, `@echo off\r\n"${process.execPath}" --no-env-file "%~dp0fixture.js" %*\r\nexit /b %errorlevel%\r\n`);
    } else {
      await writeFile(command, `#!/bin/sh
case " $* " in *" --effort medium "*) ;; *) exit 3;; esac
/bin/cat >/dev/null
/bin/dd if=/dev/zero bs=65536 count=16 >&2 2>/dev/null
printf '%s\\n' "error: unknown option '--effort'" >&2
printf '%s\\n' '${syntheticMarker}' >&2
exit 2
`, { mode: 0o700 });
    }

    const raw: string[] = [];
    const agent = new ProviderRegistry().run({
      provider: { id: "claude", name: "Claude fixture", command, kind: "cli", available: true, terminal: true, structured: true },
      prompt: "synthetic prompt",
      effort: "medium",
      signal: AbortSignal.timeout(3_000),
      output: { emit() {}, raw: (line) => raw.push(line) },
    });
    const error = await agent.catch((error: unknown) => error);
    expect(error).toMatchObject({
      message: "The CLI rejected --effort. Update the CLI to a compatible version or run it in Terminal.",
      exitCode: 2,
    });
    expect((error as Error).message).not.toContain(syntheticMarker);
    expect(raw).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
