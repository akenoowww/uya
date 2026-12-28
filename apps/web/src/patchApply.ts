import type { RpcCall, TextFile, WorkspaceEdit } from "@ide/protocol";
import type { EditorDrafts } from "./editorDrafts";

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
  oldNoNewline?: boolean;
  newNoNewline?: boolean;
}

export interface ParsedPatch {
  targetPath?: string;
  isNewFile?: boolean;
  hunks: PatchHunk[];
}

export interface MultiFilePatchEntry {
  path: string;
  diff: string;
  isNewFile?: boolean;
}

export function checkEditorDraft(drafts: EditorDrafts, root: string, path: string) {
  const draft = drafts.get(`${root}\0${path}`);
  if (draft && (draft.pendingSave || draft.text !== draft.baseline.text)) {
    throw new Error(`Сначала сохраните изменения в редакторе: ${path}`);
  }
}

export async function applySelectedFiles(
  api: RpcCall, workspacePath: string, entries: MultiFilePatchEntry[],
  state: {
    completed: ReadonlySet<string>;
    selections: ReadonlyMap<string, ReadonlySet<number>>;
    revisions: ReadonlyMap<string, string | null>;
    edits: ReadonlyMap<string, { text: string; rev: string | null }>;
    drafts: EditorDrafts;
  },
) {
  // Capture the user's choices before any reads. A tab may be hidden or replaced mid-request.
  const selected = entries.flatMap(({ path, diff, isNewFile }) => {
    const selection = state.selections.get(path);
    if (state.completed.has(path) || selection?.size === 0) return [];
    return [{ path, diff, isNewFile, selection: selection && new Set(selection),
      manual: state.edits.get(path), reviewed: state.revisions.get(path) }];
  });
  const edits: WorkspaceEdit[] = [];
  for (const { path, diff, isNewFile, selection, manual, reviewed } of selected) {
    const file = await readPatchSource(api, workspacePath, path, isNewFile);
    const revision = file?.revision ?? null;
    if ((reviewed !== undefined && reviewed !== revision) || (manual && manual.rev !== revision)) {
      throw new Error(`${path} изменился. Перезагрузите патч.`);
    }
    const applied = manual ? { ok: true as const, text: manual.text } : applyUnifiedDiff(file?.text ?? "", diff, selection);
    if (!applied.ok) throw new Error(`${path}: ${applied.error}`);
    edits.push({ path, text: applied.text, revision });
  }
  if (!edits.length) return [];
  for (const { path } of edits) checkEditorDraft(state.drafts, workspacePath, path);
  await api("workspace.applyEdits", { workspacePath, edits });
  return edits.map(({ path }) => path);
}

