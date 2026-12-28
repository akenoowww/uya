// Keep find local to each visible transcript. Editor and terminal panes own their shortcuts.
export function createThreadFind() {
  const panes = new Map<string, (show: boolean) => void>();
  return {
    register(pane: string, toggle: (show: boolean) => void) {
      panes.set(pane, toggle);
      return () => {
        if (panes.get(pane) === toggle) panes.delete(pane);
      };
    },
    open(pane: string) {
      if (!panes.has(pane)) return false;
      for (const [id, toggle] of panes) toggle(id === pane);
      return true;
    },
  };
}

export const MAX_MATCHES = 1000;

interface Match {
  startNode: number;
  startOffset: number;
  endNode: number;
  endOffset: number;
}

// A single phrase can span several Markdown or syntax-highlighting nodes.
// Match literal text on the original string to keep UTF-16 offsets valid for DOM ranges.
export function blockMatches(parts: string[], query: string, matchCase: boolean, limit = MAX_MATCHES): Match[] {
  const matches: Match[] = [];
  if (!query || !parts.length || limit <= 0) return matches;
  // Syntax highlighting renders spaces as non-breaking spaces. Both occupy one UTF-16 unit.
  const spaces = /[\u00a0\u202f]/g;
  const literal = query.replace(spaces, " ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal, matchCase ? "gu" : "giu");
  let index = 0;
  let base = 0;
  for (const match of parts.join("").replace(spaces, " ").matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    while (index < parts.length - 1 && base + parts[index].length <= start) base += parts[index++].length;
    const startNode = index;
    const startOffset = start - base;
    while (index < parts.length - 1 && base + parts[index].length < end) base += parts[index++].length;
    matches.push({ startNode, startOffset, endNode: index, endOffset: end - base });
    if (matches.length >= limit) break;
  }
  return matches;
}
