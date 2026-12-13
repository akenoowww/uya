const ANSI_ESCAPE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
const MAX_LINES = 160;
const MAX_CHARS = 32 * 1024;

interface SessionBuffer {
  title: string;
  lines: string[];
  workspace: string | null;
}

const sessions = new Map<string, SessionBuffer>();

/** ConPTY can ask xterm for a cursor report before pty_open resolves. Dropping
 * the early reply blocks the Windows CLI at startup. Drain in arrival order,
 * and discard any pending writes when this particular PTY closes. */
export function terminalInput(
  send: (id: string, data: string) => Promise<void>,
  report: (error: unknown) => void,
) {
  let id: string | undefined;
  let ended = false;
  let queued: string[] = [];
  let writes = Promise.resolve();
  function write(data: string) {
    if (ended || !data) return;
    if (id === undefined) {
      queued.push(data);
      return;
    }
    const sessionId = id;
    writes = writes.then(() => ended ? undefined : send(sessionId, data)).catch((error) => {
      if (!ended) report(error);
    });
  }
  return {
    write,
    start(sessionId: string) {
      if (ended || id !== undefined) return;
      id = sessionId;
      queued.forEach(write);
      queued = [];
    },
    end() {
      ended = true;
      queued = [];
    },
  };
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function recordTerminalOutput(sessionId: string, title: string, chunk: string, workspace: string | null = null) {
  const clean = stripAnsi(chunk);
  if (!clean) return;
  const entry = sessions.get(sessionId) ?? { title, lines: [""], workspace };
  entry.title = title;
  const parts = clean.split("\n");
  entry.lines[entry.lines.length - 1] += parts[0];
  for (let i = 1; i < parts.length; i++) {
    entry.lines.push(parts[i]);
  }
  if (entry.lines.length > MAX_LINES) {
    entry.lines = entry.lines.slice(-MAX_LINES);
  }
  sessions.delete(sessionId);
  sessions.set(sessionId, entry);
}

export function clearTerminalSession(sessionId: string) {
  sessions.delete(sessionId);
}

export function readLatestTerminalOutput(maxLines = 80, workspace: string | null = null): { title: string; text: string } | null {
  const entry = [...sessions.values()].findLast((session) => session.workspace === workspace);
  if (!entry) return null;
  const trimmed = entry.lines.slice(-maxLines).join("\n").trim();
  if (!trimmed) return null;
  const text = trimmed.length > MAX_CHARS ? trimmed.slice(-MAX_CHARS) : trimmed;
  return { title: entry.title, text };
}

export function hasTerminalOutput(workspace: string | null = null): boolean {
  return readLatestTerminalOutput(10, workspace) !== null;
}
