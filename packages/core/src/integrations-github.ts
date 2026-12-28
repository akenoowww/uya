import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import type {
  GitHubCheckoutResult, GitHubComment, GitHubCreatePrResult, GitHubFeed, GitHubItem,
  GitHubItemDetail, GitHubRepo, GitHubRunLog, GitHubStatusCheck, IntegrationsRpc,
} from "@ide/protocol";
import { cliEnv, spawnTarget } from "./agents";
import { stripAnsi } from "./cli-doctor";
import { gitStatus } from "./git";
import { terminateProcessTree } from "./process-utils";
import { RpcError } from "./validation";

const RESPONSE_LIMIT = 4 * 1024 * 1024;
const BOUNDED_TEXT_LIMIT = 32 * 1024;
const ghPaths: Record<GitHubFeed, string> = {
  issues: "issues?state=open&sort=updated&per_page=50",
  pulls: "pulls?state=open&sort=updated&per_page=25",
  actions: "actions/runs?per_page=25",
};

export function parseGitHubRemote(value: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100}?)(?:\.git)?\/?$/iu.exec(value.trim());
  if (!match || match[2] === "." || match[2] === "..") return null;
  return match[1] + "/" + match[2];
}

export async function readGitHubRepo(root: string): Promise<GitHubRepo> {
  const ghAvailable = !!Bun.which("gh");
  const git = Bun.which("git");
  if (!git) throw new RpcError(-32004, "Установите Git и добавьте его в PATH.");
  // Do not use get-url, which expands aliases, or return a raw URL containing credentials.
  // Respect the host's safe.directory rules but do not let env vars redirect the repository or config file.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^GIT_(?:DIR|COMMON_DIR|WORK_TREE|CONFIG)$/iu.test(key)));
  const repo = await new Promise<string | null>((resolve) => {
    execFile(git, ["--no-pager", "config", "--local", "--no-includes", "--get", "remote.origin.url"], {
      cwd: root, windowsHide: true, timeout: 4000, maxBuffer: 4096,
      env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" },
    }, (error, output) => resolve(error ? null : parseGitHubRemote(output)));
  });
  return { repo, ghAvailable };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function shortText(value: unknown, limit: number): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, limit) || undefined : undefined;
}

function ghEnv(cwd: string): NodeJS.ProcessEnv {
  return cliEnv({
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_DEBUG: "",
    GIT_TERMINAL_PROMPT: "0",
    NO_COLOR: "1",
  }, cwd);
}

function requireGhExecutable(): string {
  const gh = Bun.which("gh");
  if (!gh) throw new RpcError(-32004, "Установите GitHub CLI и выполните gh auth login в терминале.");
  return gh;
}

