import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { CliAuthStatus, CliDoctorEntry, CliDoctorReport, CliQuotaItem } from "@ide/protocol";
import { cliEnv, spawnTarget } from "./agents";
import { fetchLoopback, type LoopbackFetch } from "./loopback-http";
import { terminateProcessTree } from "./process-utils";

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const OLLAMA_LOOPBACK_TIMEOUT_MS = 1_500;
const MAX_PROBE_OUTPUT_BYTES = 256 * 1024;
const OLLAMA_PS_URL = "http://127.0.0.1:11434/api/ps";

export interface ProbeCommandResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type CliCommandRunner = (
  command: string,
  args: string[],
  timeoutMs?: number,
) => Promise<ProbeCommandResult>;

export interface RunCliDoctorOptions {
  ids?: string[];
  timeoutMs?: number;
  runner?: CliCommandRunner;
  loopbackFetch?: LoopbackFetch;
  which?: (command: string) => string | null;
}

interface CliSpec {
  id: string;
  name: string;
  binary: string;
  loginCommand?: string[];
}

const CLI_SPECS: readonly CliSpec[] = [
  { id: "agy", name: "Antigravity", binary: "agy", loginCommand: ["agy"] },
  { id: "codex", name: "Codex", binary: "codex", loginCommand: ["codex", "login"] },
  { id: "claude", name: "Claude Code", binary: "claude", loginCommand: ["claude", "auth", "login"] },
  { id: "gemini", name: "Gemini CLI", binary: "gemini", loginCommand: ["gemini"] },
  { id: "gemini-api", name: "Gemini API", binary: "gemini-api", loginCommand: ["gemini-api", "configure"] },
  { id: "opencode", name: "OpenCode", binary: "opencode", loginCommand: ["opencode", "auth", "login"] },
  { id: "kimi", name: "Kimi Code", binary: "kimi", loginCommand: ["kimi", "login"] },
  { id: "ollama", name: "Ollama", binary: "ollama", loginCommand: ["ollama", "serve"] },
  { id: "gh", name: "GitHub CLI", binary: "gh", loginCommand: ["gh", "auth", "login"] },
  { id: "git", name: "Git", binary: "git" },
  { id: "rg", name: "ripgrep", binary: "rg" },
];

const ID_ALIASES: Readonly<Record<string, string>> = {
  antigravity: "agy",
};

export function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

