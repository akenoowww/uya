import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentActivity } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { activeChatPane } from "../workbenchStore";

const SETTINGS = "uya:studio:preferences:1";
const SESSION = "uya:studio:session:1";
export const languages = { "ru-RU": "Русский", "en-US": "English", "kk-KZ": "Қазақша", "ky-KG": "Кыргызча" };
export type Preferences = { restore: boolean; alerts: boolean; language: keyof typeof languages };

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}

export function getPreferences(): Preferences {
  const saved = read(SETTINGS);
  return {
    restore: saved?.restore === true, alerts: saved?.alerts === true,
    language: Object.hasOwn(languages, saved?.language) ? saved.language : "ru-RU",
  };
}

export function setPreferences(value: Preferences) {
  localStorage.setItem(SETTINGS, JSON.stringify(value));
  if (!value.restore) localStorage.removeItem(SESSION);
}

export function useResumeSession(restore: boolean) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((state) => state.bridge);
  const initialized = useRef(false);
  useEffect(() => {
    if (!bridge) return;
    const { store } = workbench;
    const startup = !initialized.current;
    initialized.current = true;
    if (!restore) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const start = async () => {
      const session = startup ? read(SESSION) : null;
      const initial = store.getState();
      if (!initial.workspace && !initial.choosingProject && !initial.composer && typeof session?.root === "string"
        && initial.recentWorkspaces.includes(session.root)) {
        const summary = initial.allConversations.find((item) => item.workspacePath === session.root && item.id === session.id);
        await workbench.pickProject(false, session.root, () => {
          if (cancelled || !summary || store.getState().workspace?.path !== session.root) return;
          if (store.getState().uiMode === "agent") void workbench.openThread(summary);
          else void workbench.resumeConversation(summary);
        });
      }
      if (cancelled) return;
      let previous: string | null | undefined;
      const remember = () => {
        const state = store.getState();
        if (!state.bridge || state.choosingProject) return;
        const root = state.workspace?.path;
        const id = state.uiMode === "agent" ? state.activeConversationId : activeChatPane(state.dock)?.config.conversationId;
        const next = root ? JSON.stringify({ root, id }) : null;
        if (next === previous) return;
        previous = next;
        try {
          if (next) localStorage.setItem(SESSION, next);
          else localStorage.removeItem(SESSION);
        } catch { /* Storage restrictions must not interrupt the workbench. */ }
      };
      remember();
      unsubscribe = store.subscribe(remember);
    };
    void start().catch((reason) => workbench.core.reportError(errorMessage(reason)));
    return () => { cancelled = true; unsubscribe?.(); };
  }, [workbench, bridge, restore]);
}

export type StudioAlert = { key: string; message: string };

export function activityAlerts(rows: AgentActivity[]): StudioAlert[] {
  return rows.flatMap<StudioAlert>((row) => {
    if (row.status === "running") return [
      ...row.approvals.map(({ requestId }) => ({ key: row.id + "/" + requestId, message: row.provider + " ждёт подтверждения" })),
      ...(row.inputs ?? []).map(({ requestId }) => ({ key: row.id + "/" + requestId, message: row.provider + " ждёт ответа" })),
    ];
    const status = { failed: "завершил работу с ошибкой", cancelled: "остановлен", succeeded: "завершил работу" };
    return [{ key: row.id, message: row.provider + " " + status[row.status] }];
  });
}

export function useAgentFeed(enabled: boolean, alerts: boolean, notify: (update: StudioAlert) => void) {
  const bridge = useWorkbenchState((state) => state.bridge);
  const workspacePath = useWorkbenchState((state) => state.workspace?.path);
  const [snapshot, setSnapshot] = useState<{ root: string; rows?: AgentActivity[]; error?: string }>();
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => { seen.current = null; }, [workspacePath, bridge, alerts]);
  useEffect(() => {
    if (!enabled || !bridge || !workspacePath) { setSnapshot(undefined); return; }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const rows = await bridge.rpc("studio.activity", { workspacePath });
        if (disposed) return;
        setSnapshot({ root: workspacePath, rows });
        if (alerts) {
          const updates = activityAlerts(rows);
          const previous = seen.current;
          if (previous) {
            const fresh = updates.filter((item) => !previous.has(item.key));
            if (fresh.length > 3) notify({ key: "group", message: "Новых событий у агентов · " + fresh.length });
            else fresh.forEach(notify);
          }
          seen.current = new Set(updates.map((item) => item.key));
        }
      } catch (reason) {
        if (!disposed) setSnapshot({ root: workspacePath, error: errorMessage(reason) });
      }
      if (!disposed) timer = setTimeout(poll, 2500);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [bridge, enabled, alerts, workspacePath, reload, notify]);
  return { ...(snapshot?.root === workspacePath ? snapshot : undefined), refresh };
}
export type Feed = ReturnType<typeof useAgentFeed>;
