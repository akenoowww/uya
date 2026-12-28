import { useEffect } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Workbench } from "./workbench";
import { isImeComposing, routingTargets } from "./workbenchStore";
import { browserOnly } from "./bridge";
import { currentDocument, editorTabId } from "./editorTabs";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export interface ShortcutEntry {
  id: string;
  label: string;
  category: "Навигация" | "Чат и агенты" | "Рабочая область";
  mac: string[];
  other: string[];
}

const allShortcuts: readonly ShortcutEntry[] = [
  { id: "studio", label: "Открыть студию", category: "Навигация", mac: ["⌘", "⇧", "U"], other: ["Ctrl", "Shift", "U"] },
  { id: "palette", label: "Палитра команд", category: "Навигация", mac: ["⌘", "K"], other: ["Ctrl", "K"] },
  { id: "quick-open", label: "Быстрое открытие файла", category: "Навигация", mac: ["⌘", "P"], other: ["Ctrl", "P"] },
  { id: "close-doc", label: "Закрыть файл или сравнение", category: "Навигация", mac: ["⌘", "W"], other: ["Ctrl", "W"] },
  { id: "cycle-doc", label: "Переключить файлы и сравнения", category: "Навигация", mac: ["⌘", "⌥", "←/→"], other: ["Ctrl", "PgUp/PgDn"] },
  { id: "shortcuts", label: "Горячие клавиши", category: "Навигация", mac: ["⌘", "/"], other: ["Ctrl", "/"] },
  { id: "focus-input", label: "Фокус в поле ввода", category: "Навигация", mac: ["⌘", "L"], other: ["Ctrl", "L"] },
  { id: "focus-split", label: "Переключить сплит 1–9", category: "Навигация", mac: ["⌘", "1–9"], other: ["Ctrl", "1–9"] },
  { id: "send", label: "Отправить сообщение", category: "Чат и агенты", mac: ["↵"], other: ["Enter"] },
  { id: "newline", label: "Новая строка", category: "Чат и агенты", mac: ["⇧", "↵"], other: ["Shift", "Enter"] },
  { id: "new-split", label: "Правая панель / Новый сплит", category: "Чат и агенты", mac: ["⌘", "\\"], other: ["Ctrl", "\\"] },
  { id: "new-conversation", label: "Новый чат", category: "Чат и агенты", mac: ["⌘", "N"], other: ["Ctrl", "N"] },
  { id: "cycle-access-mode", label: "Переключить режим доступа", category: "Чат и агенты", mac: ["⌘", "⇧", "A"], other: ["Ctrl", "Shift", "A"] },
  { id: "find-in-chat", label: "Найти в чате", category: "Чат и агенты", mac: ["⌘", "F"], other: ["Ctrl", "F"] },
  { id: "toggle-broadcast", label: "Режим «Сравнить» / Broadcast", category: "Чат и агенты", mac: ["⌘", "⇧", "B"], other: ["Ctrl", "Shift", "B"] },
  { id: "toggle-terminal", label: "Открыть CLI выбранной модели", category: "Чат и агенты", mac: ["⌘", "⇧", "T"], other: ["Ctrl", "Shift", "T"] },
  { id: "cancel-run", label: "Остановить выполнение", category: "Чат и агенты", mac: ["⌘", "."], other: ["Ctrl", "."] },
  { id: "recall-prompt", label: "Предыдущий запрос (в пустом поле)", category: "Чат и агенты", mac: ["↑"], other: ["↑"] },
  { id: "open-project", label: "Открыть папку проекта", category: "Рабочая область", mac: ["⌘", "O"], other: ["Ctrl", "O"] },
  { id: "toggle-explorer", label: "Боковая панель", category: "Рабочая область", mac: ["⌘", "B"], other: ["Ctrl", "B"] },
  { id: "project-files", label: "Файлы проекта", category: "Рабочая область", mac: ["⌘", "⇧", "E"], other: ["Ctrl", "Shift", "E"] },
  { id: "toggle-search", label: "Поиск по проекту", category: "Рабочая область", mac: ["⌘", "⇧", "F"], other: ["Ctrl", "Shift", "F"] },
  { id: "toggle-git", label: "Git и изменения", category: "Рабочая область", mac: ["⌘", "⇧", "G"], other: ["Ctrl", "Shift", "G"] },
  { id: "toggle-history", label: "История и чаты", category: "Рабочая область", mac: ["⌘", "⇧", "H"], other: ["Ctrl", "Shift", "H"] },
  { id: "open-prompts", label: "Библиотека промптов", category: "Рабочая область", mac: ["⌘", "⇧", "L"], other: ["Ctrl", "Shift", "L"] },
  { id: "open-terminal", label: "Встроенный терминал", category: "Рабочая область", mac: ["⌘", "J"], other: ["Ctrl", "J"] },
  { id: "open-settings", label: "Настройки", category: "Рабочая область", mac: ["⌘", ","], other: ["Ctrl", ","] },
  { id: "open-rules", label: "Правила маршрутизации", category: "Рабочая область", mac: ["⌘", "⇧", "R"], other: ["Ctrl", "Shift", "R"] },
];

