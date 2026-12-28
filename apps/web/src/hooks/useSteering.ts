import { useRef, useState, type KeyboardEvent } from "react";
import type { RunDetail } from "@ide/protocol";
import { errorMessage, type Bridge } from "../bridge";

export function useSteering(
  detail: RunDetail | undefined, bridge: Bridge | null, draft: string, hasAttachments: boolean,
  clear: () => void, report: (message: string) => void,
) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const current = useRef({ detail, draft, bridge });
  current.current = { detail, draft, bridge };
  const state = detail?.events.findLast((event) => event.type === "steering");
  const available = !!bridge && detail?.run.status === "running" && !!state?.available;
  const restart = !!state?.restart;
  const text = draft.trim();
  const ready = available && !busy && !hasAttachments && !!text && !text.startsWith("/") && text.length <= 8000;
  const title = hasAttachments ? "Для вложений и шаблонов используйте очередь"
    : text.length > 8000 ? "В уточнении может быть до 8000 символов"
    : restart ? "Остановить текущую генерацию и продолжить задачу новым запросом к той же модели"
    : "Передать текст в текущий ход (Alt + Enter)";

  async function send() {
    if (active.current || !ready || !detail || !bridge) return;
    active.current = true;
    setBusy(true);
    const runId = detail.run.id;
    try {
      await bridge.rpc("runs.steer", { runId, text, restart });
      if (current.current.detail?.run.id === runId && current.current.bridge === bridge && current.current.draft === draft) clear();
    } catch (reason) {
      // Never replay a message on a lost acknowledgment.
      if (current.current.detail?.run.id === runId) report(errorMessage(reason));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!available || restart || !event.altKey || event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    event.preventDefault();
    if (!event.repeat) void send();
    return true;
  }

  return { available, ready, busy, restart, send, handleKey, title,
    label: busy ? "Отправляю…" : restart ? "Прервать и уточнить" : "Направить сейчас" };
}