export function sanitizeDoctorText(text: string): string {
  return stripAnsi(text)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[0-9A-Za-z_-]{16,}|ya29\.[0-9A-Za-z._-]{16,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g, "[redacted]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]")
    .replace(/\b[A-Za-z0-9]{2,4}\*{4,}[A-Za-z0-9]{1,4}\b/g, "[redacted]")
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[redacted]")
    .replace(/\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret)\s*[:=]\s*)([^\s,;'"`]+)/gi, "$1[redacted]")
    .trim();
}

export function parseVersionLine(output: string): string | undefined {
  const plain = stripAnsi(output).trim();
  if (!plain) return undefined;
  const semver = /\bv?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)\b/.exec(plain);
  return semver?.[1];
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function shortAgyGroup(name: string): string {
  if (/^gemini\b/i.test(name)) return "Gemini";
  if (/claude.*gpt|gpt.*claude/i.test(name)) return "Claude/GPT";
  if (/^claude\b/i.test(name)) return "Claude";
  if (/^gpt\b/i.test(name)) return "GPT";
  return sanitizeDoctorText(name.replace(/\s+models?$/i, "")) || "Модели";
}

function shortAgyWindow(windowName: string | undefined, bucketName: string | undefined): { tag: string; detail: string } {
  const raw = (windowName || bucketName || "").toLowerCase();
  if (raw === "5h" || raw.includes("five hour") || raw.includes("5-hour") || raw.includes("5 hour")) {
    return { tag: "5ч", detail: "5-часовой лимит" };
  }
  if (raw === "weekly" || raw.includes("weekly") || raw.includes("week")) {
    return { tag: "нед.", detail: "Недельный лимит" };
  }
  if (raw === "daily" || raw.includes("daily") || raw.includes("day")) {
    return { tag: "день", detail: "Дневной лимит" };
  }
  const clean = sanitizeDoctorText(bucketName || windowName || "");
  return { tag: clean.slice(0, 16), detail: clean.slice(0, 64) };
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function parseAgyUsage(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  quotas?: CliQuotaItem[];
  detail?: string;
} {
  const plain = stripAnsi(output).trim();
  const quotas: CliQuotaItem[] = [];

  if (plain) {
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = asObject(JSON.parse(plain));
    } catch {
      const start = plain.indexOf("{");
      const end = plain.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          parsed = asObject(JSON.parse(plain.slice(start, end + 1)));
        } catch {
          parsed = undefined;
        }
      }
    }

    const commandData = asObject(asObject(parsed?.command)?.data);
    const groups = Array.isArray(commandData?.groups) ? commandData.groups : [];
    for (const rawGroup of groups) {
      const group = asObject(rawGroup);
      if (!group) continue;
      const groupName = typeof group.name === "string" ? shortAgyGroup(group.name) : "Модели";
      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      for (const rawBucket of buckets) {
        const bucket = asObject(rawBucket);
        if (!bucket) continue;
        const fraction = typeof bucket.remaining_fraction === "number" ? bucket.remaining_fraction : undefined;
        const pct = typeof bucket.remaining_pct === "number"
          ? clampPct(bucket.remaining_pct)
          : fraction !== undefined
            ? clampPct(fraction * 100)
            : undefined;
        const win = shortAgyWindow(
          typeof bucket.window === "string" ? bucket.window : undefined,
          typeof bucket.name === "string" ? bucket.name : undefined,
        );
        const resetAt = typeof bucket.reset_time === "string" && bucket.reset_time.trim()
          ? bucket.reset_time.trim()
          : undefined;
        quotas.push({
          label: win.tag ? `${groupName} (${win.tag})` : groupName,
          ...(pct !== undefined ? { remainingPct: pct } : {}),
          ...(resetAt ? { resetAt } : {}),
          ...(win.detail ? { detail: win.detail } : {}),
        });
      }
    }

    if (!quotas.length && typeof parsed?.response === "string") {
      for (const line of parsed.response.split(/\r?\n/)) {
        const parts = line.split("\t").map((cell) => cell.trim());
        if (parts.length < 3) continue;
        const pctMatch = /(\d+(?:\.\d+)?)%/.exec(parts[2]);
        if (!pctMatch) continue;
        const groupName = shortAgyGroup(parts[0]);
        const win = shortAgyWindow(undefined, parts[1]);
        quotas.push({
          label: win.tag ? `${groupName} (${win.tag})` : groupName,
          remainingPct: clampPct(Number(pctMatch[1])),
          ...(parts[3] ? { resetAt: parts[3] } : {}),
          ...(win.detail ? { detail: win.detail } : {}),
        });
      }
    }

    if (quotas.length > 0) {
      const limited = quotas.some((item) => item.remainingPct !== undefined && item.remainingPct <= 0);
      return {
        authStatus: limited ? "limited" : "authenticated",
        quotas,
        detail: limited ? "Достигнут лимит одной из квот Antigravity" : "Квоты активны",
      };
    }

    if (typeof parsed?.status === "string" && parsed.status.toUpperCase() === "SUCCESS") {
      return { authStatus: "authenticated", detail: "Авторизация активна" };
    }
  }

  if (/\b(?:not (?:logged|signed) in|sign in|log in|unauthenticated|unauthorized|auth(?:entication)? required|401)\b/i.test(plain)) {
    return { authStatus: "unauthenticated", detail: "Требуется вход в Antigravity" };
  }
  if (/\b(?:quota|rate.?limit|429|exhausted)\b/i.test(plain)) {
    return { authStatus: "limited", detail: "Достигнут лимит квоты Antigravity" };
  }
  return {
    authStatus: "unknown",
    detail: ok ? "Не удалось прочитать квоты Antigravity" : "Не удалось проверить статус Antigravity",
  };
}

export function parseCodexAuth(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output).trim();
  if (/\b(?:not logged in|logged out|unauthenticated|no credentials|not authenticated|please log in)\b/i.test(plain)) {
    return { authStatus: "unauthenticated", detail: "Вход в Codex не выполнен" };
  }
  const loggedInMatch = /\blogged in(?:\s+(?:using|with|as)\s+([^\r\n]+))?/i.exec(plain);
  if (loggedInMatch) {
    const rawMethod = loggedInMatch[1] ? sanitizeDoctorText(loggedInMatch[1]).replace(/\.$/, "") : "";
    const account = rawMethod && rawMethod !== "[redacted]" ? rawMethod.slice(0, 64) : undefined;
    return {
      authStatus: "authenticated",
      ...(account ? { account } : {}),
      detail: account ? `Вход выполнен (${account})` : "Вход выполнен",
    };
  }
  if (/\b(?:rate.?limit|quota|429)\b/i.test(plain)) {
    return { authStatus: "limited", detail: "Достигнут лимит Codex" };
  }
  if (!ok && plain) {
    return { authStatus: "unauthenticated", detail: "Вход в Codex не выполнен" };
  }
  return { authStatus: "unknown", detail: "Статус входа Codex не определён" };
}

