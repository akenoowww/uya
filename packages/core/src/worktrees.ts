import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rename, rm, rmdir, symlink, unlink, type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type {
  ArenaApplyResult, ArenaPruneResult, ArenaSlot, ArenaSlotFileStat, ArenaSlotInput, ArenaSummary, ArenaVerifySummary,
  ArenaWorktreeHealth, GitDiffResult, GitFileStatus,
} from "@ide/protocol";
import {
  boundedDiff, decode, diffFlags, exactPathspec, execGit, filterOverrides, GitExecError,
  type GitExecOptions, type GitExecOutput, groupedPathspecBatches, MAX_DIFF_BYTES, nulRecords, spawnGit, splitNulRecords,
} from "./git-exec";
import { RpcError } from "./validation";
import {
  canonicalDirectory, isProtectedRelativePath, MAX_TEXT_BYTES, readText, relativePath, WorkspaceError,
} from "./workspace-files";

export interface ArenaStore {
  saveArena(arena: ArenaSummary): void;
  getArena(id: string): ArenaSummary | undefined;
  listArenas(workspacePath?: string, limit?: number): ArenaSummary[];
}

export interface ArenaCheckpointHook {
  createCheckpoint(workspacePath: string, label: string): Promise<{ id: string }>;
}

/** In-process ownership for the whole approved workflow, including the gaps between runs. */
export interface ArenaTaskSlot {
  readonly arenaId: string;
  readonly slotId: string;
  readonly worktreePath: string;
  release(): void;
}

const ARENA_GIT_ERROR = "Git could not complete the arena operation.";
const renameFlags = ["--find-renames=100%"];
const patchFlags = ["--patch", "--src-prefix=a/", "--dst-prefix=b/"];
const DEPENDENCY_CACHE_DIRS = ["node_modules", ".venv", "venv"] as const;
const DEPENDENCY_CACHE_NAMES: ReadonlySet<string> = new Set(DEPENDENCY_CACHE_DIRS);
const DEPENDENCY_LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

type DependencyCache = { name: string; sourcePath: string };

type GitOptions = Pick<GitExecOptions, "input" | "index" | "allowDiff" | "allowTruncation">;
type GitRepository = { root: string; overrides: string[] };
type Project = { workspacePath: string; prefix: string; repo: GitRepository };

function git(repo: GitRepository, args: string[], options: GitOptions = {}): Promise<GitExecOutput> {
  return execGit(repo.root, [...repo.overrides, ...args], { ...options, errorMessage: ARENA_GIT_ERROR });
}

function gitWithFile(repo: GitRepository, args: string[], input: number | "ignore", output: number | "ignore") {
  return spawnGit(repo.root, [...repo.overrides, ...args], [input, output, "ignore"], { errorMessage: ARENA_GIT_ERROR });
}

async function gitLine(repo: GitRepository, args: string[], options?: GitOptions): Promise<string> {
  return (await git(repo, args, options)).stdout.toString("utf8").replace(/\r?\n$/u, "");
}

function gitExit(error: unknown, code: number): boolean {
  return error instanceof GitExecError && error.exitCode === code;
}

async function repository(root: string): Promise<GitRepository> {
  return { root, overrides: await filterOverrides(root, ARENA_GIT_ERROR) };
}

function safePath(path: string): string[] {
  const parts = relativePath(path);
  if (isProtectedRelativePath(path)) throw new WorkspaceError("FORBIDDEN", "This path is protected.");
  return parts;
}

function allowedPath(path: string | undefined): path is string {
  try { return path !== undefined && !isProtectedRelativePath(path); } catch (error) {
    if (!(error instanceof WorkspaceError)) throw error;
    return false;
  }
}

async function projectFor(input: string): Promise<Project> {
  const workspacePath = await canonicalDirectory(input);
  const topLevel = await gitLine({ root: workspacePath, overrides: [] }, ["rev-parse", "--show-toplevel"])
    .catch((error: unknown) => {
      if (!gitExit(error, 128)) throw error;
      throw new WorkspaceError("INVALID_INPUT", "Choose a Git working tree for the arena.");
    });
  const root = await canonicalDirectory(topLevel);
  const subdir = relative(root, workspacePath).split(sep).join("/");
  if (subdir) safePath(subdir);
  return { workspacePath, prefix: subdir ? `${subdir}/` : "", repo: await repository(root) };
}

async function requireCanonical(path: string): Promise<void> {
  if (await canonicalDirectory(path) !== path) throw new WorkspaceError("FORBIDDEN", "The arena folder has moved.");
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  return lstat(path).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
    return undefined;
  });
}

async function directoryAt(parent: string, name: string, create = false): Promise<string | undefined> {
  const path = join(parent, name);
  const stats = await statIfPresent(path);
  if (stats?.isDirectory()) return path;
  if (stats) throw new WorkspaceError("FORBIDDEN", "An arena folder has been replaced.");
  if (!create) return undefined;
  await mkdir(path, { mode: 0o700 });
  return path;
}

type Location = { path: string; stats?: Stats };
type RegularFile = { path: string; stats: Stats };

function isRegular(stats: Stats | undefined): stats is Stats {
  return !!stats?.isFile() && (process.platform === "win32" ? stats.nlink <= 1 : stats.nlink === 1);
}

function unsafeFile(): WorkspaceError {
  return new WorkspaceError("FORBIDDEN", "Arena changes must use regular files without links.");
}

async function locate(root: string, path: string): Promise<Location> {
  const parts = safePath(path);
  let absolute = root;
  for (const [index, part] of parts.entries()) {
    absolute = join(absolute, part);
    const stats = await statIfPresent(absolute);
    if (stats?.isSymbolicLink()) throw unsafeFile();
    if (index === parts.length - 1) return { path: absolute, stats };
    if (!stats?.isDirectory()) return { path: join(root, ...parts) };
  }
  throw new WorkspaceError("INVALID_INPUT", "Enter a file path relative to the project.");
}

async function ensureParents(root: string, parts: string[], onCreate?: (path: string) => void): Promise<void> {
  let directory = root;
  for (const part of parts) {
    directory = join(directory, part);
    const stats = await statIfPresent(directory);
    if (stats?.isDirectory()) continue;
    if (stats) throw new WorkspaceError("CONFLICT", "An arena change conflicts with an existing file or link.");
    await mkdir(directory, { mode: 0o755 });
    onCreate?.(directory);
  }
}