function classifyGhError(stderr: string, fallback: string): RpcError {
  const plain = stripAnsi(stderr).trim();
  if (/\b(?:not logged into|authentication|auth login|401|403|forbidden|bad credentials)\b/i.test(plain)) {
    return new RpcError(-32003, "GitHub CLI не авторизован или не хватает прав. Выполните gh auth login в терминале.");
  }
  if (/\b(?:not found|could not resolve|no pull requests found|404)\b/i.test(plain)) {
    return new RpcError(-32004, "Объект не найден в репозитории GitHub.");
  }
  if (/\balready exists\b/i.test(plain)) {
    return new RpcError(-32009, "Для этой ветки уже существует Pull Request.");
  }
  if (/\b(?:no commits between|must first push|head sha can't be blank|not a git repository)\b/i.test(plain)) {
    return new RpcError(-32009, "Не удалось создать PR: проверьте, что в ветке есть новые коммиты и она отправлена в origin.");
  }
  return new RpcError(-32011, fallback);
}

function decodeUtf8Bounded(buffer: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  if (buffer.byteLength <= maxBytes) {
    return { text: buffer.toString("utf8"), truncated: false };
  }
  let end = maxBytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return { text: buffer.subarray(0, end).toString("utf8"), truncated: true };
}

async function runGhBounded(
  args: string[],
  options: { cwd: string; timeoutMs?: number; maxBytes?: number; stdin?: string },
): Promise<{ ok: boolean; stdout: string; stderr: string; truncated: boolean; timedOut: boolean }> {
  const gh = requireGhExecutable();
  const maxBytes = options.maxBytes ?? BOUNDED_TEXT_LIMIT;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const target = spawnTarget(gh, args);

  return new Promise((resolve) => {
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outSize = 0;
    let errSize = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const child = spawn(target.command, target.args, {
      cwd: options.cwd,
      env: ghEnv(options.cwd),
      shell: target.shell,
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    const killChild = () => {
      if (child.pid) {
        void terminateProcessTree(child.pid, "SIGKILL", { env: cliEnv({}) });
      } else {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    };

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const outDecoded = decodeUtf8Bounded(Buffer.concat(outChunks), maxBytes);
      const errDecoded = decodeUtf8Bounded(Buffer.concat(errChunks), 8192);
      resolve({
        ok: !timedOut && (code === 0 || truncated),
        stdout: outDecoded.text,
        stderr: errDecoded.text,
        truncated: truncated || outDecoded.truncated,
        timedOut,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if (outSize <= maxBytes) {
        const take = Math.min(buf.byteLength, maxBytes - outSize + 1);
        outChunks.push(buf.subarray(0, take));
        outSize += take;
      }
      if (outSize > maxBytes && !truncated) {
        truncated = true;
        killChild();
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if (errSize < 8192) {
        const take = Math.min(buf.byteLength, 8192 - errSize);
        errChunks.push(buf.subarray(0, take));
        errSize += take;
      }
    });

    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

export function gitHubItems(feed: GitHubFeed, response: unknown): GitHubItem[] {
  const actions = feed === "actions";
  const entries = actions ? object(response).workflow_runs : response;
  if (!Array.isArray(entries)) throw new RpcError(-32011, "GitHub вернул неожиданный ответ.");
  const items: GitHubItem[] = [];
  for (const row of entries) {
    const data = object(row);
    if (feed === "issues" && data.pull_request) continue;
    const id = actions ? data.id : data.number;
    const title = shortText(actions ? data.display_title || data.name : data.title, 300);
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || !title) continue;
    items.push({
      id, title,
      author: shortText(object(actions ? data.actor : data.user).login, 100),
      updatedAt: shortText(data.updated_at, 40),
      branch: shortText(actions ? data.head_branch : object(data.head).ref, 100),
      status: actions ? shortText(data.conclusion || data.status, 32) : data.draft === true ? "draft" : "open",
    });
    if (items.length === 25) break;
  }
  return items;
}

export function normalizeGitHubItemDetail(
  kind: "issue" | "pull",
  raw: unknown,
  diff?: { text: string; truncated: boolean },
): GitHubItemDetail {
  const data = object(raw);
  const number = typeof data.number === "number" && Number.isSafeInteger(data.number) && data.number > 0 ? data.number : 0;
  const title = shortText(data.title, 300);
  if (!number || !title) throw new RpcError(-32011, "GitHub CLI вернул неполные данные.");

  const body = typeof data.body === "string" ? data.body.slice(0, 65_536) : "";
  const author = shortText(object(data.author).login, 100);
  const state = shortText(data.state, 32) ?? "OPEN";
  const rawUrl = typeof data.url === "string" ? data.url.trim() : "";
  const url = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(?:issues|pull)\/\d+$/iu.test(rawUrl)
    ? rawUrl
    : undefined;

  const labels: string[] = [];
  if (Array.isArray(data.labels)) {
    for (const rawLabel of data.labels) {
      const name = shortText(object(rawLabel).name, 80);
      if (name) labels.push(name);
      if (labels.length === 30) break;
    }
  }

  const comments: GitHubComment[] = [];
  if (Array.isArray(data.comments)) {
    const tail = data.comments.slice(-30);
    for (const rawComment of tail) {
      const entry = object(rawComment);
      const commentBody = typeof entry.body === "string" ? entry.body.trim().slice(0, 8192) : "";
      if (!commentBody) continue;
      comments.push({
        author: shortText(object(entry.author).login, 100) ?? "unknown",
        body: commentBody,
        createdAt: shortText(entry.createdAt, 40),
      });
    }
  }

  let checks: GitHubStatusCheck[] | undefined;
  if (kind === "pull" && Array.isArray(data.statusCheckRollup)) {
    checks = [];
    for (const rawCheck of data.statusCheckRollup) {
      const entry = object(rawCheck);
      const name = shortText(entry.name || entry.context, 120);
      if (!name) continue;
      const status = shortText(entry.status || entry.state, 32) ?? "UNKNOWN";
      const conclusion = shortText(entry.conclusion, 32);
      checks.push({ name, status, ...(conclusion ? { conclusion } : {}) });
      if (checks.length === 50) break;
    }
  }

  const intField = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

  return {
    kind,
    number,
    title,
    body,
    ...(author ? { author } : {}),
    state,
    ...(url ? { url } : {}),
    labels,
    comments,
    ...(kind === "pull" ? {
      headRefName: shortText(data.headRefName, 160),
      baseRefName: shortText(data.baseRefName, 160),
      additions: intField(data.additions),
      deletions: intField(data.deletions),
      changedFiles: intField(data.changedFiles),
      ...(checks ? { checks } : {}),
      ...(diff ? { diff: diff.text, diffTruncated: diff.truncated } : {}),
    } : {}),
  };
}

export function parseCreatedPrUrl(output: string, expectedRepo: string): GitHubCreatePrResult {
  const escaped = expectedRepo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`https:\\/\\/github\\.com\\/${escaped}\\/pull\\/(\\d+)`, "i").exec(output);
  if (match) {
    return { url: match[0], number: Number(match[1]) };
  }
  const generic = /https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}\/pull\/(\d+)/i.exec(output);
  if (generic) {
    return { url: generic[0], number: Number(generic[1]) };
  }
  throw new RpcError(-32011, "Pull Request создан, но не удалось прочитать его адрес.");
}

async function publicApi(endpoint: string): Promise<unknown> {
  const response = await fetch("https://api.github.com" + endpoint, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Uya" },
    signal: AbortSignal.timeout(12_000), redirect: "error", credentials: "omit",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status === 404) throw new RpcError(-32004, "Репозиторий недоступен. Для приватного проекта используйте GitHub CLI.");
    if ([403, 429].includes(response.status)) throw new RpcError(-32003, "GitHub ограничил доступ. Попробуйте позже или используйте GitHub CLI.");
    throw new RpcError(-32011, "GitHub API недоступен. Попробуйте позже.");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > RESPONSE_LIMIT) {
      await reader.cancel();
      throw new RpcError(-32011, "Ответ слишком большой. Откройте раздел на GitHub.");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function authenticatedApi(endpoint: string): Promise<unknown> {
  const gh = requireGhExecutable();
  // Authentication stays inside gh. Never pass the remote URL, a token or a shell command.
  const text = await new Promise<string>((resolve, reject) => {
    execFile(gh, ["api", "--hostname", "github.com", "--method", "GET", endpoint], {
      cwd: homedir(), timeout: 12_000, windowsHide: true, maxBuffer: RESPONSE_LIMIT,
      env: ghEnv(homedir()),
    }, (error, stdout) => {
      if (error) reject(new RpcError(-32003, "GitHub CLI не получил данные. Проверьте gh auth status и права на репозиторий."));
      else resolve(stdout);
    });
  });
  return JSON.parse(text);
}

export async function listGitHub(root: string, request: IntegrationsRpc["github.list"][0]): Promise<GitHubItem[]> {
  const { repo } = await readGitHubRepo(root);
  if (!repo || repo !== request.repo) throw new RpcError(-32009, "Адрес origin изменился. Откройте раздел заново.");
  const endpoint = "/repos/" + repo + "/" + ghPaths[request.feed];
  try {
    const data = request.access === "gh" ? await authenticatedApi(endpoint) : await publicApi(endpoint);
    return gitHubItems(request.feed, data);
  } catch (error) {
    if (error instanceof RpcError) throw error;
    throw new RpcError(-32011, "Не удалось прочитать ответ GitHub. Проверьте подключение и повторите попытку.");
  }
}

export async function getGitHubItemDetail(
  root: string,
  request: IntegrationsRpc["github.itemDetail"][0],
): Promise<GitHubItemDetail> {
  const { repo } = await readGitHubRepo(root);
  if (!repo) throw new RpcError(-32004, "Репозиторий GitHub не найден в origin.");

  const fields = request.kind === "pull"
    ? "number,title,body,author,state,url,comments,labels,headRefName,baseRefName,additions,deletions,changedFiles,statusCheckRollup"
    : "number,title,body,author,state,url,comments,labels";
  const subcommand = request.kind === "pull" ? "pr" : "issue";

  const viewPromise = runGhBounded(
    [subcommand, "view", String(request.number), "--repo", repo, "--json", fields],
    { cwd: homedir(), timeoutMs: 15_000, maxBytes: RESPONSE_LIMIT },
  );
  const diffPromise = request.kind === "pull" && request.includeDiff !== false
    ? runGhBounded(
      ["pr", "diff", String(request.number), "--repo", repo],
      { cwd: homedir(), timeoutMs: 15_000, maxBytes: BOUNDED_TEXT_LIMIT },
    )
    : Promise.resolve(null);

  const [viewRes, diffRes] = await Promise.all([viewPromise, diffPromise]);
  if (viewRes.timedOut) throw new RpcError(-32011, "Превышено время ожидания ответа от GitHub CLI.");
  if (!viewRes.ok) {
    throw classifyGhError(viewRes.stderr, "Не удалось загрузить детали из GitHub CLI.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(viewRes.stdout);
  } catch {
    throw new RpcError(-32011, "GitHub CLI вернул некорректный JSON.");
  }

  const diff = diffRes && diffRes.ok
    ? { text: stripAnsi(diffRes.stdout), truncated: diffRes.truncated }
    : undefined;

  return normalizeGitHubItemDetail(request.kind, parsed, diff);
}

export async function getGitHubRunLog(
  root: string,
  request: IntegrationsRpc["github.runLog"][0],
): Promise<GitHubRunLog> {
  const { repo } = await readGitHubRepo(root);
  if (!repo) throw new RpcError(-32004, "Репозиторий GitHub не найден в origin.");

  const result = await runGhBounded(
    ["run", "view", String(request.runId), "--repo", repo, "--log-failed"],
    { cwd: homedir(), timeoutMs: 18_000, maxBytes: BOUNDED_TEXT_LIMIT },
  );
  if (result.timedOut) throw new RpcError(-32011, "Превышено время ожидания логов GitHub Actions.");
  if (!result.ok) {
    if (/\b(?:is still in progress|still running)\b/i.test(result.stderr)) {
      throw new RpcError(-32009, "Запуск ещё выполняется — логи ошибок пока недоступны.");
    }
    throw classifyGhError(result.stderr, "Не удалось получить лог ошибок запуска GitHub Actions.");
  }
  return {
    runId: request.runId,
    log: stripAnsi(result.stdout).trim(),
    truncated: result.truncated,
  };
}

export async function checkoutGitHubPr(
  root: string,
  request: IntegrationsRpc["github.checkoutPr"][0],
): Promise<GitHubCheckoutResult> {
  const { repo } = await readGitHubRepo(root);
  if (!repo) throw new RpcError(-32004, "Репозиторий GitHub не найден в origin.");

  const current = await gitStatus(root);
  if (!current.isRepo) throw new RpcError(-32004, "Папка не является Git-репозиторием.");
  if (current.conflictedCount) {
    throw new RpcError(-32009, "Сначала разрешите конфликты слияния в рабочем дереве.");
  }
  if (current.changes.length > 0) {
    throw new RpcError(-32009, "В рабочем дереве есть несохранённые изменения. Сохраните их в коммит или stash перед переключением на PR.");
  }

  const result = await runGhBounded(
    ["pr", "checkout", String(request.number), "--repo", repo],
    { cwd: root, timeoutMs: 25_000, maxBytes: 16_384 },
  );
  if (result.timedOut) throw new RpcError(-32011, "Превышено время ожидания переключения на ветку PR.");
  if (!result.ok) {
    throw classifyGhError(result.stderr, "Не удалось переключиться на ветку Pull Request.");
  }

  const updated = await gitStatus(root);
  return {
    number: request.number,
    ...(updated.branch ? { branch: updated.branch } : {}),
  };
}

export async function createGitHubPr(
  root: string,
  request: IntegrationsRpc["github.createPr"][0],
): Promise<GitHubCreatePrResult> {
  const { repo } = await readGitHubRepo(root);
  if (!repo) throw new RpcError(-32004, "Репозиторий GitHub не найден в origin.");

  const current = await gitStatus(root);
  if (!current.isRepo) throw new RpcError(-32004, "Папка не является Git-репозиторием.");

  const args = [
    "pr", "create",
    `--repo=${repo}`,
    `--title=${request.title.trim()}`,
    "--body-file", "-",
  ];
  if (request.base) args.push(`--base=${request.base}`);
  if (request.draft) args.push("--draft");

  const result = await runGhBounded(args, {
    cwd: root,
    timeoutMs: 25_000,
    maxBytes: 16_384,
    stdin: request.body,
  });
  if (result.timedOut) throw new RpcError(-32011, "Превышено время ожидания создания Pull Request.");
  if (!result.ok) {
    throw classifyGhError(result.stderr, "Не удалось создать Pull Request через GitHub CLI.");
  }
  return parseCreatedPrUrl(result.stdout, repo);
}