export function parseClaudeAuth(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output).trim();
  if (plain) {
    try {
      const parsed = asObject(JSON.parse(plain));
      if (parsed && typeof parsed.loggedIn === "boolean") {
        if (!parsed.loggedIn) {
          return { authStatus: "unauthenticated", detail: "Вход в Claude Code не выполнен" };
        }
        const authMethod = typeof parsed.authMethod === "string" ? sanitizeDoctorText(parsed.authMethod) : "";
        const sub = typeof parsed.subscriptionType === "string" && parsed.subscriptionType.trim()
          ? sanitizeDoctorText(parsed.subscriptionType)
          : "";
        const provider = typeof parsed.apiProvider === "string" ? sanitizeDoctorText(parsed.apiProvider) : "";
        const accountParts = [authMethod, sub].filter((part) => part && part !== "[redacted]");
        const account = accountParts.length ? accountParts.join(" · ") : (provider && provider !== "[redacted]" ? provider : undefined);
        return {
          authStatus: "authenticated",
          ...(account ? { account } : {}),
          detail: account ? `Авторизация: ${account}` : "Вход выполнен",
        };
      }
    } catch {
      // Fall through to text inspection for non-JSON CLI versions.
    }
  }
  if (/\b(?:not logged in|logged out|unauthenticated|loggedIn["']?\s*:\s*false)\b/i.test(plain)) {
    return { authStatus: "unauthenticated", detail: "Вход в Claude Code не выполнен" };
  }
  if (/\b(?:logged in|authenticated|loggedIn["']?\s*:\s*true)\b/i.test(plain)) {
    return { authStatus: "authenticated", detail: "Вход выполнен" };
  }
  return {
    authStatus: ok ? "unknown" : "unauthenticated",
    detail: ok ? "Статус входа Claude Code не определён" : "Вход в Claude Code не выполнен",
  };
}

export function parseGeminiApiWhoami(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output);
  const modes: string[] = [];
  let sawCredentialField = false;

  for (const line of plain.split(/\r?\n/)) {
    const apiKeyMatch = /--api-key\s+\[([^\]]+)\]/i.exec(line);
    if (apiKeyMatch) {
      sawCredentialField = true;
      const source = apiKeyMatch[1].trim().toLowerCase();
      if (source && source !== "unset" && source !== "none") {
        modes.push(`API-ключ (${source})`);
      }
      continue;
    }
    const tokenMatch = /--access-token\s+\[([^\]]+)\]/i.exec(line);
    if (tokenMatch) {
      sawCredentialField = true;
      const source = tokenMatch[1].trim().toLowerCase();
      if (source && source !== "unset" && source !== "none") {
        modes.push(`Токен доступа (${source})`);
      }
    }
  }

  if (modes.length > 0) {
    const account = modes.join(" · ");
    return {
      authStatus: "authenticated",
      account,
      detail: `Настроено: ${account}`,
    };
  }
  if (sawCredentialField || /\b(?:not set|not configured|no credentials|unauthenticated)\b/i.test(plain)) {
    return { authStatus: "unauthenticated", detail: "Учётные данные Gemini API не настроены" };
  }
  return {
    authStatus: ok ? "unknown" : "unauthenticated",
    detail: "Не удалось определить авторизацию Gemini API",
  };
}

export function parseOpenCodeAuth(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output);
  const providers: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of plain.split(/\r?\n/)) {
    const line = rawLine.trim();
    const bulletMatch = /^[●•*-]\s+([A-Za-z0-9][A-Za-z0-9 ._/-]{0,60}?)\s+(?:oauth|api|token|key|env|wellknown|credentials?)\b/i.exec(line);
    const simpleBullet = !bulletMatch ? /^[●•]\s+([A-Za-z0-9][A-Za-z0-9 ._-]{0,60})$/.exec(line) : null;
    const candidate = bulletMatch?.[1] ?? simpleBullet?.[1];
    if (!candidate) continue;
    const clean = sanitizeDoctorText(candidate);
    if (!clean || clean === "[redacted]" || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    providers.push(clean);
  }

  if (providers.length > 0) {
    const preview = providers.slice(0, 4).join(", ") + (providers.length > 4 ? ` +${providers.length - 4}` : "");
    return {
      authStatus: "authenticated",
      account: preview,
      detail: `Настроено провайдеров: ${providers.length}`,
    };
  }
  if (/\b(?:0\s+credentials?|no credentials|not logged in|empty)\b/i.test(plain) || ok) {
    return { authStatus: "unauthenticated", detail: "Нет сохранённых провайдеров OpenCode" };
  }
  return { authStatus: "unknown", detail: "Не удалось проверить авторизацию OpenCode" };
}

