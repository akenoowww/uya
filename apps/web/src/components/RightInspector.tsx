import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { ActionIcon, Button, Group, Loader, NavLink, ScrollArea, Stack, Text } from "@mantine/core";
import { useClipboard, useMediaQuery } from "@mantine/hooks";
import {
  ArrowsInSimple, ArrowsOutSimple, Check, Copy, FileCode, FilePdf, Files,
  FolderOpen, GitBranch, GitDiff, Image, MagnifyingGlass, PencilSimple, Plus,
  Robot, Scroll, SidebarSimple, Terminal, TerminalWindow, Warning, Wrench, X,
} from "@phosphor-icons/react";
import type { EditorSelection, RunDetail, RunEvent, SynapseCallInfo, ToolMeta } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { DiffEditorPanel } from "../DiffEditorPanel";
import { EditorPanel } from "../EditorPanel";
import { documentLabel, editorTabId } from "../editorTabs";
import { GitPanel } from "../GitPanel";
import { ProjectExplorer } from "../ProjectExplorer";
import { SearchPanel } from "../SearchPanel";
import { TerminalPanel } from "../LazyTerminalPanel";
import { EFFORT_META } from "./EffortPicker";
import { MarkdownView } from "./MarkdownView";
import { ProviderIcon } from "./ProviderIcon";
import { HintTooltip } from "./Tooltip";
import { formatDurationCompact, formatRelativeAge } from "../formatters";
import { ReviewNavigation } from "./ReviewNavigation";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, isImeComposing, isSubagentRunForConversation,
  NARROW_WINDOW, shortModelName, unavailable, workspaceLabel,
} from "../workbenchStore";
import type { RightPanelView, WorkspaceTerminalSession } from "../workbenchStore";

const PANEL_WIDTH_KEY = "uya:right-panel-width:v2";
const LEGACY_EXPANDED_WIDTH_KEY = "uya:right-panel-expanded-width:v1";

function loadPanelWidth(): number {
  try {
    const raw = Number(localStorage.getItem(PANEL_WIDTH_KEY) ?? localStorage.getItem(LEGACY_EXPANDED_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 320 && raw <= 1040) return raw;
  } catch {
    // Ignore storage failures.
  }
  return 460;
}

interface SubagentGroup {
  id: string;
  title: string;
  providerId?: string;
  providerName: string;
  model?: string;
  effort?: SynapseCallInfo["effort"];
  accessMode?: SynapseCallInfo["accessMode"];
  status: "running" | "done" | "error";
  lastAt: number;
  calls: Array<{ call: SynapseCallInfo; callerName: string }>;
  callIds: string[];
  childRunIds: string[];
}

interface SidePaneTabItem {
  key: string;
  label: string;
  title: string;
  icon: ReactNode;
  active: boolean;
  dirty?: boolean;
  document?: boolean;
  file?: boolean;
  onSelect: () => void;
  onClose: () => void;
}

function findSubagentGroup(groups: readonly SubagentGroup[], tabId: string | null): SubagentGroup | undefined {
  if (!tabId) return undefined;
  return groups.find((group) =>
    group.id === tabId
    || group.callIds.includes(tabId)
    || group.childRunIds.includes(tabId),
  );
}

function terminalTabLabel(session: WorkspaceTerminalSession): string {
  if (!session.program && session.title === "Оболочка" && session.cwd) {
    return workspaceLabel(session.cwd);
  }
  return session.title;
}

function extractHumanTask(raw: string | undefined): string {
  if (!raw) return "";
  const paragraphs = raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const filtered = paragraphs.filter((p) => (
    !/^Specialist consultation requested by /i.test(p)
    && !/^Subagent task "/i.test(p)
    && !/^Focus strictly on (?:the requested|your assigned) /i.test(p)
    && !/^Recent team room activity /i.test(p)
    && !/^Adversarial Red Team Review/i.test(p)
    && !/^Identify concrete bugs,/i.test(p)
  ));
  return (filtered.length ? filtered.join("\n\n") : raw).trim();
}

function cleanSubagentTitle(rawTitle: string | undefined, task: string, fallback: string, callerProviderId?: string): string {
  const trimmed = rawTitle?.trim();
  const isJustCallerId = Boolean(
    trimmed && callerProviderId && trimmed.toLowerCase() === callerProviderId.toLowerCase(),
  );
  if (trimmed && !isJustCallerId && !/^(antigravity|codex|claude|gemini|opencode)(-\d+)?$/i.test(trimmed)) {
    return trimmed;
  }
  const cleanTask = extractHumanTask(task).replace(/\s+/g, " ").trim();
  if (cleanTask) {
    return cleanTask.length > 42 ? `${cleanTask.slice(0, 41)}…` : cleanTask;
  }
  return fallback;
}

function summarizeToolsRu(tools: ToolMeta[]): string {
  const reads = tools.filter((t) => t.kind === "read" || t.kind === "search").length;
  const edits = tools.filter((t) => t.kind === "edit" || t.kind === "write").length;
  const shells = tools.filter((t) => t.kind === "shell").length;
  const other = tools.length - reads - edits - shells;
  const parts: string[] = [];
  if (edits > 0) parts.push(`отредактировал файлы (${edits})`);
  if (reads > 0) parts.push(`прочитал файлы (${reads})`);
  if (shells > 0) parts.push(`выполнил команды (${shells})`);
  if (other > 0) parts.push(`инструменты (${other})`);
  if (!parts.length) return `Выполнил действия (${tools.length})`;
  const joined = parts.join(", ");
  return joined[0].toUpperCase() + joined.slice(1);
}

function SubagentToolsDisclosure({
  events,
  onOpenFile,
}: {
  events: readonly RunEvent[];
  onOpenFile: (path: string, line?: number) => void;
}) {
  const tools = useMemo(() => {
    const byId = new Map<string, ToolMeta>();
    const list: ToolMeta[] = [];
    for (const ev of events) {
      if (ev.type !== "tool" || !ev.meta) continue;
      if (ev.meta.id && byId.has(ev.meta.id)) {
        Object.assign(byId.get(ev.meta.id)!, ev.meta);
      } else {
        const copy = { ...ev.meta };
        if (copy.id) byId.set(copy.id, copy);
        list.push(copy);
      }
    }
    return list;
  }, [events]);

  if (!tools.length) return null;
  const hasEdits = tools.some((t) => t.kind === "edit" || t.kind === "write");
  const hasShell = tools.some((t) => t.kind === "shell");

  return (
    <div className="subagent-activity-block">
      <NavLink
        component="button"
        type="button"
        label={summarizeToolsRu(tools)}
        leftSection={hasEdits ? <PencilSimple size={14} /> : hasShell ? <Terminal size={14} /> : <Wrench size={14} />}
        childrenOffset="sm"
      >
        <Stack gap={4} mt={6} pl={22}>
          {tools.map((tool, i) => (
            <Group key={tool.id ?? i} gap={8} wrap="nowrap" justify="space-between" className="subagent-tool-line">
              <Text size="xs" ff="monospace" c="dimmed" truncate="end" style={{ flex: 1 }}>
                {tool.summary || tool.command || tool.name}
              </Text>
              <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                {tool.path && (
                  <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onOpenFile(tool.path!)}>
                    {workspaceLabel(tool.path)}
                  </Button>
                )}
                {tool.status === "done" && <Check size={11} color="var(--uya-positive)" />}
                {tool.status === "running" && <Loader size={10} />}
                {tool.status === "error" && <Warning size={11} color="var(--uya-danger)" />}
              </Group>
            </Group>
          ))}
        </Stack>
      </NavLink>
    </div>
  );
}

