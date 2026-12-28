import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@mantine/core";
import { ArrowUp } from "@phosphor-icons/react";
import { CONVERSATION_PAGE_SIZE, type RunDetail } from "@ide/protocol";
import { useWorkbenchState } from "../workbenchContext";

// Older turns are for display only. They neither enter the model's context
// nor replay old events into the live tool and approval streams.
export function ConversationTurns({ id, workspacePath, recent, children }: {
  id: string;
  workspacePath: string | null;
  recent: RunDetail[];
  children: (detail: RunDetail) => ReactNode;
}) {
  const bridge = useWorkbenchState((state) => state.bridge);
  const count = useWorkbenchState((state) => state.allConversations
    .find((item) => item.id === id && item.workspacePath === workspacePath)?.turnCount);
  const [older, setOlder] = useState<RunDetail[]>([]);
  const [status, setStatus] = useState<"ready" | "loading" | "failed" | "end">("ready");
  const column = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ node: Element; top: number } | null>(null);
  const recentIds = new Set(recent.map(({ run }) => run.id));
  const rows = [...older.filter(({ run }) => !recentIds.has(run.id)), ...recent];
  const hasMore = status !== "end" && bridge && rows.length > 0 &&
    (count == null ? rows.length >= CONVERSATION_PAGE_SIZE : count > rows.length);

  useLayoutEffect(() => {
    const previous = anchor.current;
    const scroll = column.current?.parentElement;
    if (previous && scroll && previous.node.isConnected) {
      scroll.scrollTop += previous.node.getBoundingClientRect().top - previous.top;
    }
    anchor.current = null;
  }, [older]);

  async function loadEarlier() {
    if (!hasMore || status === "loading") return;
    setStatus("loading");
    try {
      const page = await bridge.rpc("runs.conversation", { id, workspacePath, beforeRunId: rows[0].run.id });
      if (!column.current) return;
      const seen = new Set(rows.map(({ run }) => run.id));
      const additional = page.filter(({ run }) => !seen.has(run.id));
      const node = column.current.querySelector(".agent-turn");
      if (node) anchor.current = { node, top: node.getBoundingClientRect().top };
      setOlder([...additional, ...older]);
      setStatus(additional.length < CONVERSATION_PAGE_SIZE ? "end" : "ready");
    } catch {
      setStatus("failed");
    }
  }

  return <div className="agent-thread-column" ref={column}>
    {hasMore && <Button size="xs" variant="light" radius="xl" mx="auto" leftSection={<ArrowUp size={14} />}
      loading={status === "loading"} onClick={() => void loadEarlier()}>
      {status === "failed" ? "Не удалось загрузить. Повторить" : "Показать ранние сообщения"}
    </Button>}
    {rows.map(children)}
  </div>;
}
