import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { drainCliDiagnostics, type CliDiagnostic } from "./cli-diagnostics";
import { promptForCli } from "./conversation";
import { terminateProcessTree } from "./process-utils";
import { AdapterError, type AdapterRequest, type Usage } from "./provider-adapter";

export class CliResponseError extends Error {
  constructor(message: string, readonly diagnostic?: CliDiagnostic) {
    super(message);
  }
}

export type CliDialog = (write: (packet: unknown) => void, ready: () => void) => (line: string) => boolean;

interface CliInvocation {
  args: string[];
  command?: string;
  cwd?: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  replaceEnv?: boolean;
  diagnosticArgs?: readonly string[];
  stdin?: string;
  useSingleTurnPrompt?: boolean;
  encode?: (text: string) => string;
  parse?: (line: string) => boolean;
  dialog?: CliDialog;
}

export type CliPrepare = (
  request: AdapterRequest,
  scratchDir: string,
  usage: Usage,
) => CliInvocation | Promise<CliInvocation>;

export function cliEnv(extra: NodeJS.ProcessEnv | undefined, cwd?: string): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.IDE_SESSION_TOKEN;
  delete env.IDE_DATA_DIR;
  delete env.IDE_MANAGED_SIDECAR;
  delete env.IDE_DEV_ORIGIN;
  delete env.OLDPWD;
  if (cwd !== undefined) env.PWD = cwd;
  else if (!extra || !Object.hasOwn(extra, "PWD")) delete env.PWD;
  return env;
}

async function* decode(stream: NodeJS.ReadableStream): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    yield typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
  }
  const remainder = decoder.decode();
  if (remainder) yield remainder;
}

async function* lines(stream: NodeJS.ReadableStream): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of decode(stream)) {
    buffer += chunk;
    let offset = 0;
    for (let next = buffer.indexOf("\n"); next !== -1; next = buffer.indexOf("\n", offset)) {
      if (next - offset > 2_000_000) throw new AdapterError("A CLI event exceeded the output limit.");
      yield buffer.slice(offset, next);
      offset = next + 1;
    }
    buffer = buffer.slice(offset);
    if (buffer.length > 2_000_000) throw new AdapterError("A CLI event exceeded the output limit.");
  }
  if (buffer.trim()) yield buffer;
}

function quoteCmdArg(value: string): string {
  if (/[&|<>^%!"\r\n]/.test(value)) {
    throw new AdapterError("The CLI argument contains characters unsupported by Windows command shims.");
  }
  return !value || /\s/.test(value) ? `"${value}"` : value;
}

export function spawnTarget(executable: string, args: string[]): { command: string; args: string[]; shell: boolean } {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable)) {
    return {
      command: quoteCmdArg(executable),
      args: args.map(quoteCmdArg),
      shell: true,
    };
  }
  return { command: executable, args, shell: false };
}

function terminateCli(child: ChildProcess): void {
  if (child.pid) {
    void terminateProcessTree(child.pid, "SIGKILL", { env: cliEnv({}) }).then((stopped) => {
      if (!stopped && child.exitCode === null && child.signalCode === null) {
        if (process.platform === "win32") child.kill();
        else child.kill("SIGKILL");
      }
    });
    return;
  }
  if (process.platform === "win32") child.kill();
  else child.kill("SIGKILL");
}

async function readCliResponse(
  request: AdapterRequest, stdout: NodeJS.ReadableStream, parse: CliInvocation["parse"],
): Promise<{ finished: boolean; failure?: CliResponseError }> {
  let finished = false;
  let failure: CliResponseError | undefined;
  if (parse) {
    for await (const line of lines(stdout)) {
      request.signal.throwIfAborted();
      if (failure) continue;
      try {
        finished = parse(line) || finished;
      } catch (error) {
        if (!(error instanceof CliResponseError)) throw error;
        failure = error;
      }
    }
  } else {
    for await (const text of decode(stdout)) {
      request.signal.throwIfAborted();
      finished ||= Boolean(text.trim());
      request.output.raw(JSON.stringify({ type: "text", text }));
      request.output.emit("text", text);
    }
  }
  return { finished, failure };
}

