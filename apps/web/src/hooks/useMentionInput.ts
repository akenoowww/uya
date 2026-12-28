import { useEffect, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import type { RpcCall } from "@ide/protocol";
import { extractMentionQuery } from "../components/MentionMenu";
import type { MentionItem } from "../components/MentionMenu";
import { hasTerminalOutput } from "../terminalBuffer";
import { isImeComposing } from "../workbenchStore";

interface UseMentionInputOptions {
  value: string;
  cursor: number;
  root: string | null;
  rpc: RpcCall | undefined;
  onChange: (next: string) => void;
  onAttachFile: (path: string) => void;
  onAttachGitDiff: (staged: boolean) => void;
  onAttachTerminal: () => void;
  onFocusInput: (cursor: number) => void;
}

const STATIC_MENTIONS: readonly MentionItem[] = [
  { kind: "git-diff", id: "git-diff", label: "@git-diff", description: "Рабочие изменения", staged: false },
  { kind: "git-diff", id: "git-staged", label: "@git-staged", description: "Изменения в индексе", staged: true },
  { kind: "terminal", id: "terminal", label: "@terminal", description: "Вывод терминала" },
];

export function useMentionInput({
  value,
  cursor,
  root,
  rpc,
  onChange,
  onAttachFile,
  onAttachGitDiff,
  onAttachTerminal,
  onFocusInput,
}: UseMentionInputOptions) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  const match = useMemo(() => (dismissed ? null : extractMentionQuery(value, cursor)), [dismissed, value, cursor]);
  const matchOpen = Boolean(match);
  const query = match?.query ?? "";
  // Key the response to this search, including the workspace. While debouncing or
  // loading, never let Enter attach an item left over from the previous query.
  const search = useMemo(() => matchOpen && root && rpc ? { root, rpc, query } : null, [matchOpen, root, rpc, query]);
  const [result, setResult] = useState<{ search: NonNullable<typeof search>; paths: string[] }>();
  const loading = !!search && result?.search !== search;
  const files = result?.search === search ? result?.paths : undefined;

  useEffect(() => {
    setDismissed(false);
    setSelectedIndex(0);
  }, [value, root]);

  useEffect(() => {
    if (!search) return;
    let active = true;
    const timer = setTimeout(() => {
      void search.rpc("workspace.files", { query: search.query, limit: 10, workspacePath: search.root })
        .then((paths) => { if (active) setResult({ search, paths }); })
        .catch(() => { if (active) setResult({ search, paths: [] }); });
    }, 60);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search]);

  const items = useMemo<MentionItem[]>(() => {
    if (!match) return [];
    const q = query.toLowerCase();
    const statics = STATIC_MENTIONS.filter((item) => {
      if (item.kind === "git-diff" && !root) return false;
      if (item.kind === "terminal" && !hasTerminalOutput(root)) return false;
      return !q || item.id.includes(q) || item.label.slice(1).includes(q);
    });
    const fileItems: MentionItem[] = (files ?? []).map((path) => ({
      kind: "file",
      id: `file:${path}`,
      label: path.split(/[\\/]/).at(-1) ?? path,
      path,
    }));
    return [...statics, ...fileItems].slice(0, 12);
  }, [files, match, query, root]);

  const activeIndex = items.length ? Math.min(selectedIndex, items.length - 1) : 0;

  function applyMention(item: MentionItem) {
    if (!match) return;
    const before = value.slice(0, match.start);
    const after = value.slice(cursor);
    const cleaned = `${before}${after.startsWith(" ") ? after.slice(1) : after}`;
    onChange(cleaned);
    setDismissed(true);
    setSelectedIndex(0);
    if (item.kind === "file") onAttachFile(item.path);
    else if (item.kind === "git-diff") onAttachGitDiff(item.staged);
    else onAttachTerminal();
    requestAnimationFrame(() => onFocusInput(before.length));
  }

  function handleMentionKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (isImeComposing(event) || (!items.length && !loading)) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissed(true);
      return true;
    }
    const pick = !event.shiftKey && (event.key === "Tab" || event.key === "Enter");
    if (!items.length) {
      if (pick) event.preventDefault();
      return pick;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((current) => (current + 1) % items.length);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((current) => (current - 1 + items.length) % items.length);
      return true;
    }
    if (pick) {
      event.preventDefault();
      applyMention(items[activeIndex]);
      return true;
    }
    return false;
  }

  return {
    mentionItems: items,
    loading,
    activeMentionIndex: activeIndex,
    applyMention,
    handleMentionKeyDown,
  };
}
