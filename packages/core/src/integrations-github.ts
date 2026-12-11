import { execFile } from "node:child_process";
import { homedir } from "node:os";
import type { GitHubFeed, GitHubItem, GitHubRepo, IntegrationsRpc } from "@ide/protocol";
import { RpcError } from "./validation";

const RESPONSE_LIMIT = 4 * 1024 * 1024;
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
  const gh = Bun.which("gh");
  if (!gh) throw new RpcError(-32004, "Установите GitHub CLI и выполните gh auth login в терминале.");
  // Authentication stays inside gh. Never pass the remote URL, a token or a shell command.
  const text = await new Promise<string>((resolve, reject) => {
    execFile(gh, ["api", "--hostname", "github.com", "--method", "GET", endpoint], {
      cwd: homedir(), timeout: 12_000, windowsHide: true, maxBuffer: RESPONSE_LIMIT,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_DEBUG: "" },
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
