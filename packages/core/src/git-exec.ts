import { execFile, spawn } from "node:child_process";
import { devNull } from "node:os";
import { WorkspaceError } from "./workspace-files";

export const GIT_TIMEOUT_MS = 8_000;
export const MAX_GIT_OUTPUT = 2 * 1024 * 1024;
export const MAX_DIFF_BYTES = 512 * 1024;
export const MAX_PATHSPEC_BYTES = 16 * 1024;
export const DIFF_TRUNCATED = "\n[Diff truncated at 512 KiB]\n";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const gitFlags: readonly string[] = [
  "--no-pager",
  "--no-optional-locks",
  "--no-replace-objects",
  "-c", "core.fsmonitor=false",
  "-c", "diff.autoRefreshIndex=false",
  "-c", `core.hooksPath=${devNull}`,
  "-c", "submodule.recurse=false",
  "-c", "maintenance.auto=false",
];

export const diffFlags: readonly string[] = [
  "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", "--ignore-submodules=all",
];

export class GitExecError extends WorkspaceError {
  constructor(
    message: string,
    readonly exitCode?: string | number | null,
    readonly stderr = "",
  ) {
    super("IO", message);
  }
}

export interface GitExecOptions {
  input?: string;
  index?: string;
  allowDiff?: boolean;
  allowTruncation?: boolean;
  maxBuffer?: number;
  timeoutMs?: number;
  errorMessage?: string;
}

export interface GitExecOutput {
  stdout: Buffer;
  truncated: boolean;
}

export function gitEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^GIT_/iu.test(name)) delete env[name];
  }
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "",
    GIT_NO_LAZY_FETCH: "1",
    LC_ALL: "C",
    ...extra,
  };
}

export function execGit(root: string, args: readonly string[], options: GitExecOptions = {}): Promise<GitExecOutput> {
  const env = gitEnv(options.index === undefined ? undefined : { GIT_INDEX_FILE: options.index });
  const message = options.errorMessage ?? "Git command failed.";
  return new Promise((resolve, reject) => {
    const child = execFile("git", [...gitFlags, ...args], {
      cwd: root,
      env,
      encoding: "buffer",
      timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? MAX_GIT_OUTPUT,
      killSignal: "SIGKILL",
    }, (error, stdout, stderr) => {
      if (!error || (options.allowDiff && error.code === 1)) {
        resolve({ stdout, truncated: false });
      } else if (options.allowTruncation && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        resolve({ stdout, truncated: true });
      } else {
        reject(new GitExecError(message, error.code, stderr ? stderr.toString("utf8") : ""));
      }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  });
}

export function spawnGit(
  root: string,
  args: readonly string[],
  stdio: [number | "ignore", number | "ignore", number | "ignore"],
  options: { index?: string; timeoutMs?: number; errorMessage?: string } = {},
): Promise<void> {
  const env = gitEnv(options.index === undefined ? undefined : { GIT_INDEX_FILE: options.index });
  const message = options.errorMessage ?? "Git command failed.";
  return new Promise<void>((resolve, reject) => {
    const child = spawn("git", [...gitFlags, ...args], {
      cwd: root,
      env,
      stdio,
      timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    child.once("error", () => reject(new GitExecError(message)));
    child.once("close", (code) => code === 0 ? resolve() : reject(new GitExecError(message, code)));
  });
}

export function decode(bytes: Buffer | undefined): string | undefined {
  if (!bytes) return undefined;
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export function* splitNulRecords(bytes: Buffer): Generator<Buffer> {
  let offset = 0;
  for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, offset)) {
    yield bytes.subarray(offset, end);
    offset = end + 1;
  }
}

export function* nulRecords(bytes: Buffer): Generator<string | undefined> {
  for (const record of splitNulRecords(bytes)) yield decode(record);
}

export async function filterOverrides(root: string, errorMessage?: string): Promise<string[]> {
  let stdout: Buffer;
  try {
    ({ stdout } = await execGit(
      root,
      ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process|required)$"],
      { errorMessage },
    ));
  } catch (error) {
    if (error instanceof GitExecError && error.exitCode === 1) return [];
    throw error;
  }
  const overrides = new Set<string>();
  for (const name of nulRecords(stdout)) {
    if (!name || /[=\u0000-\u001f\u007f]/u.test(name)) {
      throw new GitExecError(errorMessage ?? "Git command failed.");
    }
    overrides.add(`${name}=${name.endsWith(".required") ? "false" : ""}`);
  }
  // Even read-only status and diff commands can invoke configured clean/smudge filters.
  return [...overrides].flatMap((option) => ["-c", option]);
}

export function exactPathspec(path: string, ignoreCase = false): string {
  // Force a wildcard match so Git does not also match the path as a directory prefix.
  // Escaping the first character and any glob syntax makes that match exact.
  return (ignoreCase ? ":(top,glob,icase)" : ":(top,glob)") + path.replace(/^.|[\\*?[\]]/gu, "\\$&");
}

export function* pathspecBatches(pathspecs: Iterable<string>, maxBytes = MAX_PATHSPEC_BYTES): Generator<string[]> {
  let batch: string[] = [];
  let bytes = 0;
  for (const pathspec of pathspecs) {
    const size = Buffer.byteLength(pathspec) + 1;
    if (batch.length && bytes + size > maxBytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(pathspec);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export function* groupedPathspecBatches(
  groups: Iterable<readonly string[]>,
  maxBytes = MAX_PATHSPEC_BYTES,
): Generator<string[]> {
  let batch: string[] = [];
  let bytes = 0;
  for (const group of groups) {
    const specs = group.map((path) => exactPathspec(path));
    const size = specs.reduce((sum, spec) => sum + Buffer.byteLength(spec) + 1, 0);
    if (batch.length && bytes + size > maxBytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(...specs);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export function boundedDiff(diff: string, truncated = false, maxBytes = MAX_DIFF_BYTES): string {
  const bytes = Buffer.from(diff, "utf8");
  if (!truncated && bytes.length <= maxBytes) return diff;
  let end = Math.min(bytes.length, maxBytes - Buffer.byteLength(DIFF_TRUNCATED));
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + DIFF_TRUNCATED;
}