export function parseKimiProviders(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output);
  const providers: string[] = [];
  let defaultModel: string | undefined;

  for (const rawLine of plain.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const defaultMatch = /^default model:\s*([A-Za-z0-9._:/-]+)/i.exec(line);
    if (defaultMatch) {
      defaultModel = defaultMatch[1];
      continue;
    }
    const providerMatch = /^([A-Za-z0-9_.:-]+)\s+.*\btype=([A-Za-z0-9_.-]+)/i.exec(line);
    if (providerMatch) {
      const name = providerMatch[1].replace(/^managed:/i, "");
      const sourceMatch = /\bsource=([A-Za-z0-9_.-]+)/i.exec(line);
      const label = sourceMatch ? `${name} (${sourceMatch[1]})` : name;
      providers.push(sanitizeDoctorText(label));
    }
  }

  if (providers.length > 0) {
    const account = providers.slice(0, 3).join(", ") + (providers.length > 3 ? ` +${providers.length - 3}` : "");
    return {
      authStatus: "authenticated",
      account,
      detail: defaultModel
        ? `Провайдеров: ${providers.length} · модель: ${defaultModel}`
        : `Настроено провайдеров: ${providers.length}`,
    };
  }
  if (/\b(?:no providers|not logged in|unauthenticated)\b/i.test(plain) || ok) {
    return { authStatus: "unauthenticated", detail: "Провайдеры Kimi Code не настроены" };
  }
  return { authStatus: "unknown", detail: "Не удалось проверить провайдеры Kimi Code" };
}

export function parseGhAuthStatus(output: string, ok: boolean): {
  authStatus: CliAuthStatus;
  account?: string;
  detail?: string;
} {
  const plain = stripAnsi(output);
  const accounts: { host: string; user: string; active?: boolean }[] = [];
  let current: { host: string; user: string; active?: boolean } | undefined;

  for (const rawLine of plain.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const loginMatch = /Logged in to\s+([A-Za-z0-9.-]+)\s+(?:account|as)\s+([A-Za-z0-9_.-]+)/i.exec(line);
    if (loginMatch) {
      current = { host: loginMatch[1], user: loginMatch[2] };
      accounts.push(current);
      continue;
    }
    const activeMatch = /Active account:\s*(true|false)/i.exec(line);
    if (activeMatch && current) {
      current.active = activeMatch[1].toLowerCase() === "true";
    }
  }

  if (accounts.length > 0) {
    const selected = accounts.find((item) => item.active) ?? accounts[0];
    const hostSuffix = selected.host.toLowerCase() === "github.com" ? "" : ` (${selected.host})`;
    const account = `@${selected.user}${hostSuffix}`;
    return {
      authStatus: "authenticated",
      account,
      detail: accounts.length > 1
        ? `Активный аккаунт на ${selected.host} (всего: ${accounts.length})`
        : `Авторизован на ${selected.host}`,
    };
  }
  if (/\b(?:not logged into|failed to log in|no oauth token|authentication failed)\b/i.test(plain) || !ok) {
    return { authStatus: "unauthenticated", detail: "Вход в GitHub CLI не выполнен" };
  }
  return { authStatus: "unknown", detail: "Статус GitHub CLI не определён" };
}

export function parseOllamaPs(payload: unknown): {
  loadedModels: string[];
  account: string;
  detail: string;
} {
  const root = asObject(payload);
  const rawModels = Array.isArray(root?.models) ? root.models : [];
  const loadedModels: string[] = [];
  for (const item of rawModels) {
    const entry = asObject(item);
    const name = typeof entry?.name === "string" ? entry.name.trim()
      : typeof entry?.model === "string" ? entry.model.trim() : "";
    if (name) loadedModels.push(name);
  }
  const account = loadedModels.length > 0
    ? `Загружено моделей: ${loadedModels.length}`
    : "Сервер запущен";
  const detail = loadedModels.length > 0
    ? `Активны: ${loadedModels.slice(0, 3).join(", ")}${loadedModels.length > 3 ? ` +${loadedModels.length - 3}` : ""}`
    : "Демон Ollama отвечает на 127.0.0.1:11434";
  return { loadedModels, account, detail };
}