function SubagentTaskDisclosure({ task, callerName, roundLabel }: { task: string; callerName: string; roundLabel?: string }) {
  const [open, setOpen] = useState(false);
  const singleLine = task.replace(/\s+/g, " ").trim();
  return (
    <div className="subagent-task-disclosure">
      <NavLink
        component="button"
        type="button"
        label={roundLabel ? `${roundLabel} · от ${callerName}` : `Задание от ${callerName}`}
        description={!open ? singleLine : undefined}
        opened={open}
        onChange={setOpen}
        noWrap
        childrenOffset="sm"
      >
        <div className="subagent-task-expanded">
          <Text size="sm" c="var(--uya-text-secondary)" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.55 }}>
            {task}
          </Text>
        </div>
      </NavLink>
    </div>
  );
}

function SubagentTranscriptView({
  group,
  details,
  onOpenAllSubagents,
  onOpenFile,
  onOpenUrl,
  onPreviewDiff,
  onRunCommand,
  onJumpToCall,
}: {
  group: SubagentGroup | undefined;
  details: Record<string, RunDetail>;
  onOpenAllSubagents: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  onPreviewDiff: (req: Parameters<NonNullable<Parameters<typeof MarkdownView>[0]["onPreviewDiff"]>>[0]) => void;
  onRunCommand: (cmd: string) => void;
  onJumpToCall: (callId: string) => void;
}) {
  const clipboard = useClipboard({ timeout: 1500 });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  function copyRound(callId: string, text: string) {
    clipboard.copy(text);
    setCopiedId(callId);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId(null);
      copyTimerRef.current = null;
    }, 1500);
  }

  if (!group) {
    return (
      <Stack align="center" justify="center" flex={1} p="xl" ta="center" gap={8}>
        <Text size="13px" c="dimmed">Переписка субагента недоступна.</Text>
        <Button size="compact-xs" variant="subtle" color="gray" onClick={onOpenAllSubagents}>
          Все субагенты
        </Button>
      </Stack>
    );
  }

  const totalDurationMs = group.calls.reduce((sum, item) => sum + (item.call.durationMs ?? 0), 0);
  const specItems = [
    group.model ? shortModelName(group.model) : group.providerName,
    group.effort ? EFFORT_META[group.effort].label : undefined,
    totalDurationMs > 0 ? formatDurationCompact(totalDurationMs) : undefined,
    group.calls.length > 1 ? `Раундов: ${group.calls.length}` : undefined,
  ].filter(Boolean);

  return (
    <div className="subagent-detail-root">
      <ScrollArea className="right-overview-scroll" type="auto">
        <div className="subagent-reading-column">
          <div className="subagent-meta-strip">
            <Group gap={8} wrap="nowrap" miw={0}>
              <ProviderIcon providerId={group.providerId} size={16} framed={false} />
              <Text size="sm" fw={600} c="var(--uya-text-primary)" truncate="end">
                {group.title}
              </Text>
              {group.status === "running" && <Loader size={11} />}
            </Group>
            <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
              {specItems.length > 0 && (
                <Text size="xs" c="dimmed">{specItems.join(" · ")}</Text>
              )}
              {group.accessMode === "agent" && (
                <Text size="xs" c="var(--uya-positive)">Правки</Text>
              )}
            </Group>
          </div>

          <Stack gap={24}>
            {group.calls.map(({ call, callerName }, idx) => {
              const childDetail = call.childRunId ? details[call.childRunId] : undefined;
              const childEvents = childDetail?.events ?? [];
              const childReply = call.reply
                ?? childEvents.flatMap((e) => e.type === "text" ? [e.text] : []).join("").trim();
              const humanTask = extractHumanTask(call.task);

              return (
                <section key={call.id} className="subagent-round-prose">
                  {humanTask && (
                    <SubagentTaskDisclosure
                      task={humanTask}
                      callerName={callerName}
                      roundLabel={group.calls.length > 1 ? `Раунд ${idx + 1}` : undefined}
                    />
                  )}

                  {childEvents.length > 0 && (
                    <SubagentToolsDisclosure events={childEvents} onOpenFile={onOpenFile} />
                  )}

                  {call.status === "running" && !childReply && (
                    <Group gap={8} py={10}>
                      <Loader size={12} type="dots" />
                      <Text size="sm" c="dimmed">
                        {group.providerName} работает над задачей…
                      </Text>
                    </Group>
                  )}

                  {childReply && (
                    <div className="subagent-prose-body">
                      <MarkdownView
                        text={childReply}
                        onOpenFile={onOpenFile}
                        onOpenUrl={onOpenUrl}
                        onPreviewDiff={onPreviewDiff}
                        onRunCommand={onRunCommand}
                      />
                    </div>
                  )}

                  {call.critiques && call.critiques.length > 0 && (
                    <Stack gap={16} mt={10}>
                      {call.critiques.map((c, ci) => (
                        <div key={`${c.reviewer}-${ci}`} className="redteam-lens-block">
                          <Text size="13px" fw={600} c="var(--uya-text-secondary)" mb={6}>{c.reviewer} · {c.lens}</Text>
                          <div className="subagent-prose-body">
                            <MarkdownView
                              text={c.findings}
                              onOpenFile={onOpenFile}
                              onOpenUrl={onOpenUrl}
                              onPreviewDiff={onPreviewDiff}
                              onRunCommand={onRunCommand}
                            />
                          </div>
                        </div>
                      ))}
                    </Stack>
                  )}

                  {call.status !== "running" && (
                    <Group gap={10} mt={10} className="subagent-round-foot">
                      {childReply && (
                        <Button
                          size="compact-xs" variant="subtle" color="gray"
                          leftSection={copiedId === call.id ? <Check size={13} /> : <Copy size={13} />}
                          onClick={() => copyRound(call.id, childReply)}
                        >
                          {copiedId === call.id ? "Скопировано" : "Копировать"}
                        </Button>
                      )}
                      <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onJumpToCall(call.id)}>
                        Показать в главном чате
                      </Button>
                    </Group>
                  )}
                </section>
              );
            })}
          </Stack>
        </div>
      </ScrollArea>
    </div>
  );
}

