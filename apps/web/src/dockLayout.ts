import type { DockviewApi, DockviewReadyEvent, SerializedDockview } from "dockview-react";
import { shallow } from "zustand/vanilla/shallow";
import type { DiffTarget } from "./DiffEditorPanel";
import { workspaceLabel } from "./workbenchStore";
import type { ChatPane, PaneConfig, WorkbenchStore } from "./workbenchStore";

const layoutKey = "uya:dock-layout:v1";

export type PaneParams = PaneConfig & {
  tool?: string;
  runId?: string;
  filePath?: string;
  revealLine?: number;
  revealNonce?: number;
  workspacePath?: string;
  diffTarget?: DiffTarget;
};

export function newConversationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isEditor(id: string) {
  return id === "editor" || id.startsWith("editor:") || id.startsWith("diff:");
}

function isRun(id: string) {
  return id.startsWith("run-");
}

// Patch tabs carry the full proposal in their parameters. They are transient,
// so omit them from both the panel registry and its group references.
export function layoutForStorage(layout: SerializedDockview): SerializedDockview {
  type Node = SerializedDockview["grid"]["root"];
  type Group = NonNullable<SerializedDockview["floatingGroups"]>[number]["data"];
  const keep = (id: string) => !id.startsWith("diff:apply:");
  const panels = Object.fromEntries(Object.entries(layout.panels).filter(([id]) => keep(id)));
  if (Object.keys(panels).length === Object.keys(layout.panels).length) return layout;
  const clean = (group: Group) => {
    const views = group.views.filter(keep);
    return { ...group, views, activeView: group.activeView && !keep(group.activeView) ? views[0] : group.activeView };
  };
  const visit = (node: Node): Node => ({
    ...node,
    data: Array.isArray(node.data) ? node.data.map(visit).filter((child) =>
      Array.isArray(child.data) ? child.data.length : child.data.views.length) : clean(node.data),
  });
  return {
    ...layout, panels, grid: { ...layout.grid, root: visit(layout.grid.root) },
    floatingGroups: layout.floatingGroups?.map((g) => ({ ...g, data: clean(g.data) })).filter((g) => g.data.views.length),
    popoutGroups: layout.popoutGroups?.map((g) => ({ ...g, data: clean(g.data) })).filter((g) => g.data.views.length),
  };
}