export const defaultProbeRunner: CliCommandRunner = (command, args, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) => {
  return new Promise<ProbeCommandResult>((resolve) => {
    const target = spawnTarget(command, args);
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;

    const env = cliEnv({
      NO_COLOR: "1",
      TERM: "dumb",
      CI: "1",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_DEBUG: "",
      GIT_TERMINAL_PROMPT: "0",
    }, homedir());

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(target.command, target.args, {
        cwd: homedir(),
        env,
        shell: target.shell,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch {
      resolve({ ok: false, exitCode: null, stdout: "", stderr: "", timedOut: false });
      return;
    }

    const killChild = () => {
      if (child.pid) {
        void terminateProcessTree(child.pid, "SIGKILL", { env: cliEnv({}) });
      } else {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    };

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: !timedOut && exitCode === 0,
        exitCode,
        stdout,
        stderr,
        timedOut,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    const outDecoder = new TextDecoder();
    const errDecoder = new TextDecoder();

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const bytes = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
      if (stdoutBytes >= MAX_PROBE_OUTPUT_BYTES) return;
      const text = typeof chunk === "string" ? chunk : outDecoder.decode(chunk, { stream: true });
      stdout += text;
      stdoutBytes += bytes;
      if (stdoutBytes > MAX_PROBE_OUTPUT_BYTES) {
        stdout = stdout.slice(0, MAX_PROBE_OUTPUT_BYTES);
        killChild();
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const bytes = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
      if (stderrBytes >= MAX_PROBE_OUTPUT_BYTES) return;
      const text = typeof chunk === "string" ? chunk : errDecoder.decode(chunk, { stream: true });
      stderr += text;
      stderrBytes += bytes;
      if (stderrBytes > MAX_PROBE_OUTPUT_BYTES) {
        stderr = stderr.slice(0, MAX_PROBE_OUTPUT_BYTES);
        killChild();
      }
    });

    child.on("error", () => finish(null));
    child.on("close", (code) => {
      stdout += outDecoder.decode();
      stderr += errDecoder.decode();
      finish(code);
    });
  });
};

async function probeOllamaDaemon(loopbackFetch: LoopbackFetch): Promise<ReturnType<typeof parseOllamaPs> | null> {
  try {
    const response = await loopbackFetch(OLLAMA_PS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(OLLAMA_LOOPBACK_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const text = await response.text();
    if (text.length > MAX_PROBE_OUTPUT_BYTES) return null;
    return parseOllamaPs(JSON.parse(text));
  } catch {
    return null;
  }
}

async function probeSpec(
  spec: CliSpec,
  runner: CliCommandRunner,
  loopbackFetch: LoopbackFetch,
  which: (cmd: string) => string | null,
  timeoutMs: number,
): Promise<CliDoctorEntry> {
  const started = Date.now();
  const resolved = which(spec.binary) ?? undefined;

  if (spec.id === "ollama") {
    const [versionRes, daemon] = await Promise.all([
      resolved ? runner(resolved, ["--version"], timeoutMs) : Promise.resolve(null),
      probeOllamaDaemon(loopbackFetch),
    ]);
    const installed = Boolean(resolved || daemon);
    const version = versionRes ? parseVersionLine(`${versionRes.stdout}\n${versionRes.stderr}`) : undefined;
    const latencyMs = Date.now() - started;
    if (!installed) {
      return {
        id: spec.id,
        name: spec.name,
        installed: false,
        authStatus: "not_installed",
        detail: "Ollama не найдена в PATH",
        loginCommand: spec.loginCommand,
        latencyMs,
      };
    }
    if (daemon) {
      return {
        id: spec.id,
        name: spec.name,
        installed: true,
        ...(resolved ? { command: resolved } : {}),
        ...(version ? { version } : {}),
        authStatus: "authenticated",
        account: daemon.account,
        detail: daemon.detail,
        loginCommand: spec.loginCommand,
        latencyMs,
      };
    }
    return {
      id: spec.id,
      name: spec.name,
      installed: true,
      ...(resolved ? { command: resolved } : {}),
      ...(version ? { version } : {}),
      authStatus: "unknown",
      detail: "Демон не запущен · 127.0.0.1:11434",
      loginCommand: spec.loginCommand,
      latencyMs,
    };
  }

  if (!resolved) {
    return {
      id: spec.id,
      name: spec.name,
      installed: false,
      authStatus: "not_installed",
      detail: `Команда ${spec.binary} не найдена в PATH`,
      ...(spec.loginCommand ? { loginCommand: spec.loginCommand } : {}),
      latencyMs: Date.now() - started,
    };
  }

  const versionPromise = runner(resolved, ["--version"], timeoutMs);
  let authPromise: Promise<{ authStatus: CliAuthStatus; account?: string; detail?: string; quotas?: CliQuotaItem[] }>;

  switch (spec.id) {
    case "agy":
      authPromise = runner(resolved, ["usage", "--json"], Math.max(timeoutMs, DEFAULT_PROBE_TIMEOUT_MS + 2_000))
        .then((res) => parseAgyUsage(res.stdout || res.stderr, res.ok));
      break;
    case "codex":
      authPromise = runner(resolved, ["login", "status"], timeoutMs)
        .then((res) => parseCodexAuth(`${res.stdout}\n${res.stderr}`, res.ok));
      break;
    case "claude":
      authPromise = runner(resolved, ["auth", "status"], timeoutMs)
        .then((res) => parseClaudeAuth(res.stdout || res.stderr, res.ok));
      break;
    case "gemini":
      authPromise = Promise.resolve({
        authStatus: "unknown",
        detail: "CLI установлен · вход проверяется в терминале",
      });
      break;
    case "gemini-api":
      authPromise = runner(resolved, ["whoami"], timeoutMs)
        .then((res) => parseGeminiApiWhoami(`${res.stdout}\n${res.stderr}`, res.ok));
      break;
    case "opencode":
      authPromise = runner(resolved, ["auth", "list"], timeoutMs)
        .then((res) => parseOpenCodeAuth(`${res.stdout}\n${res.stderr}`, res.ok));
      break;
    case "kimi":
      authPromise = runner(resolved, ["provider", "list"], timeoutMs)
        .then((res) => parseKimiProviders(`${res.stdout}\n${res.stderr}`, res.ok));
      break;
    case "gh":
      authPromise = runner(resolved, ["auth", "status"], timeoutMs)
        .then((res) => parseGhAuthStatus(`${res.stdout}\n${res.stderr}`, res.ok));
      break;
    default:
      authPromise = Promise.resolve({
        authStatus: "unknown",
        detail: "Доступен в PATH",
      });
      break;
  }

  const [versionRes, auth] = await Promise.all([versionPromise, authPromise]);
  const version = parseVersionLine(`${versionRes.stdout}\n${versionRes.stderr}`);

  return {
    id: spec.id,
    name: spec.name,
    installed: true,
    command: resolved,
    ...(version ? { version } : {}),
    authStatus: auth.authStatus,
    ...(auth.account ? { account: auth.account } : {}),
    ...(auth.detail ? { detail: auth.detail } : {}),
    ...(spec.loginCommand ? { loginCommand: spec.loginCommand } : {}),
    ...(auth.quotas?.length ? { quotas: auth.quotas } : {}),
    latencyMs: Date.now() - started,
  };
}

export async function runCliDoctor(options: RunCliDoctorOptions = {}): Promise<CliDoctorReport> {
  const runner = options.runner ?? defaultProbeRunner;
  const loopbackFetch = options.loopbackFetch ?? fetchLoopback;
  const which = options.which ?? ((command: string) => Bun.which(command, { PATH: process.env.PATH }) ?? null);
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const requestedSet = options.ids?.length
    ? new Set(options.ids.map((id) => ID_ALIASES[id] ?? id))
    : null;
  const specs = requestedSet
    ? CLI_SPECS.filter((spec) => requestedSet.has(spec.id))
    : CLI_SPECS;

  const settled = await Promise.allSettled(
    specs.map((spec) => probeSpec(spec, runner, loopbackFetch, which, timeoutMs)),
  );

  const entries: CliDoctorEntry[] = settled.map((result, index) => {
    if (result.status === "fulfilled") return result.value;
    const spec = specs[index];
    return {
      id: spec.id,
      name: spec.name,
      installed: false,
      authStatus: "unknown",
      detail: "Ошибка проверки CLI",
      ...(spec.loginCommand ? { loginCommand: spec.loginCommand } : {}),
    };
  });

  return { checkedAt: Date.now(), entries };
}