export function RightInspector() {
  const {
    store, core, pickProject, attachFile, attachGitDiff, toggleContext, generateCommitMessage,
    openFileInApp, openDiffInApp, openSearch, openTeamModal, setRightPanelView, closeEditorTab,
    closeRightSidePane, toggleRightPanelWide, focusDialogueCall, selectCode,
    openSubagentTab, closeSubagentTab, openExternalUrl, previewDiffFromCode,
    runInTerminal, openWorkspaceTerminal, addWorkspaceTerminalSession, closeTerminalSession,
  } = useWorkbench();

  const [showAllCompleted, setShowAllCompleted] = useState(false);
  const [panelWidth, setPanelWidth] = useState(loadPanelWidth);
  const [launcherQuery, setLauncherQuery] = useState("");
  const [matchedFiles, setMatchedFiles] = useState<string[]>([]);
  const widthRef = useRef(panelWidth);
  const dragging = useRef(false);
  const wasPaneVisibleRef = useRef(false);
  const launcherSearchRef = useRef<HTMLInputElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const panelIdBase = useId();
  const isOverlayDrawer = Boolean(useMediaQuery(NARROW_WINDOW, undefined, { getInitialValueInEffect: false }));
  const [draftVersion, notifyDraftChange] = useReducer((revision: number) => revision + 1, 0);

  const {
    workspace, bridge, rpc, gitChanges, projectRules, contextPaths, attachments,
    mediaAttachments, fileAttachments, providers, activeConversationId,
    paneRuns, details, history, rightPanelOpen, rightPanelView, rightPanelWide,
    inspectorFilePath, inspectorFileLine, inspectorFileNonce, inspectorDiffTarget, editorTabs,
    editorDrafts, choosingProject, refreshKey, searchQuerySeed,
    openSubagentTabs, activeSubagentTabId,
    terminalOpen, terminalSessions, activeTerminalSessionId, pendingTerminalCommand,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    bridge: state.bridge,
    rpc: state.bridge?.rpc ?? unavailable,
    gitChanges: state.gitChanges,
    projectRules: state.projectRules,
    contextPaths: state.contextPaths,
    attachments: state.attachments,
    mediaAttachments: state.mediaAttachments,
    fileAttachments: state.fileAttachments,
    providers: state.providers,
    activeConversationId: state.activeConversationId,
    paneRuns: state.paneRuns,
    details: state.details,
    history: state.history,
    rightPanelOpen: state.rightPanelOpen,
    rightPanelView: state.rightPanelView,
    rightPanelWide: state.rightPanelWide,
    inspectorFilePath: state.inspectorFilePath,
    editorTabs: state.editorTabs,
    inspectorFileLine: state.inspectorFileLine,
    inspectorFileNonce: state.inspectorFileNonce,
    inspectorDiffTarget: state.inspectorDiffTarget,
    editorDrafts: state.editorDrafts,
    choosingProject: state.choosingProject,
    refreshKey: state.refreshKey,
    searchQuerySeed: state.searchQuerySeed,
    openSubagentTabs: state.openSubagentTabs,
    activeSubagentTabId: state.activeSubagentTabId,
    terminalOpen: state.terminalOpen,
    terminalSessions: state.terminalSessions,
    activeTerminalSessionId: state.activeTerminalSessionId,
    pendingTerminalCommand: state.pendingTerminalCommand,
  })));

  const paneVisible = rightPanelOpen || terminalOpen;
  const root = workspace?.path ?? null;

  // Auto-collapse left sidebar when opening right inspector on narrow viewports or resizing narrow while open.
  useEffect(() => {
    const justOpened = paneVisible && !wasPaneVisibleRef.current;
    wasPaneVisibleRef.current = paneVisible;
    if (!paneVisible || typeof window === "undefined") return;
    const collapseIfNarrow = () => {
      const isNarrow = typeof window.matchMedia === "function"
        ? window.matchMedia("(max-width: 1120px)").matches
        : window.innerWidth <= 1120;
      if (isNarrow && store.getState().leftSidebarOpen) {
        store.setState({ leftSidebarOpen: false });
      }
    };
    if (justOpened) collapseIfNarrow();
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 1120px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches && store.getState().leftSidebarOpen) {
        store.setState({ leftSidebarOpen: false });
      }
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [paneVisible, store]);

  // Dismiss overlay drawer cleanly with Escape on narrow viewports.
  useEffect(() => {
    if (!isOverlayDrawer || !paneVisible) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (store.getState().topModalCount > 0) return;
      event.preventDefault();
      closeRightSidePane();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOverlayDrawer, paneVisible, store, closeRightSidePane]);

  const onConsumedCommand = useCallback((nonce: number) => {
    if (store.getState().pendingTerminalCommand?.nonce === nonce) {
      store.setState({ pendingTerminalCommand: null });
    }
  }, [store]);

  useEffect(() => {
    function onPointerMove(event: PointerEvent) {
      if (!dragging.current) return;
      const next = Math.max(320, Math.min(window.innerWidth - 340, window.innerWidth - event.clientX));
      widthRef.current = next;
      setPanelWidth(next);
    }
    function onPointerUp() {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.style.cursor = "";
      try {
        localStorage.setItem(PANEL_WIDTH_KEY, String(widthRef.current));
      } catch {
        // Ignore storage errors.
      }
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onPointerUp);
    return () => {
      onPointerUp();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onPointerUp);
    };
  }, []);

  // Live file lookup inside the launcher search bar.
  useEffect(() => {
    const trimmed = launcherQuery.trim();
    if (!trimmed || !root || !bridge || terminalOpen || rightPanelView !== "overview") {
      setMatchedFiles([]);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      void rpc("workspace.files", { query: trimmed, limit: 7, workspacePath: root })
        .then((result) => {
          if (active) setMatchedFiles(result);
        })
        .catch(() => {
          if (active) setMatchedFiles([]);
        });
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [launcherQuery, root, bridge, rpc, terminalOpen, rightPanelView]);

  const subagentGroups = useMemo<SubagentGroup[]>(() => {
    const byGroup = new Map<string, SubagentGroup>();
    const ids = paneRuns[conversationKey(root, activeConversationId)] ?? [];
    for (const runId of ids) {
      const detail = details[runId];
      if (!detail) continue;
      const callerName = detail.run.providerName
        ?? providers.find((p) => p.id === detail.run.providerId)?.name
        ?? detail.run.providerId;
      const seenCallInRun = new Map<string, SynapseCallInfo>();
      for (const event of detail.events) {
        if (event.type === "synapse_call") {
          seenCallInRun.set(event.call.id, event.call);
        }
      }
      for (const call of seenCallInRun.values()) {
        if (call.kind !== "consult" && call.kind !== "red_team") continue;
        const groupId = call.subagentId ?? call.id;
        const existing = byGroup.get(groupId);
        const providerName = call.providerName ?? providers.find((p) => p.id === call.providerId)?.name ?? call.target;
        const cleanTask = extractHumanTask(call.task);
        const title = cleanSubagentTitle(
          call.title,
          cleanTask,
          call.kind === "red_team" ? "Аудит команды" : providerName,
          detail.run.providerId,
        );
        const timestamp = call.startedAt ?? detail.run.startedAt;
        if (existing) {
          existing.calls.push({ call: { ...call, task: cleanTask || call.task }, callerName });
          if (!existing.callIds.includes(call.id)) existing.callIds.push(call.id);
          if (call.childRunId && !existing.childRunIds.includes(call.childRunId)) existing.childRunIds.push(call.childRunId);
          existing.status = call.status === "running"
            ? "running"
            : existing.status === "running" ? "running" : call.status;
          existing.lastAt = Math.max(existing.lastAt, timestamp);
          if (call.model) existing.model = call.model;
          if (call.effort) existing.effort = call.effort;
          if (call.accessMode) existing.accessMode = call.accessMode;
          if (call.title) existing.title = title;
        } else {
          byGroup.set(groupId, {
            id: groupId,
            title,
            providerId: call.providerId,
            providerName,
            model: call.model,
            effort: call.effort,
            accessMode: call.accessMode,
            status: call.status,
            lastAt: timestamp,
            calls: [{ call: { ...call, task: cleanTask || call.task }, callerName }],
            callIds: [call.id],
            childRunIds: call.childRunId ? [call.childRunId] : [],
          });
        }
      }
    }

    const representedRunIds = new Set([...byGroup.values()].flatMap((g) => g.childRunIds));
    for (const run of history) {
      if (!run.originActor || representedRunIds.has(run.id)) continue;
      if (run.originActor.kind !== "consult" && run.originActor.kind !== "red_team" && run.originActor.kind !== "mission") continue;
      if (!isSubagentRunForConversation(run, root, activeConversationId)) continue;
      const status: SubagentGroup["status"] = run.status === "running" ? "running" : run.status === "succeeded" ? "done" : "error";
      const providerName = run.providerName ?? providers.find((p) => p.id === run.providerId)?.name ?? run.providerId;
      const cleanTask = extractHumanTask(run.prompt);
      const title = cleanSubagentTitle(run.originActor.alias, cleanTask, providerName, run.originActor.providerId);
      const callerProvider = providers.find((p) => p.id === run.originActor?.providerId)?.name ?? run.originActor.providerId;
      byGroup.set(run.id, {
        id: run.id,
        title,
        providerId: run.providerId,
        providerName,
        model: run.model,
        effort: run.effort,
        accessMode: run.accessMode,
        status,
        lastAt: run.startedAt,
        calls: [{
          callerName: callerProvider,
          call: {
            id: run.id,
            kind: run.originActor.kind === "red_team" ? "red_team" : "consult",
            target: providerName,
            title,
            providerId: run.providerId,
            providerName,
            model: run.model,
            effort: run.effort,
            accessMode: run.accessMode,
            status,
            task: cleanTask,
            childRunId: run.id,
            startedAt: run.startedAt,
            durationMs: run.finishedAt ? run.finishedAt - run.startedAt : undefined,
          },
        }],
        callIds: [run.id],
        childRunIds: [run.id],
      });
    }

    return [...byGroup.values()].sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (b.status === "running" && a.status !== "running") return 1;
      return b.lastAt - a.lastAt;
    });
  }, [paneRuns, root, activeConversationId, details, providers, history]);

  const activeSubagents = useMemo(
    () => subagentGroups.filter((g) => g.status === "running"),
    [subagentGroups],
  );
  const finishedSubagents = useMemo(
    () => subagentGroups.filter((g) => g.status !== "running"),
    [subagentGroups],
  );
  const activeTabGroup = useMemo(
    () => findSubagentGroup(subagentGroups, activeSubagentTabId),
    [subagentGroups, activeSubagentTabId],
  );

  useEffect(() => {
    if (!openSubagentTabs.length || !subagentGroups.length) return;
    let changed = false;
    const seen = new Set<string>();
    const reconciled = openSubagentTabs.flatMap((tab) => {
      const group = findSubagentGroup(subagentGroups, tab.id);
      const nextId = group?.id ?? tab.id;
      const nextTitle = group?.title ?? tab.title;
      const nextProviderId = group?.providerId ?? tab.providerId;
      if (seen.has(nextId)) {
        changed = true;
        return [];
      }
      seen.add(nextId);
      if (nextId !== tab.id || nextTitle !== tab.title || nextProviderId !== tab.providerId) {
        changed = true;
        return [{ id: nextId, title: nextTitle, providerId: nextProviderId }];
      }
      return [tab];
    });
    const nextActiveId = activeTabGroup?.id ?? activeSubagentTabId;
    if (nextActiveId !== activeSubagentTabId) changed = true;
    if (changed) {
      store.setState({ openSubagentTabs: reconciled, activeSubagentTabId: nextActiveId });
    }
  }, [subagentGroups, openSubagentTabs, activeSubagentTabId, activeTabGroup, store]);

  useEffect(() => {
    if (terminalOpen || rightPanelView !== "subagent" || !activeTabGroup || !bridge) return;
    for (const runId of activeTabGroup.childRunIds) {
      if (!details[runId]) void core.readRun(runId).catch(() => {});
    }
  }, [terminalOpen, rightPanelView, activeTabGroup, bridge, core, details]);

  const onSelection = useCallback((selection: EditorSelection | null) => {
    selectCode("inspector-editor", selection);
  }, [selectCode]);

  const openGroup = useCallback((group: SubagentGroup) => {
    openSubagentTab({
      id: group.id,
      aliasIds: group.callIds,
      title: group.title,
      providerId: group.providerId,
      childRunIds: group.childRunIds,
    });
  }, [openSubagentTab]);

  const focusLauncher = useCallback(() => {
    setRightPanelView("overview");
    requestAnimationFrame(() => launcherSearchRef.current?.focus());
  }, [setRightPanelView]);

  const closeToolTab = useCallback(() => {
    if (terminalOpen) {
      store.setState({ rightPanelView: "overview" });
      return;
    }
    const lastSubagent = openSubagentTabs.at(-1);
    if (lastSubagent) {
      store.setState({ rightPanelView: "subagent", activeSubagentTabId: lastSubagent.id });
      return;
    }
    const fallbackTerminal = terminalSessions.find((s) => s.id === activeTerminalSessionId) ?? terminalSessions.at(-1);
    if (fallbackTerminal) {
      store.setState({ activeTerminalSessionId: fallbackTerminal.id, terminalOpen: true, rightPanelView: "overview" });
      return;
    }
    store.setState({ rightPanelView: "overview" });
  }, [terminalOpen, openSubagentTabs, terminalSessions, activeTerminalSessionId, store]);

  const closeLauncherTab = useCallback(() => {
    const lastSubagent = openSubagentTabs.at(-1);
    if (lastSubagent) {
      store.setState({ terminalOpen: false, rightPanelOpen: true, rightPanelView: "subagent", activeSubagentTabId: lastSubagent.id });
      return;
    }
    const fallbackTerminal = terminalSessions.find((s) => s.id === activeTerminalSessionId) ?? terminalSessions.at(-1);
    if (fallbackTerminal) {
      store.setState({ activeTerminalSessionId: fallbackTerminal.id, terminalOpen: true });
      return;
    }
    closeRightSidePane();
  }, [openSubagentTabs, terminalSessions, activeTerminalSessionId, store, closeRightSidePane]);

  // Build unified single-row tab items (Codex × Antigravity).
  const unifiedTabs = useMemo<SidePaneTabItem[]>(() => {
    const items: SidePaneTabItem[] = [];

    // 1. Terminal sessions
    for (const session of terminalSessions) {
      const label = terminalTabLabel(session);
      items.push({
        key: `term:${session.id}`,
        label,
        title: session.cwd ? `${label} · ${session.cwd}` : label,
        icon: <TerminalWindow size={13} aria-hidden="true" />,
        active: terminalOpen && session.id === activeTerminalSessionId,
        onSelect: () => store.setState({ activeTerminalSessionId: session.id, terminalOpen: true }),
        onClose: () => closeTerminalSession(session.id),
      });
    }

    // Open documents survive switching to the project tree, search, history or terminal.
    for (const tab of editorTabs) {
      const key = editorTabId(tab);
      const label = documentLabel(tab, editorTabs);
      if (tab.kind === "file") {
        const draft = editorDrafts.get(workspace?.path + "\0" + tab.path);
        items.push({
          key, label, document: true, file: true, title: tab.path, icon: <FileCode size={13} aria-hidden="true" />,
          dirty: !!draft && draft.text !== draft.baseline.text,
          active: !terminalOpen && rightPanelView === "file" && inspectorFilePath === tab.path,
          onSelect: () => openFileInApp(tab.path), onClose: () => closeEditorTab(tab),
        });
      } else {
        const prefix = tab.target.mode === "apply" ? "Предпросмотр" : tab.target.mode === "arena"
          ? tab.target.arenaLabel ?? "Сравнение" : tab.target.staged ? "В индексе" : "Изменения";
        items.push({
          key, document: true, label: tab.target.staged ? label + " · индекс" : label,
          title: (tab.target.review ? "Файлы ответа · " : "") + prefix + " · " + tab.target.path,
          icon: <GitDiff size={13} aria-hidden="true" />,
          active: !terminalOpen && rightPanelView === "diff" && !!inspectorDiffTarget
            && editorTabId({ kind: "diff", target: inspectorDiffTarget }) === key,
          onSelect: () => openDiffInApp(tab.target), onClose: () => closeEditorTab(tab),
        });
      }
    }
    if (rightPanelOpen && rightPanelView !== "overview" && rightPanelView !== "subagent"
      && rightPanelView !== "file" && rightPanelView !== "diff") {
      const meta: Record<Exclude<RightPanelView, "overview" | "subagent" | "file" | "diff">, { label: string; title: string; icon: ReactNode }> = {
        files: {
          label: "Файлы",
          title: workspace ? `Файлы · ${workspace.name}` : "Файлы проекта",
          icon: <Files size={13} aria-hidden="true" />,
        },
        git: {
          label: gitChanges.length > 0 ? `Изменения · ${gitChanges.length}` : "Изменения",
          title: "Git и изменения",
          icon: <GitBranch size={13} aria-hidden="true" />,
        },
        search: {
          label: "Поиск",
          title: "Поиск по коду",
          icon: <MagnifyingGlass size={13} aria-hidden="true" />,
        },
        subagents: {
          label: subagentGroups.length > 0 ? `Субагенты · ${subagentGroups.length}` : "Субагенты",
          title: "Субагенты",
          icon: activeSubagents.length > 0 ? <Loader size={11} /> : <Robot size={13} aria-hidden="true" />,
        },
      };
      const entry = meta[rightPanelView];
      items.push({
        key: `view:${rightPanelView}`,
        label: entry.label,
        title: entry.title,
        icon: entry.icon,
        active: !terminalOpen,
        onSelect: () => setRightPanelView(rightPanelView),
        onClose: closeToolTab,
      });
    }

    // 3. Open subagent transcript tabs
    for (const tab of openSubagentTabs) {
      const group = findSubagentGroup(subagentGroups, tab.id);
      items.push({
        key: `sub:${tab.id}`,
        label: tab.title,
        title: tab.title,
        icon: group?.status === "running"
          ? <Loader size={11} />
          : <ProviderIcon providerId={tab.providerId} size={13} framed={false} />,
        active: !terminalOpen && rightPanelView === "subagent" && activeSubagentTabId === tab.id,
        onSelect: () => {
          if (group) openGroup(group);
          else openSubagentTab(tab);
        },
        onClose: () => closeSubagentTab(tab.id),
      });
    }

    // 4. Launcher ("Новая вкладка") pill when viewing overview
    if (!terminalOpen && rightPanelView === "overview") {
      items.push({
        key: "launcher",
        label: "Новая вкладка",
        title: "Новая вкладка",
        icon: <Plus size={12} aria-hidden="true" />,
        active: true,
        onSelect: focusLauncher,
        onClose: closeLauncherTab,
      });
    }

    return items;
  }, [
    terminalSessions, terminalOpen, activeTerminalSessionId, rightPanelOpen, rightPanelView,
    workspace, gitChanges.length, subagentGroups, activeSubagents.length, inspectorFilePath,
    inspectorDiffTarget, openSubagentTabs, activeSubagentTabId, store, closeTerminalSession,
    setRightPanelView, closeToolTab, openGroup, openSubagentTab, closeSubagentTab,
    editorTabs, editorDrafts, openFileInApp, openDiffInApp, closeEditorTab, draftVersion,
    focusLauncher, closeLauncherTab,
  ]);

  const activeTabKey = unifiedTabs.find((t) => t.active)?.key ?? null;
  const tabDomId = useCallback(
    (key: string) => `${panelIdBase}-tab-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
    [panelIdBase],
  );
  const panelDomId = useCallback(
    (key: string) => `${panelIdBase}-panel-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
    [panelIdBase],
  );
  const activeNonTerminalKey = !terminalOpen ? (activeTabKey ?? "launcher") : null;
  const inactiveNonTerminalTabs = useMemo(
    () => unifiedTabs.filter((tab) => !tab.key.startsWith("term:") && tab.key !== activeNonTerminalKey),
    [unifiedTabs, activeNonTerminalKey],
  );

  useEffect(() => {
    if (!activeTabKey || !tabListRef.current) return;
    const list = tabListRef.current;
    const keepVisible = () => list.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.closest(".side-pane-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTabKey]);

  const onTabKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!unifiedTabs.length) return;
    const currentIndex = unifiedTabs.findIndex((item) => item.active);
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % unifiedTabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + unifiedTabs.length) % unifiedTabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = unifiedTabs.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    unifiedTabs[nextIndex].onSelect();
    requestAnimationFrame(() => {
      const buttons = tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIndex]?.focus();
    });
  }, [unifiedTabs]);

  const trimmedQuery = launcherQuery.trim();
  const filteredSubagents = useMemo(() => {
    if (!trimmedQuery) return [];
    const needle = trimmedQuery.toLowerCase();
    return subagentGroups
      .filter((group) =>
        group.title.toLowerCase().includes(needle)
        || group.providerName.toLowerCase().includes(needle)
        || (group.model?.toLowerCase().includes(needle) ?? false))
      .slice(0, 5);
  }, [trimmedQuery, subagentGroups]);

  const hasWorkspaceTerminal = useMemo(
    () => terminalSessions.some((session) => session.cwd === root && !session.program),
    [terminalSessions, root],
  );

  if (!paneVisible && terminalSessions.length === 0) return null;

  const computedBasis = rightPanelWide
    ? "min(66vw, 920px, calc(100vw - 360px))"
    : `min(48vw, ${panelWidth}px, calc(100vw - 360px))`;

  const visibleFinished = showAllCompleted ? finishedSubagents : finishedSubagents.slice(0, 10);
  const hiddenFinishedCount = Math.max(0, finishedSubagents.length - visibleFinished.length);
  const hasSources = projectRules.length + contextPaths.length + mediaAttachments.length + fileAttachments.length + attachments.length > 0;

  function handleLauncherSearchSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!trimmedQuery) {
      if (workspace) setRightPanelView("search");
      return;
    }
    if (matchedFiles.length > 0) {
      openFileInApp(matchedFiles[0]);
      setLauncherQuery("");
      return;
    }
    openSearch(trimmedQuery);
    setLauncherQuery("");
  }

  return (
      <aside
        className={`right-panel-slot${rightPanelWide ? " wide" : ""}`}
        style={{ "--right-panel-width": computedBasis } as CSSProperties}
        data-overlay={isOverlayDrawer || undefined}
        hidden={!paneVisible}
        aria-label="Инспектор проекта"
      >
      <div
        className="right-panel-resizer"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Изменить ширину панели"
        onPointerDown={(event) => {
          event.preventDefault();
          dragging.current = true;
          document.body.style.cursor = "col-resize";
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const delta = event.key === "ArrowLeft" ? 28 : -28;
          // The inspector can be narrower than the saved preference when both sidebars are open.
          const renderedWidth = event.currentTarget.parentElement?.offsetWidth ?? widthRef.current;
          const next = Math.max(320, Math.min(window.innerWidth - 360, renderedWidth + delta));
          widthRef.current = next;
          setPanelWidth(next);
          try { localStorage.setItem(PANEL_WIDTH_KEY, String(next)); } catch { /* ignore */ }
        }}
      />

      <div className="inspector-surface">
        <header className="right-tabs-bar" data-tauri-drag-region="deep">
          <div
            ref={tabListRef}
            className="side-pane-tablist"
            role="tablist"
            aria-label="Вкладки инспектора"
            onKeyDown={onTabKeyDown}
            onWheel={(event) => {
              const list = event.currentTarget;
              if (!event.deltaX && !event.shiftKey && list.scrollWidth > list.clientWidth) list.scrollLeft += event.deltaY;
            }}
          >
            {unifiedTabs.map((tab) => (
              <div
                key={tab.key}
                className="side-pane-tab"
                data-active={tab.active || undefined}
                data-file={tab.file || undefined}
              >
                <button
                  type="button"
                  id={tabDomId(tab.key)}
                  role="tab"
                  className="side-pane-tab-btn"
                  aria-selected={tab.active}
                  aria-controls={panelDomId(tab.key)}
                  tabIndex={tab.active ? 0 : -1}
                  title={tab.title}
                  onClick={tab.onSelect}
                  onAuxClick={(event) => { if (tab.document && event.button === 1) { event.preventDefault(); tab.onClose(); } }}
                  onKeyDown={(event) => { if (tab.document && event.key === "Delete") { event.preventDefault(); tab.onClose(); } }}
                >
                  <span className="side-pane-tab-icon">{tab.icon}</span>
                  <span className="side-pane-tab-label">{tab.label}</span>
                  {tab.dirty && <span className="editor-dirty" role="img" aria-label="Есть несохранённые изменения" />}
                </button>
                <button
                  type="button"
                  className="side-pane-tab-close"
                  aria-label={`Закрыть вкладку ${tab.label}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    tab.onClose();
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>

          <HintTooltip label="Новая вкладка">
            <ActionIcon
              size={28}
              variant="subtle"
              color="gray"
              className="quiet-icon-btn side-pane-add-btn"
              aria-label="Новая вкладка"
              onClick={focusLauncher}
            >
              <Plus size={14} aria-hidden="true" />
            </ActionIcon>
          </HintTooltip>

          <div className="right-tabs-spacer" data-tauri-drag-region="deep" />

          <Group gap={2} wrap="nowrap" className="right-tabs-controls">
            <HintTooltip label={rightPanelWide ? "Обычная ширина" : "Развернуть шире"}>
              <ActionIcon
                size={28}
                variant="subtle"
                color="gray"
                className="quiet-icon-btn right-panel-width-toggle"
                aria-pressed={rightPanelWide}
                aria-label={rightPanelWide ? "Обычная ширина" : "Развернуть шире"}
                onClick={toggleRightPanelWide}
              >
                {rightPanelWide ? <ArrowsInSimple size={14} aria-hidden="true" /> : <ArrowsOutSimple size={14} aria-hidden="true" />}
              </ActionIcon>
            </HintTooltip>
            <HintTooltip label="Скрыть инспектор проекта">
              <ActionIcon
                size={28}
                variant="subtle"
                color="gray"
                className="quiet-icon-btn"
                aria-label="Скрыть инспектор проекта"
                onClick={closeRightSidePane}
              >
                <SidebarSimple size={15} style={{ transform: "scaleX(-1)" }} aria-hidden="true" />
              </ActionIcon>
            </HintTooltip>
          </Group>
        </header>

        <div className="right-pane-body">
          {terminalSessions.map((session) => {
            const isActiveTerminal = terminalOpen && session.id === activeTerminalSessionId;
            const termKey = `term:${session.id}`;
            return (
              <div
                id={panelDomId(termKey)}
                role="tabpanel"
                aria-labelledby={tabDomId(termKey)}
                className="agent-terminal-body"
                hidden={!isActiveTerminal}
                key={session.id}
              >
                <TerminalPanel
                  bridge={bridge}
                  cwd={session.cwd}
                  title={session.title}
                  program={session.program}
                  args={session.args}
                  embedded
                  visible={paneVisible && isActiveTerminal}
                  canRestart={session.cwd === root}
                  pendingCommand={isActiveTerminal && session.cwd === root && !session.program ? pendingTerminalCommand : null}
                  onConsumedCommand={onConsumedCommand}
                />
              </div>
            );
          })}

          {inactiveNonTerminalTabs.map((tab) => (
            <div
              key={`panel:${tab.key}`}
              id={panelDomId(tab.key)}
              role="tabpanel"
              aria-labelledby={tabDomId(tab.key)}
              hidden
            />
          ))}

          {!terminalOpen && activeNonTerminalKey && (
            <div
              id={panelDomId(activeNonTerminalKey)}
              role="tabpanel"
              aria-labelledby={tabDomId(activeNonTerminalKey)}
              className="right-tabpanel-host"
            >
            {rightPanelView === "subagents" ? (
              <ScrollArea className="right-overview-scroll" type="auto">
                <div className="subagents-list-canvas">
                  {subagentGroups.length === 0 && (
                    <Stack gap={6} align="flex-start">
                      <Text size="sm" c="dimmed">В этом чате пока нет субагентов.</Text>
                      <Button size="compact-xs" variant="subtle" color="gray" onClick={openTeamModal}>Настроить команду</Button>
                    </Stack>
                  )}
                  {[
                    { title: "Активные", groups: activeSubagents },
                    { title: "Завершённые", groups: visibleFinished },
                  ].filter(({ groups }) => groups.length > 0).map(({ title, groups }) => (
                    <section key={title} className="subagents-section">
                      <h3 className="right-section-heading">{title}</h3>
                      <ul className="subagents-ul">
                        {groups.map((group) => (
                          <li key={group.id}>
                            <NavLink
                              component="button" type="button" noWrap
                              label={group.title} title={group.title}
                              leftSection={<ProviderIcon providerId={group.providerId} size={16} framed={false} />}
                              description={[group.model ? shortModelName(group.model) : group.providerName, group.effort && EFFORT_META[group.effort].short].filter(Boolean).join(" · ")}
                              rightSection={group.status === "running" ? <Loader size={12} aria-label="В работе" />
                                : group.status === "error" ? <Warning size={13} color="var(--uya-danger)" aria-label="Ошибка" />
                                : <Text size="xs" c="dimmed">{formatRelativeAge(group.lastAt)}</Text>}
                              onClick={() => openGroup(group)}
                            />
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                  {hiddenFinishedCount > 0 && (
                    <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setShowAllCompleted(true)}>
                      Показать ещё {hiddenFinishedCount}
                    </Button>
                  )}
                </div>
              </ScrollArea>
            ) : rightPanelView === "subagent" ? (
              <SubagentTranscriptView
                group={activeTabGroup}
                details={details}
                onOpenAllSubagents={() => setRightPanelView("subagents")}
                onOpenFile={(path, line) => openFileInApp(path, line)}
                onOpenUrl={(url) => void openExternalUrl(url)}
                onPreviewDiff={previewDiffFromCode}
                onRunCommand={runInTerminal}
                onJumpToCall={focusDialogueCall}
              />
            ) : rightPanelView === "files" ? (
              <div className="right-subview-body">
                <ProjectExplorer
                  root={root}
                  api={rpc}
                  onOpen={(path) => openFileInApp(path)}
                  activePath={inspectorFilePath}
                  selectedContext={contextPaths}
                  onToggleContext={toggleContext}
                  onChooseProject={() => void pickProject()}
                  refreshKey={refreshKey}
                />
              </div>
            ) : rightPanelView === "diff" && inspectorDiffTarget ? (
              <div className="right-subview-body">
                {inspectorDiffTarget.review && <ReviewNavigation target={inspectorDiffTarget} />}
                <DiffEditorPanel
                  root={root}
                  api={rpc}
                  target={inspectorDiffTarget}
                  drafts={editorDrafts}
                  refreshKey={refreshKey}
                  onApplied={() => {
                    store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
                    void core.refreshWorkspaceMetadata(root);
                  }}
                />
              </div>
            ) : rightPanelView === "file" ? (
              <div className="right-subview-body">
                <EditorPanel
                  root={root}
                  path={inspectorFilePath}
                  api={rpc}
                  drafts={editorDrafts}
                  onDraftChange={notifyDraftChange}
                  active
                  readOnly={choosingProject}
                  refreshKey={refreshKey}
                  revealLine={inspectorFileLine}
                  revealNonce={inspectorFileNonce}
                  onSelectionChange={onSelection}
                />
              </div>
            ) : rightPanelView === "git" ? (
              <div className="right-subview-body">
                <GitPanel
                  root={root}
                  api={rpc}
                  refreshKey={refreshKey}
                  onOpenDiff={(path, staged) => openDiffInApp({ mode: "git", path, staged })}
                  onAttachDiff={(staged) => void attachGitDiff(staged)}
                  onChooseProject={() => void pickProject()}
                  onGenerateCommitMessage={generateCommitMessage}
                  onGitChanged={() => {
                    store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
                    void core.refreshWorkspaceMetadata(root);
                  }}
                />
              </div>
            ) : rightPanelView === "search" ? (
              <div className="right-subview-body">
                <SearchPanel
                  root={root}
                  api={rpc}
                  seedQuery={searchQuerySeed}
                  onOpenMatch={(path, line) => openFileInApp(path, line)}
                  onAttachFiles={(paths) => {
                    for (const path of paths) attachFile(path);
                  }}
                  onChooseProject={() => void pickProject()}
                />
              </div>
            ) : (
              <ScrollArea className="right-overview-scroll" type="auto">
                <div className="side-launcher">
                  <form className="side-launcher-search" onSubmit={handleLauncherSearchSubmit} role="search">
                    <MagnifyingGlass size={15} className="side-launcher-search-icon" aria-hidden="true" />
                    <input
                      ref={launcherSearchRef}
                      type="search"
                      className="side-launcher-search-input"
                      value={launcherQuery}
                      onChange={(event) => setLauncherQuery(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && isImeComposing(event)) event.preventDefault();
                      }}
                      placeholder={workspace ? "Поиск файлов или по коду…" : "Откройте папку проекта для поиска…"}
                      aria-label="Поиск файлов или по коду"
                      spellCheck={false}
                    />
                    {launcherQuery && (
                      <button
                        type="button"
                        className="side-launcher-search-clear"
                        aria-label="Очистить поиск"
                        onClick={() => setLauncherQuery("")}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </form>

                  {trimmedQuery ? (
                    <section className="side-launcher-section" aria-label="Результаты поиска">
                      <ul className="side-launcher-list">
                        {workspace && (
                          <li>
                            <button
                              type="button"
                              className="side-launcher-row"
                              onClick={() => {
                                openSearch(trimmedQuery);
                                setLauncherQuery("");
                              }}
                            >
                              <MagnifyingGlass size={14} className="side-launcher-row-icon" aria-hidden="true" />
                              <span className="side-launcher-row-label">Найти «{trimmedQuery}» по коду</span>
                            </button>
                          </li>
                        )}
                        {matchedFiles.map((path) => (
                          <li key={path}>
                            <button
                              type="button"
                              className="side-launcher-row"
                              title={path}
                              onClick={() => {
                                openFileInApp(path);
                                setLauncherQuery("");
                              }}
                            >
                              <FileCode size={14} className="side-launcher-row-icon" aria-hidden="true" />
                              <span className="side-launcher-row-label mono">{path}</span>
                            </button>
                          </li>
                        ))}
                        {filteredSubagents.map((group) => (
                          <li key={group.id}>
                            <button
                              type="button"
                              className="side-launcher-row"
                              onClick={() => {
                                openGroup(group);
                                setLauncherQuery("");
                              }}
                            >
                              <span className="side-launcher-row-icon">
                                <ProviderIcon providerId={group.providerId} size={14} framed={false} />
                              </span>
                              <span className="side-launcher-row-label">{group.title}</span>
                              <span className="side-launcher-row-meta">{group.providerName}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : (
                    <>
                      <section className="side-launcher-section" aria-labelledby="side-launcher-open-heading">
                        <div className="side-launcher-section-head">
                          <h3 id="side-launcher-open-heading" className="side-launcher-heading">Открыть</h3>
                        </div>
                        <div className="side-launcher-grid">
                          <button
                            type="button"
                            className="side-launcher-card"
                            disabled={!bridge || choosingProject}
                            onClick={() => {
                              if (hasWorkspaceTerminal) addWorkspaceTerminalSession();
                              else openWorkspaceTerminal();
                            }}
                          >
                            <div className="side-launcher-card-top">
                              <TerminalWindow size={16} aria-hidden="true" />
                              {hasWorkspaceTerminal && <Plus size={12} className="side-launcher-card-meta" aria-hidden="true" />}
                            </div>
                            <span className="side-launcher-card-label">Терминал</span>
                          </button>

                          <button
                            type="button"
                            className="side-launcher-card"
                            disabled={!bridge || choosingProject}
                            onClick={() => {
                              if (workspace) setRightPanelView("files");
                              else void pickProject();
                            }}
                          >
                            <div className="side-launcher-card-top">
                              {workspace ? <Files size={16} aria-hidden="true" /> : <FolderOpen size={16} aria-hidden="true" />}
                            </div>
                            <span className="side-launcher-card-label">{workspace ? "Файлы" : "Папка"}</span>
                          </button>

                          <button
                            type="button"
                            className="side-launcher-card"
                            onClick={() => setRightPanelView("git")}
                          >
                            <div className="side-launcher-card-top">
                              <GitBranch size={16} aria-hidden="true" />
                              {gitChanges.length > 0 && (
                                <span className="side-launcher-card-meta">{gitChanges.length}</span>
                              )}
                            </div>
                            <span className="side-launcher-card-label">Изменения</span>
                          </button>

                          <button
                            type="button"
                            className="side-launcher-card"
                            onClick={() => setRightPanelView("subagents")}
                          >
                            <div className="side-launcher-card-top">
                              <Robot size={16} aria-hidden="true" />
                              {activeSubagents.length > 0 ? (
                                <Loader size={11} aria-label="В работе" />
                              ) : subagentGroups.length > 0 ? (
                                <span className="side-launcher-card-meta">{subagentGroups.length}</span>
                              ) : null}
                            </div>
                            <span className="side-launcher-card-label">Субагенты</span>
                          </button>
                        </div>
                      </section>

                      {subagentGroups.length > 0 && (
                        <section className="side-launcher-section" aria-label="Субагенты чата">
                          <div className="side-launcher-section-head">
                            <h3 className="side-launcher-heading">
                              Субагенты
                              <span className="side-launcher-count">{subagentGroups.length}</span>
                            </h3>
                            {subagentGroups.length > 4 && (
                              <button
                                type="button"
                                className="side-launcher-more"
                                onClick={() => setRightPanelView("subagents")}
                              >
                                Все
                              </button>
                            )}
                          </div>
                          <ul className="side-launcher-list">
                            {subagentGroups.slice(0, 4).map((group) => (
                              <li key={group.id}>
                                <button
                                  type="button"
                                  className="side-launcher-row"
                                  title={group.title}
                                  onClick={() => openGroup(group)}
                                >
                                  <span className="side-launcher-row-icon">
                                    {group.status === "running" ? (
                                      <Loader size={12} aria-label="В работе" />
                                    ) : group.status === "error" ? (
                                      <Warning size={13} color="var(--uya-danger)" aria-label="Ошибка" />
                                    ) : (
                                      <ProviderIcon providerId={group.providerId} size={14} framed={false} />
                                    )}
                                  </span>
                                  <span className="side-launcher-row-label">{group.title}</span>
                                  <span className="side-launcher-row-meta">
                                    {group.status === "running"
                                      ? (group.model ? shortModelName(group.model) : group.providerName)
                                      : formatRelativeAge(group.lastAt)}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}

                      {workspace && gitChanges.length > 0 && (
                        <section className="side-launcher-section" aria-label="Изменённые файлы">
                          <div className="side-launcher-section-head">
                            <h3 className="side-launcher-heading">
                              Изменения
                              <span className="side-launcher-count">{gitChanges.length}</span>
                            </h3>
                            <button
                              type="button"
                              className="side-launcher-more"
                              onClick={() => setRightPanelView("git")}
                            >
                              Обзор
                            </button>
                          </div>
                          <ul className="side-launcher-list">
                            {gitChanges.slice(0, 5).map((change) => (
                              <li key={`${change.staged ? "s" : "w"}:${change.path}`}>
                                <button
                                  type="button"
                                  className="side-launcher-row"
                                  title={`${change.path}${change.staged ? " · В индексе" : ""}`}
                                  onClick={() => openDiffInApp({ mode: "git", path: change.path, staged: change.staged })}
                                >
                                  <FileCode size={13} className="side-launcher-row-icon" aria-hidden="true" />
                                  <span className="side-launcher-row-label mono">{change.path}</span>
                                  <span className="inspector-file-status" data-status={change.status}>
                                    {change.status[0].toUpperCase()}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}

                      {hasSources && (
                        <section className="side-launcher-section" aria-label="Контекст запроса">
                          <div className="side-launcher-section-head">
                            <h3 className="side-launcher-heading">Контекст</h3>
                          </div>
                          <ul className="side-launcher-list">
                            {projectRules.map((rule) => (
                              <li key={rule.path}>
                                <button type="button" className="side-launcher-row" title={rule.path} onClick={() => openFileInApp(rule.path)}>
                                  <Scroll size={13} className="side-launcher-row-icon" aria-hidden="true" />
                                  <span className="side-launcher-row-label mono">{rule.path}</span>
                                </button>
                              </li>
                            ))}
                            {contextPaths.map((path) => (
                              <li key={path}>
                                <button type="button" className="side-launcher-row" title={path} onClick={() => openFileInApp(path)}>
                                  <FileCode size={13} className="side-launcher-row-icon" aria-hidden="true" />
                                  <span className="side-launcher-row-label mono">{path}</span>
                                </button>
                              </li>
                            ))}
                            {mediaAttachments.map((item) => (
                              <li key={item.id}>
                                <div className="side-launcher-row static">
                                  {item.kind === "document"
                                    ? <FilePdf size={13} color="var(--uya-danger)" className="side-launcher-row-icon" />
                                    : <Image size={13} color="var(--uya-info)" className="side-launcher-row-icon" />}
                                  <span className="side-launcher-row-label mono">{item.name}</span>
                                </div>
                              </li>
                            ))}
                            {fileAttachments.map((item) => (
                              <li key={item.id}>
                                <div className="side-launcher-row static" title={item.path}>
                                  <Files size={13} className="side-launcher-row-icon" />
                                  <span className="side-launcher-row-label mono">{item.name}</span>
                                </div>
                              </li>
                            ))}
                            {attachments.map((item) => (
                              <li key={item.path}>
                                <div className="side-launcher-row static">
                                  <Files size={13} className="side-launcher-row-icon" />
                                  <span className="side-launcher-row-label mono">{item.path}</span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}
                    </>
                  )}
                </div>
              </ScrollArea>
            )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
