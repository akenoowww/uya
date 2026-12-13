import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ActionIcon } from "@mantine/core";
import { ArrowDown, ArrowUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import { blockMatches, MAX_MATCHES } from "../threadFind";
import { focusPaneInput, formatShortcut } from "../shortcuts";
import { useWorkbench } from "../workbenchContext";
import { HintTooltip } from "./Tooltip";

const messageBlocks = "[data-chat-prompt], .markdown :is(p, pre, li, h1, h2, h3, h4, h5, h6, th, td)";

function* textLines(block: HTMLElement) {
  // Monaco renders a line break as a <br> between groups of token spans.
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) {
      if (nodes.length) yield nodes;
      nodes = [];
    } else if (node instanceof Text && node.parentElement?.closest(messageBlocks) === block) {
      nodes.push(node);
    }
  }
  if (nodes.length) yield nodes;
}

function messageRanges(root: HTMLElement, query: string, matchCase: boolean) {
  const ranges: Range[] = [];
  if (!query.trim()) return ranges;
  for (const block of root.querySelectorAll<HTMLElement>(messageBlocks)) {
    if (block.closest("[hidden], [aria-hidden=true]")) continue;
    for (const nodes of textLines(block)) {
      const hits = blockMatches(nodes.map((node) => node.data), query, matchCase, MAX_MATCHES + 1 - ranges.length);
      for (const hit of hits) {
        const range = document.createRange();
        range.setStart(nodes[hit.startNode], hit.startOffset);
        range.setEnd(nodes[hit.endNode], hit.endOffset);
        ranges.push(range);
      }
      if (ranges.length > MAX_MATCHES) return ranges;
    }
  }
  return ranges;
}

function reveal(root: HTMLElement, range: Range) {
  const rect = range.getBoundingClientRect();
  const view = root.getBoundingClientRect();
  root.scrollTop += rect.top - view.top - (view.height - Math.min(rect.height, view.height)) / 2;
  const pre = range.startContainer.parentElement?.closest("pre");
  if (pre) {
    const code = pre.getBoundingClientRect();
    if (rect.left < code.left || rect.right > code.right) pre.scrollLeft += rect.left - code.left - 16;
  }
}

export function ThreadFindButton({ pane }: { pane?: string }) {
  const { openThreadFind } = useWorkbench();
  return <HintTooltip label="Найти в чате" shortcut={formatShortcut("find-in-chat")}>
    <ActionIcon aria-label="Найти в чате" variant="subtle" color="gray" className="quiet-icon-btn"
      onClick={() => openThreadFind(pane)}>
      <MagnifyingGlass size={16} />
    </ActionIcon>
  </HintTooltip>;
}

interface FindProps {
  pane?: string;
  scroll: RefObject<HTMLDivElement | null>;
}

export function ThreadFind({ scroll, pane }: FindProps) {
  const { threadFind } = useWorkbench();
  const [request, setRequest] = useState<{ selection: string }>();
  useEffect(() => threadFind.register(pane ?? "agent", (open) => {
    const selection = window.getSelection();
    const selected = selection?.anchorNode && selection.focusNode && scroll.current?.contains(selection.anchorNode)
      && scroll.current.contains(selection.focusNode) ? selection.toString().trim().slice(0, 512) : "";
    setRequest(open ? { selection: selected } : undefined);
  }), [pane, scroll, threadFind]);

  if (!request) return null;
  return <FindBar scroll={scroll} request={request} onClose={() => {
    setRequest(undefined);
    focusPaneInput(pane);
  }} />;
}

function FindBar({ scroll, request, onClose }: Pick<FindProps, "scroll"> & {
  request: { selection: string };
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(request.selection);
  const [matchCase, setMatchCase] = useState(false);
  const [matches, setMatches] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const count = Math.min(MAX_MATCHES, matches.length);
  const current = count ? Math.min(index, count - 1) : 0;
  const supportsHighlights = typeof Highlight !== "undefined" && !!CSS.highlights;

  useLayoutEffect(() => {
    if (request.selection) setQuery(request.selection);
    const frame = requestAnimationFrame(() => {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  useEffect(() => {
    const root = scroll.current;
    if (!root || !query.trim()) {
      setMatches([]);
      return;
    }
    const update = (initial: boolean) => {
      const next = messageRanges(root, query, matchCase);
      setMatches(next);
      if (initial) {
        setIndex(0);
        if (next[0]) reveal(root, next[0]);
      }
    };
    update(true);
    // Streaming output and asynchronously highlighted code can replace text nodes.
    let timer = 0;
    const observer = new MutationObserver(() => {
      if (timer) return;
      timer = window.setTimeout(() => { timer = 0; update(false); }, 180);
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [scroll, query, matchCase]);

  useLayoutEffect(() => {
    if (!count) return;
    if (!supportsHighlights) {
      const selected = window.getSelection();
      selected?.removeAllRanges();
      selected?.addRange(matches[current]);
      return () => {
        if (selected?.rangeCount && selected.getRangeAt(0) === matches[current]) selected.removeAllRanges();
      };
    }
    const active = new Highlight(matches[current]);
    active.priority = 1;
    CSS.highlights.set("uya-find", new Highlight(...matches.slice(0, count)));
    CSS.highlights.set("uya-find-current", active);
    return () => {
      CSS.highlights.delete("uya-find");
      CSS.highlights.delete("uya-find-current");
    };
  }, [matches, count, current, supportsHighlights]);

  function move(step: number) {
    if (!count || !scroll.current) return;
    const next = (current + count + step) % count;
    setIndex(next);
    reveal(scroll.current, matches[next]);
  }

  return <div role="search" aria-label="Найти в чате" className="thread-find" onKeyDown={(event) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.target === field.current && ["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      move(event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1);
    }
  }}>
    <MagnifyingGlass size={15} aria-hidden />
    <input ref={field} value={query} maxLength={512} autoComplete="off" spellCheck={false}
      aria-label="Поиск в загруженных сообщениях" placeholder="Найти в чате" onChange={(e) => setQuery(e.target.value)} />
    <span role="status" aria-live="polite" data-empty={!!query.trim() && !count}>
      {query.trim() ? count ? `${current + 1} / ${count}${matches.length > count ? "+" : ""}` : "Нет совпадений" : ""}
    </span>
    <HintTooltip label="Учитывать регистр">
      <button type="button" aria-label="Учитывать регистр" aria-pressed={matchCase} onClick={() => setMatchCase(!matchCase)}>Aa</button>
    </HintTooltip>
    <HintTooltip label="Предыдущее совпадение" shortcut="Shift+Enter">
      <button type="button" disabled={!count} aria-label="Предыдущее совпадение" onClick={() => move(-1)}><ArrowUp size={15} /></button>
    </HintTooltip>
    <HintTooltip label="Следующее совпадение" shortcut="Enter">
      <button type="button" disabled={!count} aria-label="Следующее совпадение" onClick={() => move(1)}><ArrowDown size={15} /></button>
    </HintTooltip>
    <HintTooltip label="Закрыть поиск" shortcut="Esc">
      <button type="button" aria-label="Закрыть поиск" onClick={onClose}><X size={15} /></button>
    </HintTooltip>
  </div>;
}