export const SHORTCUTS: readonly ShortcutEntry[] = browserOnly ? [
  ...allShortcuts.filter(({ id }) => ["palette", "shortcuts", "toggle-explorer", "open-prompts", "open-settings"].includes(id)),
  { id: "new-conversation", label: "Новый черновик", category: "Рабочая область", mac: ["⌘", "⌥", "N"], other: ["Ctrl", "Alt", "N"] },
  { id: "save-draft", label: "Сохранить черновик", category: "Рабочая область", mac: ["⌘", "↵"], other: ["Ctrl", "Enter"] },
] : allShortcuts;

/** Recognize the same physical keys when typing in Cyrillic. */
export function shortcutKey(event: Pick<KeyboardEvent, "key" | "code">) {
  const key = event.key.toLowerCase();
  if (event.code === "Slash" && (key === "." || key === ",")) return "/";
  if (!/\p{Script=Cyrillic}/u.test(key)) return key;
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(-1).toLowerCase();
  return event.code === "Comma" ? "," : event.code === "Period" ? "." : key;
}

export function formatShortcut(id: string): string {
  const entry = SHORTCUTS.find((item) => item.id === id);
  if (!entry) return "";
  return (isMac ? entry.mac : entry.other).join(isMac ? "" : "+");
}

/**
 * IME-safe Enter-to-submit check for chat textareas.
 * Plain Enter (without Shift/Alt) or Cmd/Ctrl+Enter submits; Shift+Enter inserts a newline.
 * Checks both `isComposing` and `keyCode === 229` before modifier keys to guard WebKit/Safari IME confirmation.
 */
export function isEnterSubmit(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean {
  if (event.key !== "Enter") return false;
  if (isImeComposing(event)) return false;
  if (event.metaKey || event.ctrlKey) return true;
  if (event.shiftKey || event.altKey) return false;
  return true;
}

export function focusPaneInput(paneId: string | undefined) {
  const selector = paneId
    ? `textarea[data-pane-input="${CSS.escape(paneId)}"]`
    : "#prompt-input";
  const target = document.querySelector<HTMLTextAreaElement>(selector) ?? document.getElementById("prompt-input");
  target?.focus();
}

function isInsideTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(".xterm, .terminal-viewport"));
}

function hasOpenModal(): boolean {
  return Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'));
}