export function createDockLayout(store: WorkbenchStore) {
  let api: DockviewApi | undefined;
  let pendingTool: (() => void) | undefined;
  let nextPane = 0;
  let nextDiff = 0;
  let nextReveal = 0;
  let lastEditorId: string | undefined;
  let lastChatPaneId: string | undefined;
  let layoutSubscription: { dispose(): void } | undefined;
  let activeSubscription: { dispose(): void } | undefined;
  let removeSubscription: { dispose(): void } | undefined;

  function sync() {
    if (!api) return;
    const state = store.getState();
    const current = state.dock;
    const nextPanes: ChatPane[] = api.panels.filter(({ id }) => isRun(id))
      .map((panel) => {
        const config = { ...panel.params } as PaneConfig;
        const previous = current.chatPanes.find(({ id }) => id === panel.id);
        return previous && shallow(previous.config, config) ? previous : { id: panel.id, config };
      });
    const chatPanes = shallow(current.chatPanes, nextPanes) ? current.chatPanes : nextPanes;
    const activePaneId = api.activePanel?.id;
    if (activePaneId && isRun(activePaneId)) lastChatPaneId = activePaneId;
    if (lastChatPaneId && !chatPanes.some((pane) => pane.id === lastChatPaneId)) {
      lastChatPaneId = chatPanes[0]?.id;
    }
    const editor = lastEditorId ? api.getPanel(lastEditorId) : undefined;
    const editorId = editor?.id;
    const filePath = (editor?.params as PaneParams | undefined)?.filePath;
    const hasTerminalTool = api.panels.some((panel) => (panel.params as PaneParams | undefined)?.tool === "terminal");
    if (chatPanes === current.chatPanes
      && activePaneId === current.activePaneId
      && lastChatPaneId === current.lastChatPaneId
      && editorId === current.editorId
      && filePath === current.filePath
      && hasTerminalTool === Boolean(current.hasTerminalTool)) return;
    store.setState({
      dock: { chatPanes, activePaneId, lastChatPaneId, editorId, filePath, hasTerminalTool },
      selection: editorId === current.editorId ? state.selection : null,
    });
  }

  function save() {
    if (!api) return;
    try {
      localStorage.setItem(layoutKey, JSON.stringify(layoutForStorage(api.toJSON())));
    } catch {
      // Layout remains usable when localStorage is disabled.
    }
  }

  function addRun(
    view: DockviewApi,
    reference?: string,
    direction: "right" | "below" = "right",
    initialConfig: Partial<PaneConfig> = {},
  ) {
    let id: string;
    do { id = `run-${++nextPane}`; } while (view.getPanel(id));
    return view.addPanel({
      id, component: "pane", title: `Split ${nextPane}`, renderer: "always",
      params: { conversationId: newConversationId(), ...initialConfig },
      minimumWidth: 260, minimumHeight: 190,
      position: reference ? { referencePanel: reference, direction } : undefined,
    });
  }

  function dispose() {
    layoutSubscription?.dispose();
    activeSubscription?.dispose();
    removeSubscription?.dispose();
    api = undefined;
    lastEditorId = undefined;
    lastChatPaneId = undefined;
  }

  function ready(event: DockviewReadyEvent) {
    dispose();
    const view = event.api;
    api = view;
    try {
      const stored = localStorage.getItem(layoutKey);
      if (stored) {
        view.fromJSON(layoutForStorage(JSON.parse(stored) as SerializedDockview));
        for (const panel of view.panels) {
          if (isEditor(panel.id) || panel.id.startsWith("history-")) {
            view.removePanel(panel);
          } else if (isRun(panel.id)) {
            const number = Number(panel.id.slice(4));
            if (Number.isSafeInteger(number) && number < Number.MAX_SAFE_INTEGER) nextPane = Math.max(nextPane, number);
            const config = (panel.params ?? {}) as PaneConfig;
            if (!config.conversationId) panel.api.updateParameters({ ...config, conversationId: newConversationId() });
          }
        }
      }
    } catch {
      view.clear();
    }
    if (!view.panels.length) {
      const first = addRun(view);
      addRun(view, first.id);
      first.api.setActive();
    }
    layoutSubscription = view.onDidLayoutChange(() => {
      sync();
      save();
    });
    activeSubscription = view.onDidActivePanelChange((panel) => {
      if (panel && isEditor(panel.id)) lastEditorId = panel.id;
      if (panel && isRun(panel.id)) lastChatPaneId = panel.id;
      sync();
    });
    removeSubscription = view.onDidRemovePanel((panel) => {
      if (lastEditorId === panel.id) lastEditorId = undefined;
      if (lastChatPaneId === panel.id) lastChatPaneId = undefined;
      sync();
    });
    pendingTool?.();
    pendingTool = undefined;
    sync();
    save();
  }

  function openFile(path: string, revealLine?: number) {
    const state = store.getState();
    if (!api || !state.workspace || state.choosingProject) return;
    const id = `editor:${path}`;
    const existing = api.getPanel(id);
    const revealNonce = revealLine ? ++nextReveal : undefined;
    if (existing) {
      if (revealLine) existing.api.updateParameters({ ...existing.params, revealLine, revealNonce });
      existing.api.setActive();
    } else {
      const previous = lastEditorId ? api.getPanel(lastEditorId) : undefined;
      const reference = previous ?? api.activePanel ?? api.panels[0];
      api.addPanel({
        id, title: workspaceLabel(path), component: "pane",
        params: { tool: "editor", filePath: path, revealLine, revealNonce, workspacePath: state.workspace.path },
        renderer: "always", minimumWidth: 210,
        position: reference ? { referencePanel: reference.id, direction: "within" } : undefined,
      });
    }
    lastEditorId = id;
    sync();
  }

  function openDiff(target: DiffTarget) {
    const state = store.getState();
    if (!api || !state.workspace || state.choosingProject) return;
    if (target.mode === "apply") {
      const tab = api.panels.find((panel) => {
        const params = panel.params as PaneParams | undefined;
        const other = params?.diffTarget;
        return params?.workspacePath === state.workspace?.path && other?.mode === "apply"
          && other.path === target.path && other.proposedCode === target.proposedCode;
      });
      if (tab) {
        tab.api.setActive();
        return;
      }
    }
    const id = target.mode === "git"
      ? `diff:git:${target.staged ? "staged" : "work"}:${target.path}`
      : target.mode === "arena"
        ? `diff:arena:${target.arenaId ?? ""}:${target.arenaSlotId ?? ""}:${target.path}`
        : `diff:apply:${++nextDiff}:${target.path}`;
    const existing = api.getPanel(id);
    const suffix = target.mode === "apply"
      ? (target.multiFiles && target.multiFiles.length > 1 ? `Apply ${target.multiFiles.length}` : "Apply")
      : target.mode === "arena"
        ? (target.arenaLabel ?? "Arena")
        : target.staged ? "Staged" : "Diff";
    const label = `${workspaceLabel(target.path)} (${suffix})`;
    if (existing) {
      existing.api.updateParameters({ ...existing.params, diffTarget: target });
      existing.api.setActive();
      return;
    }
    const previous = lastEditorId ? api.getPanel(lastEditorId) : undefined;
    const reference = previous ?? api.activePanel ?? api.panels[0];
    api.addPanel({
      id,
      title: label,
      component: "pane",
      params: { tool: "diff", filePath: target.path, workspacePath: state.workspace.path, diffTarget: target },
      renderer: "always",
      minimumWidth: 260,
      position: reference ? { referencePanel: reference.id, direction: "within" } : undefined,
    });
    lastEditorId = id;
    sync();
  }

  function openTool(tool: "prompts" | "history", title: string, runId?: string) {
    if (!api) {
      if (store.getState().uiMode === "classic") pendingTool = () => openTool(tool, title, runId);
      return;
    }
    const id = tool === "history" ? `history-${runId}` : tool;
    const existing = api.getPanel(id);
    if (existing) {
      existing.api.setTitle(title);
      existing.api.setActive();
      return;
    }
    const reference = api.activePanel ?? api.panels[0];
    api.addPanel({
      id, title, component: "pane", params: { tool, runId }, minimumWidth: 210, renderer: "always",
      position: reference ? { referencePanel: reference.id, direction: "within" } : undefined,
    });
  }

  function configure(id: string, patch: PaneConfig) {
    const panel = api?.getPanel(id);
    if (!panel) return;
    panel.api.updateParameters({ ...panel.params, ...patch });
    sync();
    save();
  }

  function setTitle(id: string, title: string) {
    const panel = api?.getPanel(id);
    if (!panel || panel.title === title) return;
    panel.api.setTitle(title);
  }

  function newSplit(initialConfig: Partial<PaneConfig> = {}): string | undefined {
    if (!api) return undefined;
    const reference = api.activePanel?.id ?? api.panels[0]?.id;
    const direction = store.getState().dock.chatPanes.length > 1 ? "below" : "right";
    const created = addRun(api, reference, direction, initialConfig);
    created.api.setActive();
    sync();
    save();
    return created.id;
  }

  function openConversationSplit(conversationId: string, config: Partial<PaneConfig> = {}): string | undefined {
    if (!api) return undefined;
    const existing = api.panels.find((panel) => isRun(panel.id) && (panel.params as PaneConfig | undefined)?.conversationId === conversationId);
    if (existing) {
      if (Object.keys(config).length) {
        existing.api.updateParameters({ ...existing.params, ...config });
      }
      existing.api.setActive();
      sync();
      save();
      return existing.id;
    }
    return newSplit({ ...config, conversationId, mode: "structured" });
  }

  return {
    ready,
    dispose,
    openFile,
    openDiff,
    openTool,
    configure,
    setTitle,
    activate: (id: string) => api?.getPanel(id)?.api.setActive(),
    newConversation: (id: string) => configure(id, { conversationId: newConversationId() }),
    newSplit,
    openConversationSplit,
    closeEditors() {
      for (const panel of api?.panels.filter(({ id }) => isEditor(id) || id.startsWith("history-")) ?? []) api?.removePanel(panel);
      lastEditorId = undefined;
      sync();
    },
  };
}
