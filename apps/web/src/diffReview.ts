import { create } from "zustand";

export interface DiffReviewComment {
  id: string;
  workspacePath: string;
  path: string;
  startLine: number;
  endLine: number;
  snippet?: string;
  comment: string;
  createdAt: number;
}

export interface AddDiffReviewCommentInput {
  workspacePath: string;
  path: string;
  startLine: number;
  endLine: number;
  snippet?: string;
  comment: string;
}

export interface DiffReviewStoreState {
  byWorkspace: Record<string, DiffReviewComment[]>;
  addComment: (input: AddDiffReviewCommentInput) => DiffReviewComment | null;
  updateComment: (id: string, comment: string) => boolean;
  removeComment: (id: string) => void;
  clearWorkspaceComments: (workspacePath: string) => void;
  clearFileComments: (workspacePath: string, path: string) => void;
}

export const EMPTY_DIFF_REVIEW_COMMENTS: readonly DiffReviewComment[] = [];
export const MAX_REVIEW_SNIPPET_LINES = 12;
export const MAX_REVIEW_SNIPPET_CHARS = 800;

let fallbackIdCounter = 0;

function createCommentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `diff-review-${Date.now()}-${fallbackIdCounter}`;
}

export function normalizeLineRange(startLine: number, endLine: number): { startLine: number; endLine: number } {
  const start = Number.isFinite(startLine) ? Math.max(1, Math.trunc(startLine)) : 1;
  const end = Number.isFinite(endLine) ? Math.max(1, Math.trunc(endLine)) : start;
  return start <= end ? { startLine: start, endLine: end } : { startLine: end, endLine: start };
}

export function formatLineRange(startLine: number, endLine: number): string {
  const normalized = normalizeLineRange(startLine, endLine);
  return normalized.startLine === normalized.endLine
    ? `L${normalized.startLine}`
    : `L${normalized.startLine}-L${normalized.endLine}`;
}

export function formatReviewCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} замечание`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} замечания`;
  return `${count} замечаний`;
}

export function trimReviewSnippet(
  snippet: string | undefined,
  maxLines = MAX_REVIEW_SNIPPET_LINES,
  maxChars = MAX_REVIEW_SNIPPET_CHARS,
): string {
  if (!snippet) return "";
  const normalized = snippet.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  const rawLines = normalized.split("\n");
  let lines = rawLines;
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    const lastIndex = lines.length - 1;
    lines[lastIndex] = `${lines[lastIndex].trimEnd()} …`;
  }
  let text = lines.join("\n");
  if (text.length > maxChars) {
    const budget = Math.max(1, maxChars - 1);
    text = `${text.slice(0, budget).trimEnd()}…`;
  }
  return text;
}

export function formatSnippetPreview(snippet: string | undefined, maxLines = 2): string {
  return trimReviewSnippet(snippet, maxLines, 240);
}

function codeFenceFor(snippet: string): string {
  let fence = "```";
  while (snippet.includes(fence)) {
    fence += "`";
  }
  return fence;
}

export function formatDiffReviewPrompt(comments: readonly DiffReviewComment[]): string {
  if (comments.length === 0) return "";

  const grouped = new Map<string, DiffReviewComment[]>();
  for (const item of comments) {
    const existing = grouped.get(item.path);
    if (existing) existing.push(item);
    else grouped.set(item.path, [item]);
  }

  const sections: string[] = [
    "Прошу аккуратно проработать следующие замечания по ревью diff и внести необходимые исправления:",
  ];

  for (const [path, fileComments] of grouped) {
    const sorted = [...fileComments].sort((a, b) => {
      const rangeA = normalizeLineRange(a.startLine, a.endLine);
      const rangeB = normalizeLineRange(b.startLine, b.endLine);
      return rangeA.startLine - rangeB.startLine
        || rangeA.endLine - rangeB.endLine
        || a.createdAt - b.createdAt;
    });
    const lines: string[] = [`### \`${path}\``];
    sorted.forEach((item, index) => {
      const location = `${path}:${formatLineRange(item.startLine, item.endLine)}`;
      lines.push(`${index + 1}. \`${location}\``);
      const snippet = trimReviewSnippet(item.snippet);
      if (snippet) {
        const fence = codeFenceFor(snippet);
        lines.push(fence, snippet, fence);
      }
      lines.push(`Замечание: ${item.comment.trim()}`);
    });
    sections.push(lines.join("\n"));
  }

  sections.push("После внесения правок кратко перечисли, что изменено по каждому пункту.");
  return sections.join("\n\n");
}

export const useDiffReviewStore = create<DiffReviewStoreState>((set) => ({
  byWorkspace: {},

  addComment(input) {
    const trimmedComment = input.comment.trim();
    if (!trimmedComment || !input.workspacePath || !input.path) return null;
    const { startLine, endLine } = normalizeLineRange(input.startLine, input.endLine);
    const normalizedSnippet = input.snippet?.replace(/\r\n?/g, "\n");
    const entry: DiffReviewComment = {
      id: createCommentId(),
      workspacePath: input.workspacePath,
      path: input.path,
      startLine,
      endLine,
      ...(normalizedSnippet && normalizedSnippet.trim() ? { snippet: normalizedSnippet } : {}),
      comment: trimmedComment,
      createdAt: Date.now(),
    };
    set((state) => ({
      byWorkspace: {
        ...state.byWorkspace,
        [input.workspacePath]: [...(state.byWorkspace[input.workspacePath] ?? []), entry],
      },
    }));
    return entry;
  },

  updateComment(id, comment) {
    const trimmed = comment.trim();
    if (!trimmed) return false;
    let updated = false;
    set((state) => {
      for (const [workspacePath, list] of Object.entries(state.byWorkspace)) {
        const idx = list.findIndex((item) => item.id === id);
        if (idx === -1) continue;
        updated = true;
        const nextList = list.slice();
        nextList[idx] = { ...list[idx], comment: trimmed };
        return {
          byWorkspace: {
            ...state.byWorkspace,
            [workspacePath]: nextList,
          },
        };
      }
      return state;
    });
    return updated;
  },

  removeComment(id) {
    set((state) => {
      for (const [workspacePath, list] of Object.entries(state.byWorkspace)) {
        if (!list.some((item) => item.id === id)) continue;
        const nextList = list.filter((item) => item.id !== id);
        const nextByWorkspace = { ...state.byWorkspace };
        if (nextList.length === 0) {
          delete nextByWorkspace[workspacePath];
        } else {
          nextByWorkspace[workspacePath] = nextList;
        }
        return { byWorkspace: nextByWorkspace };
      }
      return state;
    });
  },

  clearWorkspaceComments(workspacePath) {
    set((state) => {
      if (!(workspacePath in state.byWorkspace)) return state;
      const nextByWorkspace = { ...state.byWorkspace };
      delete nextByWorkspace[workspacePath];
      return { byWorkspace: nextByWorkspace };
    });
  },

  clearFileComments(workspacePath, path) {
    set((state) => {
      const list = state.byWorkspace[workspacePath];
      if (!list || !list.some((item) => item.path === path)) return state;
      const nextList = list.filter((item) => item.path !== path);
      const nextByWorkspace = { ...state.byWorkspace };
      if (nextList.length === 0) {
        delete nextByWorkspace[workspacePath];
      } else {
        nextByWorkspace[workspacePath] = nextList;
      }
      return { byWorkspace: nextByWorkspace };
    });
  },
}));