function sameFile(a: Stats | undefined, b: Stats | undefined): boolean {
  if (!a || !b) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function changedOnDisk(): WorkspaceError {
  return new WorkspaceError("CONFLICT", "A file changed while applying the arena changes.");
}

async function copyBytes(input: FileHandle, output: FileHandle, size: number): Promise<void> {
  const chunk = Buffer.alloc(Math.min(size, 64 * 1024));
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, size - offset), offset);
    if (!bytesRead) throw changedOnDisk();
    for (let written = 0; written < bytesRead;) {
      const { bytesWritten } = await output.write(chunk, written, bytesRead - written, offset + written);
      if (!bytesWritten) throw new WorkspaceError("IO", "The arena file could not be written.");
      written += bytesWritten;
    }
    offset += bytesRead;
  }
}

async function temporaryCopy(source: RegularFile, directory: string): Promise<string> {
  const temporary = join(directory, `.uya-arena-${crypto.randomUUID()}.tmp`);
  const input = await open(source.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await input.stat();
    if (!isRegular(before) || !sameFile(source.stats, before)) throw changedOnDisk();
    const output = await open(temporary, "wx", 0o600);
    try {
      try {
        await copyBytes(input, output, before.size);
        if (!sameFile(before, await input.stat())) throw changedOnDisk();
        if (process.platform !== "win32") await output.chmod(before.mode & 0o777);
        await output.sync();
      } finally {
        await output.close();
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    return temporary;
  } finally {
    await input.close();
  }
}

type Change = { path: string; status: GitFileStatus; previous?: string; regular: boolean };
type Changes = { tracked: Change[]; untracked: Change[]; blocked: Set<string> };
type Inspection = { repo: GitRepository; prefix: string; changes: Changes; counts: Map<string, Counts> };

const statusByLetter: Partial<Record<string, GitFileStatus>> = {
  M: "modified", T: "modified", U: "modified", A: "added", D: "deleted", R: "renamed", C: "added",
};

function blockRename(blocked: Set<string>, first: string | undefined, second: string | undefined): void {
  if (allowedPath(first) && allowedPath(second)) return;
  if (first !== undefined) blocked.add(first);
  if (second !== undefined) blocked.add(second);
}

function parseStatus(bytes: Buffer) {
  const records = splitNulRecords(bytes);
  const untracked: string[] = [];
  const blocked = new Set<string>();
  for (const record of records) {
    const status = record.toString("ascii", 0, 2);
    const path = decode(record.subarray(3));
    if (status === "??" && allowedPath(path)) untracked.push(path);
    if (/[RC]/u.test(status)) {
      const previous = records.next().value;
      blockRename(blocked, path, previous && decode(previous));
    }
  }
  return { untracked, blocked };
}

function inScope(path: string, prefix: string): boolean {
  return path.length > prefix.length && path.startsWith(prefix);
}

function parseTracked(bytes: Buffer, prefix: string, blocked: Set<string>): Change[] {
  const records = nulRecords(bytes);
  const changes: Change[] = [];
  for (const header of records) {
    const entry = /^:([0-7]{6}) ([0-7]{6}) [^ ]+ [^ ]+ ([A-Z])\d*$/u.exec(header ?? "");
    if (!entry) throw new GitExecError(ARENA_GIT_ERROR);
    const first = records.next().value;
    const letter = entry[3]!;
    const paired = letter === "R" || letter === "C";
    const path = paired ? records.next().value : first;
    if (paired) blockRename(blocked, first, path);
    if (!allowedPath(first) || !allowedPath(path)) continue;
    const regular = entry.slice(1, 3).every((mode) => /^(?:000000|100[0-7]{3})$/u.test(mode));
    const fromInside = inScope(first, prefix);
    if (!inScope(path, prefix)) {
      if (letter === "R" && fromInside) changes.push({ path: first, status: "deleted", regular });
      continue;
    }
    const status = letter === "R" && !fromInside ? "added" : statusByLetter[letter];
    if (status) changes.push({ path, status, regular, previous: status === "renamed" ? first : undefined });
  }
  return changes.filter(({ path, previous }) => !blocked.has(path) && (!previous || !blocked.has(previous)));
}

async function inspectFile(root: string, path: string, missing = false): Promise<boolean> {
  try {
    const { stats } = await locate(root, path);
    return missing ? !stats || stats.isDirectory() || isRegular(stats) : isRegular(stats);
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "FORBIDDEN") return false;
    throw error;
  }
}

async function isBootstrappedDependencyLink(
  worktreeRoot: string,
  prefix: string,
  workspacePath: string,
  gitPath: string,
): Promise<boolean> {
  if (!inScope(gitPath, prefix)) return false;
  const localName = gitPath.slice(prefix.length);
  if (!DEPENDENCY_CACHE_NAMES.has(localName)) return false;
  const linkPath = join(worktreeRoot, ...safePath(gitPath));
  const linkStats = await statIfPresent(linkPath);
  if (!linkStats?.isSymbolicLink()) return false;
  const expectedSource = join(workspacePath, localName);
  const sourceStats = await statIfPresent(expectedSource);
  if (sourceStats) {
    if (!sourceStats.isDirectory() || sourceStats.isSymbolicLink()) return false;
    const [resolvedLink, resolvedSource] = await Promise.all([
      realpath(linkPath).catch(() => undefined),
      realpath(expectedSource).catch(() => undefined),
    ]);
    return resolvedLink !== undefined && resolvedSource !== undefined
      && resolvedSource === expectedSource && resolvedLink === resolvedSource;
  }
  const rawTarget = await readlink(linkPath).catch(() => undefined);
  if (!rawTarget) return false;
  return resolve(dirname(linkPath), rawTarget.replace(/^\\\\\?\\/u, "")) === resolve(expectedSource);
}

async function findDependencyCacheDirs(project: Project, baseCommit: string): Promise<DependencyCache[]> {
  await requireCanonical(project.workspacePath);
  const caches: DependencyCache[] = [];
  for (const name of DEPENDENCY_CACHE_DIRS) {
    const gitPath = project.prefix + name;
    if (!allowedPath(gitPath)) continue;
    const sourcePath = join(project.workspacePath, name);
    const stats = await statIfPresent(sourcePath);
    if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) continue;
    const canonical = await canonicalDirectory(sourcePath).catch(() => undefined);
    if (canonical !== sourcePath) continue;
    const [trackedIndex, trackedBase] = await Promise.all([
      git(project.repo, ["ls-files", "-z", "--", `:(top,literal)${gitPath}`]),
      git(project.repo, ["ls-tree", "--full-tree", "-z", baseCommit, "--", `:(top,literal)${gitPath}`]),
    ]);
    if (trackedIndex.stdout.length > 0 || trackedBase.stdout.length > 0) continue;
    const ignored = await git(project.repo, ["check-ignore", "-q", "--stdin", "-z"], { input: `${gitPath}\0` })
      .then(() => true, (error: unknown) => {
        if (gitExit(error, 1)) return false;
        throw error;
      });
    if (!ignored) continue;
    caches.push({ name, sourcePath });
  }
  return caches;
}