function cliStdin(request: AdapterRequest, invocation: CliInvocation): string {
  if (invocation.stdin !== undefined) return invocation.stdin;
  const input = invocation.useSingleTurnPrompt ? request.prompt : promptForCli(request.prompt, request.messages);
  return invocation.encode ? invocation.encode(input) : input;
}

async function executeCli(request: AdapterRequest, invocation: CliInvocation, command: string, cwd: string): Promise<void> {
  const { provider, signal } = request;
  const stdin = invocation.dialog ? "" : cliStdin(request, invocation);
  const env = invocation.replaceEnv ? invocation.env : cliEnv(invocation.env, cwd);
  const group = process.platform !== "win32";
  const target = spawnTarget(invocation.command ?? command, invocation.args);
  const child = spawn(target.command, target.args, {
    cwd, env, detached: group, shell: target.shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const diagnostic = drainCliDiagnostics(child.stderr, invocation.diagnosticArgs ?? invocation.args);
  const close = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", (code) => resolve(code));
  });
  const terminate = () => {
    if (!child.stdin.destroyed) child.stdin.destroy();
    terminateCli(child);
  };
  signal.addEventListener("abort", terminate, { once: true });
  if (signal.aborted) terminate();
  child.stdin.on("error", () => undefined);

  let startup: ReturnType<typeof setTimeout> | undefined;
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  let startupExpired = false;
  try {
    let parse = invocation.parse;
    if (invocation.dialog) {
      // A duplex CLI needs stdin until the final result, including any replies
      // to requests made while stdout continues to stream.
      startup = setTimeout(() => { startupExpired = true; terminate(); }, 15_000);
      const handle = invocation.dialog((packet) => {
        if (!ended && !signal.aborted && child.stdin.writable) child.stdin.write(JSON.stringify(packet) + "\n");
      }, () => {
        clearTimeout(startup);
        request.output.submitted?.();
      });
      parse = (line) => {
        if (ended) return false;
        try {
          ended = handle(line);
          return ended;
        } catch (error) {
          ended = true;
          throw error;
        } finally {
          if (ended) {
            clearTimeout(startup);
            child.stdin.end();
            cleanup = setTimeout(terminate, 2500);
          }
        }
      };
    } else child.stdin.end(stdin);
    const { finished, failure } = await readCliResponse(request, child.stdout, parse);
    const code = await close;
    signal.throwIfAborted();
    if (startupExpired) throw new AdapterError(`${provider.name} не ответил при запуске интерактивного протокола.`);
    if (failure || (code !== 0 && !ended) || !finished) {
      const issue = failure?.diagnostic ?? await diagnostic;
      const reason = issue?.message ?? failure?.message;
      const fallback = code === 0 ? `${provider.name} did not return a complete structured response.`
        : `${provider.name} stopped before completing the run. Check login and CLI compatibility in Terminal.`;
      const modelIssue = issue?.kind === "model-account" || issue?.kind === "model-unavailable" ? issue.kind : undefined;
      throw new AdapterError(reason ?? fallback, code ?? undefined, modelIssue);
    }
  } finally {
    ended = true;
    if (invocation.dialog) request.output.setSteering?.(undefined);
    clearTimeout(startup);
    clearTimeout(cleanup);
    signal.removeEventListener("abort", terminate);
    if (child.exitCode === null) terminate();
    await close;
    await diagnostic;
  }
}

export async function runCli(request: AdapterRequest, prepare: CliPrepare): Promise<Usage> {
  const { command } = request.provider;
  if (!command) throw new AdapterError("This provider has no executable for structured runs.");

  const scratchDir = await mkdtemp(join(tmpdir(), "uya-run-"));
  const usage: Usage = {};
  try {
    const invocation = await prepare(request, scratchDir, usage);
    request.signal.throwIfAborted();
    // Only the run's scratch tree is owned by the launcher and removed below.
    const configPath = relative(scratchDir, invocation.configDir ?? scratchDir);
    if (isAbsolute(configPath) || configPath === ".." || configPath.startsWith(`..${sep}`)) {
      throw new AdapterError("CLI configuration must be generated in the run scratch directory.");
    }
    const spawnCwd = invocation.cwd ?? scratchDir;
    await executeCli(request, invocation, command, spawnCwd);
    return usage;
  } finally {
    await rm(scratchDir, { force: true, recursive: true }).catch(() => undefined);
  }
}