export async function readPatchSource(
  api: RpcCall, workspacePath: string, path: string, isNewFile = false,
): Promise<TextFile | null> {
  let file: TextFile;
  try {
    file = await api("workspace.read", { path, workspacePath });
  } catch (error) {
    if (isNewFile && error instanceof Error && "code" in error && error.code === -32004) return null;
    throw error;
  }
  if (isNewFile) throw new Error(`Cannot create "${path}" because it already exists.`);
  return file;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const SHELL_LANGUAGES = new Set([
  "sh", "shell", "bash", "zsh", "fish", "console", "shellsession", "powershell", "pwsh", "ps1", "cmd", "bat",
]);

export function isShellLanguage(language: string | undefined): boolean {
  if (!language) return false;
  const base = language.toLowerCase().split(":")[0]?.trim() ?? "";
  return SHELL_LANGUAGES.has(base);
}

export function isUnifiedDiff(language: string | undefined, code: string): boolean {
  const lang = (language ?? "").toLowerCase();
  if (lang === "diff" || lang === "patch") return true;
  return HUNK_HEADER.test(code) || /^diff --git |^--- [^\n]+\n\+\+\+ [^\n]+\n@@ /m.test(code);
}

export function extractTargetPath(language: string | undefined, code: string): string | undefined {
  const plusMatch = /^\+\+\+ (?:b\/)?([^\t\r\n]+)/m.exec(code.split(/^@@ /m, 1)[0]);
  if (plusMatch?.[1] && plusMatch[1] !== "/dev/null") {
    return normalizeCandidatePath(plusMatch[1]);
  }
  const firstLine = code.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const commentMatch = /^(?:\/\/|#|\/\*|<!--|--)\s*(?:file:\s*)?([A-Za-z0-9._/-]+\.[A-Za-z0-9]+)(?:\s*(?:\*\/|-->))?$/.exec(firstLine);
  if (commentMatch?.[1]) {
    return normalizeCandidatePath(commentMatch[1]);
  }
  if (language && language.includes(":") && !language.includes(" ")) {
    const candidate = language.slice(language.indexOf(":") + 1);
    return normalizeCandidatePath(candidate);
  }
  return undefined;
}

function normalizeCandidatePath(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").replace(/^\.\//, "");
  if (!cleaned || cleaned.startsWith("/") || cleaned.includes("..") || cleaned.includes("\\") || /^[a-z]:/i.test(cleaned)) return undefined;
  return cleaned;
}

const NO_NEWLINE = "\\ No newline at end of file";

function readHunk(lines: string[], index: number): { hunk: PatchHunk; next: number } | null {
  const match = HUNK_HEADER.exec(lines[index++]);
  if (!match) return null;
  const hunk: PatchHunk = {
    oldStart: Number(match[1]), oldLines: Number(match[2] ?? 1),
    newStart: Number(match[3]), newLines: Number(match[4] ?? 1),
    lines: [],
  };
  const { oldStart, oldLines, newStart, newLines } = hunk;
  if (![oldStart, oldLines, newStart, newLines].every(Number.isSafeInteger)
    || (!oldStart && oldLines) || (!newStart && newLines) || (!oldLines && !newLines)) return null;

  // Only the counts distinguish "--- old" and "+++ new" in the body from file headers.
  let oldLeft = oldLines;
  let newLeft = newLines;
  while (oldLeft || newLeft) {
    const line = lines[index++];
    const prefix = line?.[0];
    if (prefix !== " " && prefix !== "-" && prefix !== "+") return null;
    if (prefix !== "+") oldLeft--;
    if (prefix !== "-") newLeft--;
    if (oldLeft < 0 || newLeft < 0) return null;
    hunk.lines.push(line);
    if (lines[index] === NO_NEWLINE) {
      if (prefix !== "+") hunk.oldNoNewline = true;
      if (prefix !== "-") hunk.newNoNewline = true;
      if ((hunk.oldNoNewline && oldLeft) || (hunk.newNoNewline && newLeft)) return null;
      index++;
    }
  }
  return { hunk, next: index };
}

function parseSections(diffText: string): Array<ParsedPatch & { diff: string }> | null {
  const lines = diffText.replace(/\r\n/g, "\n").split("\n");
  const files: Array<ParsedPatch & { diff: string }> = [];
  const paths = new Set<string>();
  let index = 0;
  while (index < lines.length) {
    if (!lines[index]) {
      index++;
      continue;
    }
    const start = index;
    const git = lines[index].startsWith("diff --git ");
    if (git) {
      index++;
      while (/^(?:index |new file mode )/.test(lines[index])) index++;
    }

    let targetPath: string | undefined;
    let isNewFile = false;
    if (lines[index]?.startsWith("--- ")) {
      const oldName = lines[index++].slice(4).split("\t")[0].trim();
      if (!lines[index]?.startsWith("+++ ")) return null;
      const newName = lines[index++].slice(4).split("\t")[0].trim();
      isNewFile = oldName === "/dev/null";
      const prefixed = oldName !== newName && (isNewFile || oldName.startsWith("a/")) && newName.startsWith("b/");
      targetPath = normalizeCandidatePath(prefixed ? newName.slice(2) : newName);
      // The editor can create and update files. Reject the entire set for any other operation.
      if (!targetPath || paths.has(targetPath)
        || (!isNewFile && normalizeCandidatePath(prefixed ? oldName.slice(2) : oldName) !== targetPath)) return null;
      paths.add(targetPath);
    } else if (git || files.length) {
      return null;
    }

    const hunks: PatchHunk[] = [];
    while (lines[index]?.startsWith("@@")) {
      const result = readHunk(lines, index);
      if (!result || (isNewFile && (result.hunk.oldStart !== 0 || result.hunk.oldLines !== 0))) return null;
      hunks.push(result.hunk);
      index = result.next;
    }
    if (!hunks.length || (!targetPath && lines.slice(index).some(Boolean))) return null;
    files.push({ targetPath, isNewFile, hunks, diff: lines.slice(start, index).join("\n") });
  }
  return files.length ? files : null;
}

export function parseMultiFileUnifiedDiff(diffText: string): MultiFilePatchEntry[] {
  const files = parseSections(diffText);
  if (!files?.[0].targetPath) return [];
  return files.map(({ targetPath, diff, isNewFile }) => ({ path: targetPath!, diff, isNewFile }));
}

export function parseUnifiedDiff(diffText: string): ParsedPatch | null {
  const files = parseSections(diffText);
  return files?.length === 1 ? files[0] : null;
}

function findHunkStart(source: string[], hint: number, expected: string[], minimum: number): number {
  const last = source.length - expected.length;
  const matches = (at: number) => at >= minimum && at <= last
    && expected.every((line, index) => line === source[at + index]);
  if (matches(hint)) return hint;
  if (!expected.length) return -1;

  // Relocate only when the context identifies one unambiguous position.
  let found = -1;
  for (let index = minimum; index <= last; index++) {
    if (!matches(index)) continue;
    if (found !== -1) return -1;
    found = index;
  }
  return found;
}

export function applyUnifiedDiff(original: string, diffText: string, selected?: ReadonlySet<number>): { ok: true; text: string } | { ok: false; error: string } {
  const parsed = parseUnifiedDiff(diffText);
  if (!parsed) return { ok: false, error: "Expected one complete text patch for a single file." };
  if (parsed.isNewFile && original) return { ok: false, error: "The new file already exists." };

  const eol = original.match(/\r?\n/)?.[0] ?? "\n";
  const source = original ? original.split(/\r?\n/) : [];
  let finalNewline = original.endsWith("\n");
  if (finalNewline) source.pop();

  // Hunk positions refer to the original file, even when earlier hunks changed its length.
  const output: string[] = [];
  let cursor = 0;
  let drift = 0;
  let previousEnd = 0;
  if (selected && [...selected].some((index) => !Number.isInteger(index) || !parsed.hunks[index])) {
    return { ok: false, error: "Unknown patch fragment." };
  }
  for (const [index, hunk] of parsed.hunks.entries()) {
    if (selected && !selected.has(index)) continue;
    const expected = hunk.lines.filter((line) => line[0] !== "+").map((line) => line.slice(1));
    const anchor = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const start = findHunkStart(source, anchor + drift, expected, cursor);
    const end = start + hunk.oldLines;
    if (anchor < previousEnd || start < 0 || (hunk.oldNoNewline && original.endsWith("\n"))
      || ((hunk.oldNoNewline || hunk.newNoNewline) && (end !== source.length || hunk !== parsed.hunks.at(-1)))) {
      return { ok: false, error: `Hunk at line ${hunk.oldStart} does not match the current file unambiguously.` };
    }
    while (cursor < start) output.push(source[cursor++]);
    for (const line of hunk.lines) {
      if (line[0] !== "-") output.push(line.slice(1));
    }
    if (end === source.length) finalNewline = !hunk.newNoNewline;
    cursor = end;
    previousEnd = anchor + hunk.oldLines;
    drift = start - anchor;
  }
  while (cursor < source.length) output.push(source[cursor++]);
  return { ok: true, text: output.join(eol) + (finalNewline && output.length ? eol : "") };
}