async function bootstrapDependencyLinks(
  project: Project,
  checkout: string,
  caches: readonly DependencyCache[],
): Promise<void> {
  if (!caches.length) return;
  const targetDir = join(checkout, project.prefix);
  for (const { name, sourcePath } of caches) {
    const sourceStats = await statIfPresent(sourcePath);
    if (!sourceStats || !sourceStats.isDirectory() || sourceStats.isSymbolicLink()) continue;
    if (await realpath(sourcePath).catch(() => undefined) !== sourcePath) continue;
    const linkPath = join(targetDir, name);
    if (await statIfPresent(linkPath)) continue;
    await symlink(sourcePath, linkPath, DEPENDENCY_LINK_TYPE).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST" || code === "EPERM" || code === "EACCES") return;
      throw error;
    });
  }
}

async function directoryBytes(root: string): Promise<number> {
  const rootStats = await statIfPresent(root);
  if (!rootStats || rootStats.isSymbolicLink() || !rootStats.isDirectory()) return 0;
  let total = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = join(current, entry.name);
      const stats = await statIfPresent(child);
      if (!stats || stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) stack.push(child);
      else if (stats.isFile()) total += stats.size;
    }
  }
  return total;
}

async function scanChanges(repo: GitRepository, prefix: string, base: string, workspacePath?: string): Promise<Changes> {
  const [status, raw] = await Promise.all([
    git(repo, ["status", "--porcelain=v1", "-z", "--ignored=no", "--untracked-files=all", "--ignore-submodules=all", ...renameFlags]),
    git(repo, [...diffFlags, "--raw", "-z", ...renameFlags, base, "--"]),
  ]);
  const { untracked, blocked } = parseStatus(status.stdout);
  const rawTracked = parseTracked(raw.stdout, prefix, blocked);
  const tracked: Change[] = [];
  for (const change of rawTracked) {
    if (workspacePath && change.status === "added" && !change.regular &&
        await isBootstrappedDependencyLink(repo.root, prefix, workspacePath, change.path)) {
      continue;
    }
    change.regular = change.regular && await inspectFile(repo.root, change.path, change.status === "deleted") &&
      (!change.previous || await inspectFile(repo.root, change.previous, true));
    tracked.push(change);
  }
  const untrackedChanges: Change[] = [];
  for (const path of untracked) {
    if (!inScope(path, prefix) || blocked.has(path)) continue;
    if (workspacePath && await isBootstrappedDependencyLink(repo.root, prefix, workspacePath, path)) continue;
    untrackedChanges.push({ path, status: "untracked", regular: await inspectFile(repo.root, path) });
  }
  return { tracked, untracked: untrackedChanges, blocked };
}

function changePaths({ previous, path }: Change): string[] {
  return previous === undefined ? [path] : [previous, path];
}

type Counts = Pick<ArenaSlotFileStat, "additions" | "deletions">;
const zeroCounts: Counts = { additions: 0, deletions: 0 };

function numstats(bytes: Buffer): Map<string, Counts> {
  const stats = new Map<string, Counts>();
  const records = nulRecords(bytes);
  for (const record of records) {
    const fields = /^(\d+|-)\t(\d+|-)\t(.*)$/u.exec(record ?? "");
    if (!fields) continue;
    let path = fields[3];
    if (path === "") {
      records.next();
      path = records.next().value;
    }
    if (path !== undefined) stats.set(path, { additions: Number(fields[1]) || 0, deletions: Number(fields[2]) || 0 });
  }
  return stats;
}

function untrackedDiff(repo: GitRepository, path: string, flags: string[], allowTruncation = false) {
  return git(repo, [...diffFlags, "--no-index", ...flags, "--", "/dev/null", path], { allowDiff: true, allowTruncation });
}

async function inspectChanges(
  repo: GitRepository,
  prefix: string,
  base: string,
  workspacePath?: string,
): Promise<Inspection> {
  const changes = await scanChanges(repo, prefix, base, workspacePath);
  const counts = new Map<string, Counts>();
  for (const specs of groupedPathspecBatches(changes.tracked.filter((change) => change.regular).map(changePaths))) {
    const { stdout } = await git(repo, [...diffFlags, "--numstat", "-z", ...renameFlags, base, "--", ...specs]);
    for (const [path, count] of numstats(stdout)) counts.set(path, count);
  }
  // With index refresh disabled, --raw also reports stat-only changes. --numstat
  // omits files whose contents normalize to the same blob, including LF/CRLF.
  // Keep zero-count entries (mode or binary changes) and all unsafe candidates.
  changes.tracked = changes.tracked.filter(({ regular, status, path }) =>
    !regular || status !== "modified" || counts.has(path));
  return { repo, prefix, changes, counts };
}

