import { useEffect, useState } from "react";
import { CONVERSATION_PAGE_SIZE, type ConversationSummary, type RunDetail } from "@ide/protocol";
import type { Bridge } from "./bridge";
import { extractRunReplyText } from "./components/JudgeModal";
import { useWorkbench } from "./workbenchContext";

// Keep only the visible text while walking through large event histories.
export async function readConversationMarkdown(bridge: Bridge, conversation: Pick<ConversationSummary, "id" | "workspacePath">) {
  const { id, workspacePath } = conversation;
  const pages: string[] = [];
  const seen = new Set<string>();
  let beforeRunId: string | undefined;
  for (;;) {
    const rows: RunDetail[] = await bridge.rpc("runs.conversation", { id, workspacePath, beforeRunId });
    if (!rows.length) break;
    pages.push(rows.map((detail) => {
      const { run } = detail;
      if (seen.has(run.id)) throw new Error("История изменилась. Повторите копирование.");
      seen.add(run.id);
      const provider = run.providerName ?? run.providerId;
      const prompt = [run.prompt, ...detail.events.flatMap((e) => e.type === "steer" ? [e.text] : [])].join("\n\n");
      return `## Вы\n\n${prompt}\n\n## ${provider}${run.model ? ` (${run.model})` : ""}\n\n${extractRunReplyText(detail)}`;
    }).join("\n\n---\n\n"));
    if (rows.length < CONVERSATION_PAGE_SIZE) break;
    beforeRunId = rows[0].run.id;
  }
  return pages.reverse().join("\n\n---\n\n");
}

export function useConversationCopy() {
  const { store } = useWorkbench();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 3200);
    return () => clearTimeout(timer);
  }, [message]);

  async function copy(conversation: ConversationSummary) {
    const { bridge, workspace } = store.getState();
    if (!bridge || busy || (workspace?.path ?? null) !== conversation.workspacePath) return;
    setBusy(true);
    setMessage("");
    try {
      const text = await readConversationMarkdown(bridge, conversation);
      const current = store.getState();
      if (workspace !== current.workspace || bridge !== current.bridge) return;
      if (!text) {
        setMessage("В чате нет сообщений.");
        return;
      }
      await navigator.clipboard.writeText(text);
      setMessage("Чат скопирован в Markdown");
    } catch {
      setMessage("Не удалось скопировать чат. Проверьте доступ к буферу обмена.");
    } finally {
      setBusy(false);
    }
  }

  return { copy, busy, status: busy ? "Копирование чата…" : message };
}