export function useWorkbenchShortcuts(
  workbench: Workbench,
  controls: {
    togglePalette: () => void;
    openQuickOpen: () => void;
    openShortcuts: () => void;
  },
) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.isComposing || event.defaultPrevented) return;
      if (isInsideTerminal(event.target) && !isMac) return;

      if (workbench.store.getState().studioPage) return;
      const key = shortcutKey(event);
      if (browserOnly && !((key === "n" && event.altKey) || ["k", "/", ",", "b"].includes(key)
        || (key === "l" && event.shiftKey))) return;
      if (key === "k" || (event.shiftKey && key === "p")) {
        event.preventDefault();
        controls.togglePalette();
        return;
      }
      if (hasOpenModal()) return;
      const state = workbench.store.getState();
      if (state.uiMode === "agent" && state.rightPanelOpen && !state.terminalOpen && !event.shiftKey) {
        const active = currentDocument(state);
        const direction = isMac && event.altKey ? (key === "arrowleft" ? -1 : key === "arrowright" ? 1 : 0)
          : key === "pageup" ? -1 : key === "pagedown" ? 1 : 0;
        if (active && key === "w" && !event.altKey) {
          event.preventDefault();
          workbench.closeEditorTab(active);
          return;
        }
        if (active && direction && state.editorTabs.length) {
          event.preventDefault();
          const tabs = state.editorTabs;
          const index = tabs.findIndex((item) => editorTabId(item) === editorTabId(active));
          const tab = tabs[(index + direction + tabs.length) % tabs.length];
          if (tab.kind === "file") workbench.openFileInApp(tab.path);
          else workbench.openDiffInApp(tab.target);
          return;
        }
      }
      if (key === "e" && event.shiftKey) {
        event.preventDefault();
        if (state.uiMode === "agent") workbench.toggleRightPanel("files");
        else workbench.toggleSidebar("explorer");
        return;
      }
      if (event.shiftKey && (key === "u" || event.code === "KeyU")) {
        event.preventDefault();
        workbench.openStudio();
        return;
      }
      if (event.shiftKey && (key === "a" || event.code === "KeyA")) {
        event.preventDefault();
        workbench.cycleAccessMode();
        return;
      }

      if (key === "p" && !event.shiftKey) {
        event.preventDefault();
        controls.openQuickOpen();
        return;
      }
      if (key === "/") {
        event.preventDefault();
        controls.openShortcuts();
        return;
      }
      if (key === "," && !event.shiftKey) {
        event.preventDefault();
        workbench.openSettings();
        return;
      }
      if (key === "o" && !event.shiftKey) {
        event.preventDefault();
        void workbench.pickProject();
        return;
      }
      if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") workbench.toggleLeftSidebar();
        else workbench.toggleSidebar("explorer");
        return;
      }
      if (key === "b" && event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") workbench.setWorkMode("race");
        else workbench.toggleBroadcast();
        return;
      }
      if (key === "g" && event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") workbench.toggleRightPanel("git");
        else workbench.toggleSidebar("git");
        return;
      }
      if (key === "f" && !event.shiftKey && !event.altKey) {
        if (event.target instanceof Element && event.target.closest(".monaco-editor, .monaco-diff-editor, .xterm, .terminal-viewport")) return;
        if (workbench.openThreadFind()) event.preventDefault();
        return;
      }
      if (key === "f" && event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") workbench.openSearch();
        else workbench.toggleSidebar("search");
        return;
      }
      if (key === "h" && event.shiftKey) {
        event.preventDefault();
        if (state.uiMode === "agent") workbench.openChatSearch();
        else workbench.toggleSidebar("history");
        return;
      }
      if (key === "l" && event.shiftKey) {
        event.preventDefault();
        workbench.openPromptLibrary();
        return;
      }
      if (key === "r" && event.shiftKey) {
        event.preventDefault();
        workbench.openRules();
        return;
      }
      if (key === "\\" && !event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") {
          workbench.toggleRightPanel();
        } else {
          const created = workbench.dock.newSplit();
          if (created) requestAnimationFrame(() => focusPaneInput(created));
        }
        return;
      }
      if (key === "j" && !event.shiftKey) {
        event.preventDefault();
        workbench.toggleTerminalDrawer();
        return;
      }
      if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") {
          workbench.startNewThread();
        } else {
          const pane = workbench.activeChatPane();
          if (pane) {
            workbench.startNewConversation(pane.id);
            requestAnimationFrame(() => focusPaneInput(pane.id));
          }
        }
        return;
      }
      if (key === "t" && event.shiftKey) {
        event.preventDefault();
        if (state.uiMode === "agent") {
          workbench.openNativeCli();
          return;
        }
        const pane = workbench.activeChatPane();
        if (pane) {
          const nextMode = pane.config.mode === "terminal" ? "structured" : "terminal";
          workbench.dock.configure(pane.id, { mode: nextMode });
        }
        return;
      }
      if (key === "l" && !event.shiftKey) {
        event.preventDefault();
        if (workbench.store.getState().uiMode === "agent") {
          focusPaneInput(undefined);
        } else {
          const pane = workbench.activeChatPane();
          if (pane) {
            workbench.dock.activate(pane.id);
            focusPaneInput(pane.id);
          } else {
            focusPaneInput(undefined);
          }
        }
        return;
      }
      if (key === "." && !event.shiftKey) {
        event.preventDefault();
        const state = workbench.store.getState();
        if (state.uiMode === "agent") {
          workbench.cancelActiveAgentRuns();
          return;
        }
        const { selected } = routingTargets(state.providers, state.dock, false);
        const runningId = selected ? workbench.activeRunIdForPane(selected.id) : undefined;
        if (runningId) void workbench.core.cancelRun(runningId);
        return;
      }
      if (!event.shiftKey && !event.altKey && /^[1-9]$/.test(key)) {
        const index = Number(key) - 1;
        const pane = workbench.store.getState().dock.chatPanes[index];
        if (pane) {
          event.preventDefault();
          workbench.dock.activate(pane.id);
          requestAnimationFrame(() => focusPaneInput(pane.id));
        }
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workbench, controls]);
}