async function fileStats({ repo, prefix, changes, counts }: Inspection): Promise<ArenaSlotFileStat[]> {
  const files = new Map<string, ArenaSlotFileStat>();
  for (const { path, status } of changes.tracked) {
    files.set(path, { path: path.slice(prefix.length), status, ...(counts.get(path) ?? zeroCounts) });
  }
  for (const { path, regular } of changes.untracked) {
    const previous = files.get(path);
    const count = regular ? numstats((await untrackedDiff(repo, path, ["--numstat", "-z"])).stdout).get(path) : undefined;
    files.set(path, {
      path: path.slice(prefix.length), status: previous ? "modified" : "untracked",
      additions: (previous?.additions ?? 0) + (count?.additions ?? 0), deletions: previous?.deletions ?? 0,
    });
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

async function diffFor({ repo, changes }: Inspection, base: string, path?: string): Promise<string> {
  const groups = changes.tracked.filter((change) => change.regular).map(changePaths)
    .map((paths) => paths.filter((candidate) => path === undefined || candidate === path)).filter((paths) => paths.length);
  let diff = "";
  for (const specs of groupedPathspecBatches(groups)) {
    const { stdout, truncated } = await git(repo, [
      ...diffFlags, ...patchFlags, ...renameFlags, base, "--", ...specs,
    ], { allowTruncation: true });
    diff += stdout.toString("utf8");
    if (truncated || Buffer.byteLength(diff) > MAX_DIFF_BYTES) return boundedDiff(diff, truncated);
  }
  for (const change of changes.untracked) {
    if (!change.regular || (path !== undefined && change.path !== path)) continue;
    const { stdout, truncated } = await untrackedDiff(repo, change.path, patchFlags, true);
    diff += stdout.toString("utf8");
    if (truncated || Buffer.byteLength(diff) > MAX_DIFF_BYTES) return boundedDiff(diff, truncated);
  }
  return diff;
}

async function originalText(repo: GitRepository, base: string, path: string): Promise<string | undefined> {
  const { stdout } = await git(repo, ["ls-tree", "--full-tree", "-z", base, "--", `:(top,literal)${path}`]);
  for (const entry of nulRecords(stdout)) {
    const tab = entry?.indexOf("\t") ?? -1;
    if (!entry || tab < 0 || entry.slice(tab + 1) !== path) continue;
    const [mode, type, object] = entry.slice(0, tab).split(" ");
    if (type === "tree") return "";
    if (!mode || !/^100[0-7]{3}$/u.test(mode)) throw unsafeFile();
    if (!object || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(object)) throw new GitExecError(ARENA_GIT_ERROR);
    const blob = await git(repo, ["cat-file", "blob", object], { allowTruncation: true });
    if (blob.truncated || blob.stdout.length > MAX_TEXT_BYTES) return undefined;
    const text = decode(blob.stdout);
    return text?.includes("\0") ? undefined : text;
  }
  return "";
}

async function modifiedText(root: string, path: string): Promise<string | undefined> {
  const { stats } = await locate(root, path);
  if (!stats || stats.isDirectory()) return "";
  if (!isRegular(stats)) throw unsafeFile();
  try { return (await readText(root, path)).text; } catch (error) {
    if (error instanceof WorkspaceError && (error.code === "LIMIT" || error.code === "INVALID_INPUT")) return undefined;
    throw error;
  }
}

type Wip = { patch: string; files: { path: string; source: RegularFile }[] };

async function captureWip(project: Project, base: string, patch: string): Promise<Wip> {
  const { repo, prefix } = project;
  const { tracked, untracked } = await scanChanges(repo, prefix, base);
  const output = await open(patch, "wx", 0o600);
  try {
    for (const specs of groupedPathspecBatches(tracked.filter((change) => change.regular).map(changePaths))) {
      await gitWithFile(repo, [...diffFlags, ...patchFlags, ...renameFlags, "--binary", base, "--", ...specs], "ignore", output.fd);
    }
  } finally {
    await output.close();
  }
  const files: Wip["files"] = [];
  for (const { path, regular } of untracked) {
    if (!regular) continue;
    const source = await locate(repo.root, path);
    if (isRegular(source.stats) && source.stats.size <= MAX_TEXT_BYTES) {
      files.push({ path, source: { path: source.path, stats: source.stats } });
    }
  }
  return { patch, files };
}

async function seedWorktree(repo: GitRepository, wip: Wip): Promise<void> {
  const input = await open(wip.patch, "r");
  try {
    await gitWithFile(repo, ["apply", "--allow-empty", "--binary", "-"], input.fd, "ignore");
  } finally {
    await input.close();
  }
  for (const { path, source } of wip.files) {
    await ensureParents(repo.root, safePath(path).slice(0, -1));
    const target = await locate(repo.root, path);
    if (target.stats) throw changedOnDisk();
    const temporary = await temporaryCopy(source, dirname(target.path));
    try { await rename(temporary, target.path); } finally { await unlink(temporary).catch(() => undefined); }
  }
}

function pathsToApply({ tracked, untracked }: Changes): Map<string, boolean> {
  const paths = new Map<string, boolean>();
  for (const change of [...tracked, ...untracked]) {
    if (!change.regular) throw unsafeFile();
    if (change.previous && !paths.has(change.previous)) paths.set(change.previous, false);
    paths.set(change.path, change.status !== "deleted");
  }
  return paths;
}

type WorkspaceEdit = { relative: string; target: Location; source?: RegularFile };
type EditJournal = { backups: string; undo: (() => Promise<void>)[] };

async function workspaceEdits(project: Project, slot: GitRepository, paths: Map<string, boolean>): Promise<WorkspaceEdit[]> {
  const edits: WorkspaceEdit[] = [];
  for (const [path, present] of paths) {
    const localPath = path.slice(project.prefix.length);
    const target = await locate(project.workspacePath, localPath);
    if (target.stats && !target.stats.isDirectory() && !isRegular(target.stats)) throw unsafeFile();
    const source = await locate(slot.root, path);
    if (present && !isRegular(source.stats)) throw changedOnDisk();
    edits.push({ relative: localPath, target, source: present ? { path: source.path, stats: source.stats! } : undefined });
  }
  return edits;
}

async function replaceFile(root: string, relative: string, source: RegularFile | undefined, target: Location) {
  const temporary = source && await temporaryCopy(source, dirname(target.path));
  try {
    if (!sameFile(target.stats, (await locate(root, relative)).stats)) throw changedOnDisk();
    if (temporary) await rename(temporary, target.path);
    else await unlink(target.path);
  } finally {
    if (temporary) await unlink(temporary).catch(() => undefined);
  }
}

async function removeEmptyDirectories(root: string, replacement: WorkspaceEdit, edits: WorkspaceEdit[], journal: EditJournal) {
  const directory = replacement.relative;
  const dirs = new Set([directory]);
  for (const edit of edits) {
    if (edit.source || !edit.relative.startsWith(`${directory}/`)) continue;
    for (let slash = edit.relative.lastIndexOf("/"); slash > directory.length; slash = edit.relative.lastIndexOf("/", slash - 1)) {
      dirs.add(edit.relative.slice(0, slash));
    }
  }
  for (const path of [...dirs].sort((a, b) => b.length - a.length)) {
    const current = await locate(root, path);
    if (!current.stats) continue;
    if (!current.stats.isDirectory() || path === directory && (current.stats.ino !== replacement.target.stats?.ino ||
      current.stats.dev !== replacement.target.stats?.dev)) throw changedOnDisk();
    try { await rmdir(current.path); } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOTEMPTY") throw error;
      throw new WorkspaceError("CONFLICT", "An arena change would replace a folder containing other files.");
    }
    const mode = current.stats.mode & 0o777;
    journal.undo.push(async () => {
      if ((await locate(root, path)).stats) throw changedOnDisk();
      await mkdir(current.path, { mode });
    });
  }
}

async function applyWorkspaceEdit(root: string, edit: WorkspaceEdit, edits: WorkspaceEdit[], journal: EditJournal) {
  await requireCanonical(root);
  const { relative, source } = edit;
  let { target } = edit;
  if (!source && (!target.stats || target.stats.isDirectory())) return;
  if (target.stats?.isDirectory()) {
    await removeEmptyDirectories(root, edit, edits, journal);
    target = { path: target.path };
  }
  if (source) await ensureParents(root, safePath(relative).slice(0, -1), (path) => journal.undo.push(() => rmdir(path)));
  const backup = isRegular(target.stats) &&
    await temporaryCopy({ path: target.path, stats: target.stats }, journal.backups);
  await replaceFile(root, relative, source, target);
  journal.undo.push(async () => {
    const current = await locate(root, relative);
    if (current.stats && !isRegular(current.stats)) throw unsafeFile();
    if (backup) await replaceFile(root, relative, { path: backup, stats: await lstat(backup) }, current);
    else if (current.stats) await unlink(current.path);
  });
}

async function applyWorkspaceEdits(root: string, edits: WorkspaceEdit[], save: () => void): Promise<void> {
  const journal: EditJournal = { backups: await mkdtemp(join(tmpdir(), "uya-arena-backup-")), undo: [] };
  try {
    // Deletions can make room for an added file or an added directory at the same path.
    const ordered = [...edits.filter(({ source }) => !source), ...edits.filter(({ source }) => source)];
    for (const edit of ordered) await applyWorkspaceEdit(root, edit, edits, journal);
    save();
  } catch (error) {
    let rollbackFailed = false;
    for (const undo of journal.undo.reverse()) {
      try { await requireCanonical(root); await undo(); } catch { rollbackFailed = true; }
    }
    if (rollbackFailed) throw new WorkspaceError("IO", "The arena changes could not be fully rolled back.");
    throw error;
  } finally {
    await rm(journal.backups, { force: true, recursive: true });
  }
}

async function winnerBranch(repo: GitRepository, name: string): Promise<string> {
  if (typeof name !== "string" || name.length > 256 || !name || name === "HEAD" || name.startsWith("-") ||
      /[\s\u0000-\u001f\u007f]/u.test(name) || /^uya-arena(?:\/|$)/iu.test(name)) {
    throw new WorkspaceError("INVALID_INPUT", "Invalid Git branch name for an arena winner.");
  }
  const ref = `refs/heads/${name}`;
  await git(repo, ["check-ref-format", ref]).catch((error: unknown) => {
    if (!gitExit(error, 1)) throw error;
    throw new WorkspaceError("INVALID_INPUT", "Invalid Git branch name for an arena winner.");
  });
  const exists = await git(repo, ["show-ref", "--verify", "--quiet", ref]).then(() => true, (error: unknown) => {
    if (!gitExit(error, 1)) throw error;
    return false;
  });
  if (exists) throw new WorkspaceError("CONFLICT", "The arena winner branch already exists.");
  return ref;
}

async function commitIdentity(repo: GitRepository): Promise<string[]> {
  const flags: string[] = [];
  for (const [key, fallback] of [["user.name", "Uya Arena"], ["user.email", "uya@local"]] as const) {
    const name = await gitLine(repo, ["config", "--get", key]).catch((error: unknown) => {
      if (!gitExit(error, 1)) throw error;
      return "";
    });
    if (!name.trim()) flags.push("-c", `${key}=${fallback}`);
  }
  return flags;
}

async function commitWinner(repo: GitRepository, base: string, paths: Map<string, boolean>): Promise<string> {
  const temporary = await mkdtemp(join(tmpdir(), "uya-arena-index-"));
  const options = { index: join(temporary, "index") };
  try {
    // Build from the arena base so unrelated staged files and slot commits cannot carry protected changes into the winner.
    await git(repo, ["read-tree", base], options);
    const input = [...paths.keys()].map((path) => exactPathspec(path)).join("\0") + "\0";
    await git(repo, ["add", "--all", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"], { ...options, input });
    await checkWinnerIndex(repo, base, paths, options);
    const tree = await gitLine(repo, ["write-tree"], options);
    const identity = await commitIdentity(repo);
    return await gitLine(repo, [...identity, "commit-tree", tree, "-p", base, "-m", "Apply arena winner"], options);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function checkWinnerIndex(repo: GitRepository, base: string, paths: Map<string, boolean>, options: GitOptions) {
  const { stdout } = await git(repo, [
    ...diffFlags, "--ignore-submodules=none", "--cached", "--raw", "-z", "--no-renames", base, "--",
  ], options);
  const records = nulRecords(stdout);
  for (const header of records) {
    const changedPath = records.next().value;
    const entry = /^:([0-7]{6}) ([0-7]{6}) /u.exec(header ?? "");
    const regular = entry?.slice(1).every((mode) => /^(?:000000|100[0-7]{3})$/u.test(mode));
    // Staging a file can implicitly remove conflicting entries under the same path.
    if (!regular || changedPath === undefined || paths.get(changedPath) !== (entry?.[2] !== "000000")) {
      throw new WorkspaceError("CONFLICT", "The winner would also change files outside the arena selection.");
    }
  }
}

async function applyBranch(repo: GitRepository, arena: ArenaSummary, slot: ArenaSlot, paths: Map<string, boolean>,
  branchName: string, save: () => void): Promise<void> {
  const ref = await winnerBranch(repo, branchName);
  const slotRef = `refs/heads/${slot.branch}`;
  const oldCommit = await gitLine(repo, ["rev-parse", "--verify", slotRef]);
  const commit = await commitWinner(repo, arena.baseCommit, paths);
  await git(repo, ["update-ref", "--stdin"], { input: `update ${slotRef} ${commit} ${oldCommit}\ncreate ${ref} ${commit}\n` });
  try { save(); } catch (error) {
    await git(repo, ["update-ref", "--stdin"], { input: `update ${slotRef} ${oldCommit} ${commit}\ndelete ${ref} ${commit}\n` });
    throw error;
  }
}

function arenaSlot(arena: ArenaSummary, id: string): ArenaSlot {
  const slot = arena.slots.find((item) => item.id === id);
  if (!slot) throw new RpcError(-32004, "Arena slot not found.");
  return slot;
}

function repoHash(workspacePath: string): string {
  return createHash("sha256").update(workspacePath).digest("hex").slice(0, 16);
}

function slotBranch(arenaId: string, slotId: string): string {
  return `uya-arena/${arenaId}/${slotId}`;
}

async function arenaBranches(repo: GitRepository, id: string): Promise<string[]> {
  const names = await gitLine(repo, ["for-each-ref", "--format=%(refname:lstrip=2)", `refs/heads/uya-arena/${id}/`]);
  return names.split("\n").filter(Boolean);
}

async function baseOf(repo: GitRepository): Promise<string> {
  return gitLine(repo, ["rev-parse", "--verify", "HEAD"]).catch((error: unknown) => {
    if (!gitExit(error, 128)) throw error;
    throw new WorkspaceError("CONFLICT", "Create an initial Git commit before starting a Worktree Arena.");
  });
}

export class WorktreeArenaManager {
  private pending: Promise<void> = Promise.resolve();
  private finalizing?: string;
  private readonly tasks = new Set<ArenaTaskSlot>();

  constructor(private readonly dataDir: string, private readonly store: ArenaStore,
    private readonly checkpoints?: ArenaCheckpointHook) {}

  cleanupOrphans(): Promise<void> {
    return this.serialize(async () => {
      const worktrees = await this.worktreesRoot().catch(() => undefined);
      if (!worktrees) return;
      for (const repo of await readdir(worktrees, { withFileTypes: true }).catch(() => [])) {
        if (!repo.isDirectory()) continue;
        const parent = join(worktrees, repo.name);
        for (const entry of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
          if (!entry.isDirectory()) continue;
          try {
            const arena = this.store.getArena(entry.name);
            if (arena?.status === "active") {
              // Startup does not resume processes. Preserve edits, but make abandoned slots usable again.
              if (!this.taskOwner(arena.id) && arena.slots.some((s) => s.status === "running" || s.verify?.status === "running")) {
                this.store.saveArena({ ...arena, slots: arena.slots.map((s) => ({
                  ...s, status: s.status === "running" ? "failed" : s.status,
                  verify: s.verify?.status === "running" ? { ...s.verify, status: "cancelled" } : s.verify,
                })) });
              }
              continue;
            }
            const root = join(parent, entry.name);
            if (arena && repoHash(arena.workspacePath) === repo.name) await this.removeArena(arena);
            else await rm(root, { recursive: true, force: true });
          } catch { /* A stale or inaccessible directory must not prevent startup. */ }
        }
        await rmdir(parent).catch(() => undefined);
      }
    });
  }

  health(): Promise<ArenaWorktreeHealth> {
    return this.serialize(async () => {
      const summary: ArenaWorktreeHealth = {
        totalWorktrees: 0, activeWorktrees: 0, orphanedWorktrees: 0, totalBytes: 0, orphanedBytes: 0,
      };
      const worktrees = await this.worktreesRoot().catch(() => undefined);
      if (!worktrees) return summary;
      for (const repo of await readdir(worktrees, { withFileTypes: true }).catch(() => [])) {
        const parent = join(worktrees, repo.name);
        const parentStats = await statIfPresent(parent);
        if (!parentStats?.isDirectory() || parentStats.isSymbolicLink()) continue;
        const canonicalParent = await realpath(parent).catch(() => undefined);
        if (canonicalParent !== parent || !parent.startsWith(worktrees + sep)) continue;
        for (const entry of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
          const root = join(parent, entry.name);
          const entryStats = await statIfPresent(root);
          if (!entryStats?.isDirectory() || entryStats.isSymbolicLink()) continue;
          const canonicalEntry = await realpath(root).catch(() => undefined);
          if (canonicalEntry !== root || !root.startsWith(parent + sep)) continue;
          const bytes = await directoryBytes(root);
          const { active } = this.isActiveArenaEntry(repo.name, entry.name);
          summary.totalWorktrees += 1;
          summary.totalBytes += bytes;
          if (active) {
            summary.activeWorktrees += 1;
          } else {
            summary.orphanedWorktrees += 1;
            summary.orphanedBytes += bytes;
          }
        }
      }
      return summary;
    });
  }

  pruneOrphaned(workspacePath?: string): Promise<ArenaPruneResult> {
    return this.serialize(async () => {
      let removedCount = 0;
      let freedBytes = 0;
      const worktrees = await this.worktreesRoot().catch(() => undefined);
      if (worktrees) {
        for (const repo of await readdir(worktrees, { withFileTypes: true }).catch(() => [])) {
          const parent = join(worktrees, repo.name);
          const parentStats = await statIfPresent(parent);
          if (!parentStats?.isDirectory() || parentStats.isSymbolicLink()) continue;
          const canonicalParent = await realpath(parent).catch(() => undefined);
          if (canonicalParent !== parent || !parent.startsWith(worktrees + sep)) continue;
          for (const entry of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
            const root = join(parent, entry.name);
            const entryStats = await statIfPresent(root);
            if (!entryStats?.isDirectory() || entryStats.isSymbolicLink()) continue;
            const canonicalEntry = await realpath(root).catch(() => undefined);
            if (canonicalEntry !== root || !root.startsWith(parent + sep)) continue;
            const { arena, active } = this.isActiveArenaEntry(repo.name, entry.name);
            if (active || this.taskOwner(entry.name)) continue;
            try {
              const bytes = await directoryBytes(root);
              if (arena && repoHash(arena.workspacePath) === repo.name) {
                await this.removeArena(arena);
              }
              if (await statIfPresent(root)) {
                await rm(root, { recursive: true, force: true });
              }
              if (!(await statIfPresent(root))) {
                removedCount += 1;
                freedBytes += bytes;
              }
            } catch { /* A locked or inaccessible orphan must not abort pruning others. */ }
          }
          await rmdir(parent).catch(() => undefined);
        }
      }
      if (workspacePath) {
        await projectFor(workspacePath)
          .then(({ repo }) => git(repo, ["worktree", "prune", "--expire", "now"]))
          .catch(() => undefined);
      }
      return { removedCount, freedBytes };
    });
  }

  create(workspacePath: string, options: { prompt: string; slots: ArenaSlotInput[]; includeDirty?: boolean }): Promise<ArenaSummary> {
    return this.serialize(async () => {
      if (options.slots.length < 2 || options.slots.length > 6) {
        throw new WorkspaceError("INVALID_INPUT", "Use between 2 and 6 arena slots.");
      }
      const project = await projectFor(workspacePath);
      const { repo, prefix } = project;
      const baseCommit = await baseOf(repo);
      const baseBranch = await gitLine(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const id = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
      if ((await arenaBranches(repo, id)).length) throw new WorkspaceError("CONFLICT", "The arena branch namespace already exists.");
      const parent = (await this.repoDirectory(project.workspacePath, true))!;
      const root = join(parent, id);
      await mkdir(root, { mode: 0o700 });
      const slots: ArenaSlot[] = options.slots.map((input, index) => {
        const slotId = `slot-${index + 1}`;
        return {
          ...input, id: slotId, arenaId: id, branch: slotBranch(id, slotId), worktreePath: join(root, slotId, prefix),
          portOffset: 100 * (index + 1),
          status: "ready", filesChanged: 0, additions: 0, deletions: 0, files: [],
        };
      });
      const arena: ArenaSummary = {
        id, workspacePath: project.workspacePath, baseBranch, baseCommit, prompt: options.prompt,
        createdAt: Date.now(), status: "active", slots,
      };
      try {
        await this.createSlots(project, arena, root, options.includeDirty !== false);
        this.store.saveArena(arena);
        return arena;
      } catch (error) {
        await this.removeArena(arena, repo).catch(() => undefined);
        throw error;
      }
    });
  }

  private taskOwner(arenaId: string, slotId?: string) {
    for (const task of this.tasks) {
      if (task.arenaId === arenaId && (!slotId || task.slotId === slotId)) return task;
    }
  }

  reserveTaskSlot(workspacePath: string, arenaId: string, slotId: string): Promise<ArenaTaskSlot> {
    return this.serialize(async () => {
      const arena = this.requireArena(arenaId);
      if (arena.workspacePath !== workspacePath || arena.status !== "active") {
        throw new RpcError(-32009, "Арена недоступна в текущем проекте.");
      }
      const { worktreePath } = arenaSlot(arena, slotId);
      await requireCanonical(worktreePath);
      const slot = arenaSlot(this.requireArena(arenaId), slotId);
      if (this.taskOwner(arenaId, slotId) || ["discarded", "applied", "running"].includes(slot.status)
        || slot.verify?.status === "running") {
        throw new RpcError(-32009, "Ветка арены недоступна или занята.");
      }
      const task: ArenaTaskSlot = { arenaId, slotId, worktreePath, release: () => { this.tasks.delete(task); } };
      this.tasks.add(task);
      return task;
    });
  }

  attachRun(arenaId: string, slotId: string, runId: string, task?: ArenaTaskSlot,
    author?: Pick<ArenaSlot, "providerId" | "providerName" | "model" | "effort">): ArenaSummary | undefined {
    if (this.finalizing === arenaId || this.taskOwner(arenaId, slotId) !== task) return undefined;
    const arena = this.store.getArena(arenaId);
    if (arena?.status !== "active") return undefined;
    const slot = arena.slots.find(({ id }) => id === slotId);
    if (!slot || slot.status === "running" || slot.status === "discarded" || slot.status === "applied" || slot.verify?.status === "running") return undefined;
    return this.saveSlot(arena, { ...slot, ...author, runId, status: "running", verify: undefined });
  }

  refreshSlot(arenaId: string, slotId: string, nextStatus?: ArenaSlot["status"]): Promise<ArenaSummary> {
    return this.serialize(async () => {
      try {
        return (await this.refresh(arenaId, slotId, nextStatus)).arena;
      } catch (error) {
        // A failed Git inspection must not leave a completed run holding the slot forever.
        if (nextStatus === "succeeded" || nextStatus === "failed") {
          const arena = this.requireArena(arenaId);
          const slot = arenaSlot(arena, slotId);
          if (slot.status === "running") this.saveSlot(arena, { ...slot, status: "failed" });
        }
        throw error;
      }
    });
  }

  get(arenaId: string, refresh = true): Promise<ArenaSummary> {
    return this.serialize(async () => {
      const arena = this.requireArena(arenaId);
      if (!refresh || arena.status !== "active") return arena;
      for (const slot of arena.slots) {
        if (slot.status === "discarded" || slot.status === "applied") continue;
        try { await this.refresh(arenaId, slot.id); } catch (error) {
          if (!(error instanceof WorkspaceError && error.code === "NOT_FOUND")) throw error;
        }
      }
      return this.requireArena(arenaId);
    });
  }

  list(workspacePath?: string, limit = 20): ArenaSummary[] {
    return this.store.listArenas(workspacePath, limit);
  }

  slotDiff(arenaId: string, slotId: string, path?: string): Promise<GitDiffResult> {
    return this.serialize(async () => {
      if (path !== undefined) safePath(path);
      const arena = this.requireArena(arenaId);
      const inspection = await this.inspect(arena, arenaSlot(arena, slotId));
      const { repo, prefix, changes } = inspection;
      if (path === undefined) return { staged: false, diff: await diffFor(inspection, arena.baseCommit) };
      const gitPath = prefix + path;
      safePath(gitPath);
      if (changes.blocked.has(gitPath)) throw new WorkspaceError("FORBIDDEN", "This path is protected.");
      const [original, modified, diff] = await Promise.all([
        originalText(repo, arena.baseCommit, gitPath), modifiedText(repo.root, gitPath),
        diffFor(inspection, arena.baseCommit, gitPath),
      ]);
      return { path, staged: false, diff, original, modified };
    });
  }

  recordVerify(arenaId: string, slotId: string, verify: ArenaVerifySummary, task?: ArenaTaskSlot): ArenaSlot {
    if (this.taskOwner(arenaId, slotId) !== task) throw new RpcError(-32009, "Ветка арены занята автопилотом.");
    const arena = this.requireArena(arenaId);
    const current = arenaSlot(arena, slotId);
    if (verify.status === "running" && (this.finalizing === arenaId || arena.status !== "active"
      || current.status === "running" || current.verify?.status === "running")) {
      throw new RpcError(-32009, "Эта ветка арены занята или недоступна.");
    }
    const slot = { ...current, verify };
    this.saveSlot(arena, slot);
    return slot;
  }

  apply(arenaId: string, slotId: string,
    options: { mode: "workspace" | "branch"; branchName?: string; cleanup?: boolean }): Promise<ArenaApplyResult> {
    return this.finalizeArena(arenaId, async () => {
      if (options.mode !== "branch" && options.mode !== "workspace") {
        throw new WorkspaceError("INVALID_INPUT", "Unknown arena apply mode.");
      }
      if (this.requireArena(arenaId).status !== "active") throw new WorkspaceError("CONFLICT", "This arena is no longer active.");
      const { arena, inspection } = await this.refresh(arenaId, slotId);
      const slot = arenaSlot(arena, slotId);
      if (!slot.files.length) throw new WorkspaceError("CONFLICT", "This arena slot has no file changes to apply.");
      await requireCanonical(arena.workspacePath);
      const project = await projectFor(arena.workspacePath);
      const paths = pathsToApply(inspection.changes);
      const result: ArenaApplyResult = {
        arenaId, slotId, mode: options.mode, appliedFiles: [...paths.keys()].map((path) => path.slice(project.prefix.length)),
      };
      const save = () => {
        const latest = this.requireArena(arenaId);
        this.saveSlot({ ...latest, status: "applied", appliedSlotId: slotId }, { ...arenaSlot(latest, slotId), status: "applied" });
      };
      if (options.mode === "branch") {
        result.branchName = options.branchName ?? `uya-arena-winner-${arenaId.slice(0, 6)}`;
        await applyBranch(inspection.repo, arena, slot, paths, result.branchName, save);
      } else {
        const edits = await workspaceEdits(project, inspection.repo, paths);
        const checkpoint = await this.checkpoints?.createCheckpoint(project.workspacePath,
          `Before applying arena winner (${slot.providerName})`);
        if (checkpoint) result.checkpointId = checkpoint.id;
        await applyWorkspaceEdits(project.workspacePath, edits, save);
      }
      if (options.cleanup !== false) await this.removeArena(arena, project.repo).catch(() => undefined);
      return result;
    });
  }

  discard(arenaId: string): Promise<void> {
    return this.finalizeArena(arenaId, async () => {
      await this.removeArena(this.requireArena(arenaId));
      const arena = this.requireArena(arenaId);
      this.store.saveArena({
        ...arena, status: "discarded", slots: arena.slots.map((slot) => slot.status === "applied"
          ? slot : { ...slot, status: "discarded" }),
      });
    });
  }

  // Both operations may remove every worktree. Synchronous run and check
  // registrations must also respect the reservation while filesystem calls await.
  private finalizeArena<T>(arenaId: string, operation: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      const arena = this.requireArena(arenaId);
      if (this.taskOwner(arenaId) || arena.slots.some((s) => s.status === "running" || s.verify?.status === "running")) {
        throw new RpcError(-32009, "Дождитесь завершения агентов, автопилота и проверок в арене.");
      }
      this.finalizing = arenaId;
      try {
        return await operation();
      } finally {
        this.finalizing = undefined;
      }
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  private requireArena(id: string): ArenaSummary {
    const arena = this.store.getArena(id);
    if (!arena) throw new RpcError(-32004, "Arena not found.");
    return arena;
  }

  private saveSlot(arena: ArenaSummary, slot: ArenaSlot): ArenaSummary {
    const updated = { ...arena, slots: arena.slots.map((previous) => previous.id === slot.id ? slot : previous) };
    this.store.saveArena(updated);
    return updated;
  }

  private async worktreesRoot(create = false): Promise<string | undefined> {
    const data = resolve(this.dataDir);
    if (create) await mkdir(data, { recursive: true, mode: 0o700 });
    try { return await directoryAt(await canonicalDirectory(data), "worktrees", create); } catch (error) {
      if (!create && error instanceof WorkspaceError && error.code === "NOT_FOUND") return undefined;
      throw error;
    }
  }

  private async repoDirectory(workspacePath: string, create = false): Promise<string | undefined> {
    const root = await this.worktreesRoot(create);
    return root && directoryAt(root, repoHash(workspacePath), create);
  }

  private async arenaDirectory(arena: ArenaSummary): Promise<string | undefined> {
    if (!/^[0-9a-f]{16}$/u.test(arena.id)) throw new WorkspaceError("INVALID_INPUT", "Invalid arena ID.");
    const parent = await this.repoDirectory(arena.workspacePath);
    return parent && directoryAt(parent, arena.id);
  }

  private isActiveArenaEntry(repoName: string, entryName: string): { arena?: ArenaSummary; active: boolean } {
    const arena = this.store.getArena(entryName);
    const active = arena?.status === "active" && repoHash(arena.workspacePath) === repoName;
    return { arena, active };
  }

  private async createSlots(project: Project, arena: ArenaSummary, root: string, includeDirty: boolean): Promise<void> {
    const patch = join(root, "initial.patch");
    try {
      const wip = includeDirty ? await captureWip(project, arena.baseCommit, patch) : undefined;
      const dependencyCaches = await findDependencyCacheDirs(project, arena.baseCommit);
      for (const [index, slot] of arena.slots.entries()) {
        const checkout = join(root, slot.id);
        await git(project.repo, ["worktree", "add", "-b", slot.branch, "--", checkout, arena.baseCommit]);
        if (wip) await seedWorktree({ root: checkout, overrides: project.repo.overrides }, wip);
        if (project.prefix) await ensureParents(checkout, safePath(project.prefix.slice(0, -1)));
        await bootstrapDependencyLinks(project, checkout, dependencyCaches);
        if (wip && index === 0) {
          const inspection = await this.inspect(arena, slot);
          const stats = await fileStats(inspection);
          for (const item of arena.slots) Object.assign(item, slotStats(stats.map((file) => ({ ...file }))));
        }
      }
    } finally {
      if (includeDirty) await unlink(patch).catch(() => undefined);
    }
  }

  private async inspect(arena: ArenaSummary, slot: ArenaSlot): Promise<Inspection> {
    const root = await this.arenaDirectory(arena);
    if (!root) throw new WorkspaceError("NOT_FOUND", "The arena worktree no longer exists.");
    if (!/^slot-[1-6]$/u.test(slot.id) || slot.branch !== slotBranch(arena.id, slot.id) ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(arena.baseCommit)) {
      throw new WorkspaceError("INVALID_INPUT", "Invalid arena slot.");
    }
    const checkout = join(root, slot.id);
    await requireCanonical(checkout);
    const project = await projectFor(arena.workspacePath);
    if (slot.worktreePath !== join(checkout, project.prefix) || project.workspacePath !== arena.workspacePath) {
      throw new WorkspaceError("FORBIDDEN", "The arena worktree has moved.");
    }
    const repo = await repository(checkout);
    const commonArgs = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    const [topLevel, common, expected] = await Promise.all([
      gitLine(repo, ["rev-parse", "--show-toplevel"]), gitLine(repo, commonArgs), gitLine(project.repo, commonArgs),
    ]);
    if (resolve(topLevel) !== checkout || resolve(common) !== resolve(expected)) {
      throw new WorkspaceError("FORBIDDEN", "The arena worktree has moved.");
    }
    return inspectChanges(repo, project.prefix, arena.baseCommit, project.workspacePath);
  }

  private async refresh(arenaId: string, slotId: string, nextStatus?: ArenaSlot["status"]) {
    const arena = this.requireArena(arenaId);
    const inspection = await this.inspect(arena, arenaSlot(arena, slotId));
    const files = await fileStats(inspection);
    const latest = this.requireArena(arenaId);
    const slot = arenaSlot(latest, slotId);
    return { arena: this.saveSlot(latest, { ...slot, ...slotStats(files), status: nextStatus ?? slot.status }), inspection };
  }

  private async removeArena(arena: ArenaSummary, repo?: GitRepository): Promise<void> {
    const root = await this.arenaDirectory(arena);
    if (!repo) {
      repo = await requireCanonical(arena.workspacePath).then(() => projectFor(arena.workspacePath))
        .then((project) => project.repo).catch(() => undefined);
    }
    if (root) {
      for (const slot of arena.slots) {
        if (!/^slot-[1-6]$/u.test(slot.id)) continue;
        const path = join(root, slot.id);
        const stats = await statIfPresent(path);
        if (repo && (!stats || stats.isDirectory())) {
          await git(repo, ["worktree", "remove", "--force", "--force", "--", path]).catch(() => undefined);
        }
      }
      await rm(root, { recursive: true, force: true });
      await rmdir(dirname(root)).catch(() => undefined);
    }
    if (repo) {
      await git(repo, ["worktree", "prune", "--expire", "now"]);
      const branches = await arenaBranches(repo, arena.id);
      if (branches.length) await git(repo, ["branch", "-D", "--", ...branches]);
    }
  }
}

function slotStats(files: ArenaSlotFileStat[]) {
  return {
    files, filesChanged: files.length,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  };
}
