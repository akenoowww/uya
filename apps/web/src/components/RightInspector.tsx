import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionIcon, Button, CloseButton, Group, Loader, NavLink, ScrollArea, Stack, Tabs, Text } from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import {
  ArrowLeft, ArrowsOutSimple, CaretRight, Check, Copy, FileCode, FilePdf, Files,
  FolderOpen, GitBranch, Image, MagnifyingGlass, PencilSimple, Robot, Scroll, Terminal,
  Warning, Wrench, X,
} from "@phosphor-icons/react";
import type { EditorSelection, RunDetail, RunEvent, SynapseCallInfo, ToolMeta } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { DiffEditorPanel } from "../DiffEditorPanel";
import { EditorPanel } from "../EditorPanel";
import { GitPanel } from "../GitPanel";
import { ProjectExplorer } from "../ProjectExplorer";
import { SearchPanel } from "../SearchPanel";
import { EFFORT_META } from "./EffortPicker";
import { MarkdownView } from "./MarkdownView";
import { ProviderIcon } from "./ProviderIcon";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, formatDurationCompact, formatRelativeAge, isSubagentRunForConversation,
  shortModelName, unavailable,
  workspaceLabel,
} from "../workbenchStore";

const EXPANDED_WIDTH_KEY = "uya:right-panel-expanded-width:v1";

function loadExpandedWidth(): number {
  try {
    const raw = Number(localStorage.getItem(EXPANDED_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 420 && raw <= 1100) return raw;
  } catch {
    // Ignore storage failures.
  }
  return 640;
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
  childRunIds: string[];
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
  onBack,
  onOpenFile,
  onOpenUrl,
  onPreviewDiff,
  onRunCommand,
  onJumpToCall,
}: {
  group: SubagentGroup | undefined;
  details: Record<string, RunDetail>;
  onBack: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  onPreviewDiff: (req: Parameters<NonNullable<Parameters<typeof MarkdownView>[0]["onPreviewDiff"]>>[0]) => void;
  onRunCommand: (cmd: string) => void;
  onJumpToCall: (callId: string) => void;
}) {
  const clipboard = useClipboard({ timeout: 1500 });

  if (!group) {
    return (
      <Stack align="center" justify="center" flex={1} p="xl" ta="center">
        <Text size="13px" c="dimmed">Переписка субагента недоступна.</Text>
      </Stack>
    );
  }

  const rightSpec = [
    group.model ? shortModelName(group.model) : group.providerName,
    group.effort ? EFFORT_META[group.effort].label : undefined,
  ].filter(Boolean).join(" · ");

  const totalDurationMs = group.calls.reduce((sum, item) => sum + (item.call.durationMs ?? 0), 0);

  return (
    <div className="subagent-detail-root">
      <div className="subagent-subheader">
        <Group gap={10} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            className="quiet-icon-btn"
            aria-label="Назад к списку субагентов"
            onClick={onBack}
          >
            <ArrowLeft size={15} />
          </ActionIcon>
          <ProviderIcon providerId={group.providerId} size={18} framed={false} />
          <Text size="md" fw={500} c="var(--uya-text-primary)" truncate="end" className="safe-truncate">
            {group.title}
          </Text>
          {group.status === "running" && <Loader size={12} />}
        </Group>

        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          {rightSpec}
        </Text>
      </div>

      <ScrollArea className="right-overview-scroll" type="auto">
        <div className="subagent-reading-column">
          {totalDurationMs > 0 && (
            <Group gap={12} mb={16} wrap="nowrap">
              <Text size="xs" c="dimmed">
                Время работы: {formatDurationCompact(totalDurationMs)}
              </Text>
              {group.calls.length > 1 && (
                <Text size="xs" c="dimmed">
                  · Раундов: {group.calls.length}
                </Text>
              )}
              {group.accessMode === "agent" && (
                <Text size="xs" c="var(--uya-positive)">· Правки кода</Text>
              )}
            </Group>
          )}

          <Stack gap={28}>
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
                          <Text size="13px" fw={580} c="var(--uya-text-secondary)" mb={6}>{c.reviewer} · {c.lens}</Text>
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
                    <Group gap={10} mt={12} className="subagent-round-foot">
                      {childReply && (
                        <Button
                          size="compact-xs" variant="subtle" color="gray"
                          leftSection={clipboard.copied ? <Check size={13} /> : <Copy size={13} />}
                          onClick={() => clipboard.copy(childReply)}
                        >
                          {clipboard.copied ? "Скопировано" : "Копировать"}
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

export function RightInspector({ hidden = false }: { hidden?: boolean }) {
  const {
    store, core, pickProject, attachFile, attachGitDiff, toggleContext, generateCommitMessage,
    openFileInApp, openDiffInApp, openTeamModal, setRightPanelView, toggleRightPanel,
    toggleRightPanelWide, focusDialogueCall, selectCode, openSubagentTab, closeSubagentTab,
    openExternalUrl, previewDiffFromCode, runInTerminal,
  } = useWorkbench();

  const [showFilesBrowse, setShowFilesBrowse] = useState(false);
  const [showAllCompleted, setShowAllCompleted] = useState(false);
  const [expandedWidth, setExpandedWidth] = useState(loadExpandedWidth);
  const widthRef = useRef(expandedWidth);
  const dragging = useRef(false);

  const {
    workspace, bridge, rpc, gitChanges, projectRules, contextPaths, attachments,
    mediaAttachments, fileAttachments, providers, activeConversationId,
    paneRuns, details, history, rightPanelView, rightPanelWide, inspectorFilePath, inspectorFileLine,
    inspectorFileNonce, inspectorDiffTarget, editorDrafts, choosingProject, refreshKey,
    searchQuerySeed, openSubagentTabs, activeSubagentTabId,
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
    rightPanelView: state.rightPanelView,
    rightPanelWide: state.rightPanelWide,
    inspectorFilePath: state.inspectorFilePath,
    inspectorFileLine: state.inspectorFileLine,
    inspectorFileNonce: state.inspectorFileNonce,
    inspectorDiffTarget: state.inspectorDiffTarget,
    editorDrafts: state.editorDrafts,
    choosingProject: state.choosingProject,
    refreshKey: state.refreshKey,
    searchQuerySeed: state.searchQuerySeed,
    openSubagentTabs: state.openSubagentTabs,
    activeSubagentTabId: state.activeSubagentTabId,
  })));

  useEffect(() => {
    function onPointerMove(event: PointerEvent) {
      if (!dragging.current) return;
      const next = Math.max(380, Math.min(window.innerWidth - 340, window.innerWidth - event.clientX));
      widthRef.current = next;
      setExpandedWidth(next);
    }
    function onPointerUp() {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.style.cursor = "";
      try {
        localStorage.setItem(EXPANDED_WIDTH_KEY, String(widthRef.current));
      } catch {
        // Ignore storage errors.
      }
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  const root = workspace?.path ?? null;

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
          if (call.childRunId && !existing.childRunIds.includes(call.childRunId)) {
            existing.childRunIds.push(call.childRunId);
          }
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
    () => subagentGroups.find((g) => g.id === activeSubagentTabId),
    [subagentGroups, activeSubagentTabId],
  );

  useEffect(() => {
    if (rightPanelView !== "subagent" || !activeTabGroup || !bridge) return;
    for (const runId of activeTabGroup.childRunIds) {
      if (!details[runId]) void core.readRun(runId).catch(() => {});
    }
  }, [rightPanelView, activeTabGroup, bridge, core, details]);

  const onSelection = useCallback((selection: EditorSelection | null) => {
    selectCode("inspector-editor", selection);
  }, [selectCode]);

  const isExpandedView = rightPanelView !== "overview";
  const computedBasis = !isExpandedView
    ? (rightPanelWide ? "min(440px, calc(100vw - 360px))" : "min(308px, calc(100vw - 360px))")
    : rightPanelWide
      ? "min(72vw, 960px, calc(100vw - 360px))"
      : `min(54vw, ${expandedWidth}px, calc(100vw - 360px))`;

  const visibleFinished = showAllCompleted ? finishedSubagents : finishedSubagents.slice(0, 10);
  const hiddenFinishedCount = Math.max(0, finishedSubagents.length - visibleFinished.length);
  const hasSources = projectRules.length + contextPaths.length + mediaAttachments.length + fileAttachments.length + attachments.length > 0;
  const panelTitle = {
    overview: "Детали", subagents: "Субагенты", subagent: "Субагенты", search: "Поиск по коду",
    git: "Git и изменения", file: inspectorFilePath ? workspaceLabel(inspectorFilePath) : "Файл",
    diff: inspectorDiffTarget ? workspaceLabel(inspectorDiffTarget.path) : "Изменения",
  }[rightPanelView];

  function openGroup(group: SubagentGroup) {
    openSubagentTab({ id: group.id, title: group.title, providerId: group.providerId, childRunIds: group.childRunIds });
  }

  return (
    <aside
      className={`right-panel-slot${isExpandedView ? " expanded-pane" : ""}`}
      style={{ flexBasis: computedBasis, width: computedBasis }}
      hidden={hidden}
      aria-label="Панель субагентов и деталей"
    >
      {isExpandedView && (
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
            const next = Math.max(360, Math.min(window.innerWidth - 360, widthRef.current + delta));
            widthRef.current = next;
            setExpandedWidth(next);
            try { localStorage.setItem(EXPANDED_WIDTH_KEY, String(next)); } catch { /* ignore */ }
          }}
        />
      )}

      <Tabs
        className="inspector-surface"
        keepMounted={false}
        value={rightPanelView === "subagent" ? activeSubagentTabId : null}
        onChange={(id) => {
          const tab = openSubagentTabs.find((item) => item.id === id);
          if (tab) openSubagentTab(tab);
        }}
      >
        <header className="right-tabs-bar">
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            {rightPanelView !== "overview" && (
              <ActionIcon
                variant="subtle"
                color="gray"
                className="quiet-icon-btn"
                aria-label="Назад к обзору"
                title="Назад к обзору"
                onClick={() => setRightPanelView("overview")}
              >
                <ArrowLeft size={15} />
              </ActionIcon>
            )}
            <Text component="h2" size="sm" fw={600} truncate="end" title={panelTitle}>{panelTitle}</Text>
          </Group>

          <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              className="quiet-icon-btn right-panel-width-toggle"
              aria-pressed={rightPanelWide}
              aria-label="Изменить ширину"
              title={rightPanelWide ? "Обычная ширина" : "Развернуть шире"}
              onClick={toggleRightPanelWide}
            >
              <ArrowsOutSimple size={14} />
            </ActionIcon>
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              className="quiet-icon-btn"
              aria-label="Скрыть панель"
              onClick={() => toggleRightPanel()}
            >
              <X size={14} />
            </ActionIcon>
          </Group>
        </header>

        {openSubagentTabs.length > 0 && (
          <Tabs.List className="inspector-thread-tabs" aria-label="Переписки субагентов">
            {openSubagentTabs.map((tab) => (
              <Group key={tab.id} gap={0} wrap="nowrap" role="presentation">
                <Tabs.Tab
                  value={tab.id}
                  title={tab.title}
                  leftSection={subagentGroups.find((group) => group.id === tab.id)?.status === "running"
                    ? <Loader size={11} />
                    : <ProviderIcon providerId={tab.providerId} size={14} framed={false} />}
                >
                  <Text component="span" size="xs" truncate="end" maw={140} display="block">{tab.title}</Text>
                </Tabs.Tab>
                <CloseButton
                  size="sm"
                  aria-label={`Закрыть вкладку ${tab.title}`}
                  onClick={() => closeSubagentTab(tab.id)}
                />
              </Group>
            ))}
          </Tabs.List>
        )}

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
          openSubagentTabs.map((tab) => (
            <Tabs.Panel key={tab.id} value={tab.id} className="inspector-thread-panel">
              <SubagentTranscriptView
                group={activeTabGroup}
                details={details}
                onBack={() => setRightPanelView("subagents")}
                onOpenFile={(path, line) => openFileInApp(path, line)}
                onOpenUrl={(url) => void openExternalUrl(url)}
                onPreviewDiff={previewDiffFromCode}
                onRunCommand={runInTerminal}
                onJumpToCall={focusDialogueCall}
              />
            </Tabs.Panel>
          ))
        ) : rightPanelView !== "overview" ? (
          <div className="right-subview-body">
            {rightPanelView === "diff" && inspectorDiffTarget ? (
              <DiffEditorPanel
                root={root}
                api={rpc}
                target={inspectorDiffTarget}
                refreshKey={refreshKey}
                onApplied={() => {
                  store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
                  void core.refreshWorkspaceMetadata(root);
                }}
              />
            ) : rightPanelView === "file" ? (
              <EditorPanel
                root={root}
                path={inspectorFilePath}
                api={rpc}
                drafts={editorDrafts}
                active
                readOnly={choosingProject}
                refreshKey={refreshKey}
                revealLine={inspectorFileLine}
                revealNonce={inspectorFileNonce}
                onSelectionChange={onSelection}
              />
            ) : rightPanelView === "git" ? (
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
            ) : (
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
            )}
          </div>
        ) : (
          <ScrollArea className="right-overview-scroll" type="auto">
            <Stack gap={0} className="inspector-overview">
              {workspace ? (
                <>
                  <NavLink
                    component="button" type="button"
                    label="Файлы проекта" leftSection={<Files size={16} />}
                    opened={showFilesBrowse} onChange={setShowFilesBrowse} keepMounted={false} childrenOffset={0}
                  >
                    <div className="right-inline-explorer">
                      <ProjectExplorer
                        root={root} api={rpc} onOpen={(path) => openFileInApp(path)}
                        activePath={inspectorFilePath} selectedContext={contextPaths} onToggleContext={toggleContext}
                        onChooseProject={() => void pickProject()} refreshKey={refreshKey}
                      />
                    </div>
                  </NavLink>
                  <NavLink
                    component="button" type="button"
                    label="Поиск по коду" leftSection={<MagnifyingGlass size={16} />} rightSection={<CaretRight size={12} />}
                    onClick={() => setRightPanelView("search")}
                  />
                  <NavLink
                    component="button" type="button" label="Git и изменения" leftSection={<GitBranch size={16} />}
                    rightSection={<Group gap={6} wrap="nowrap">
                      {gitChanges.length > 0 && <Text size="xs" c="dimmed">{gitChanges.length}</Text>}
                      <CaretRight size={12} />
                    </Group>}
                    onClick={() => setRightPanelView("git")}
                  />
                  {gitChanges.length > 0 && (
                    <ul className="inspector-preview-list" aria-label="Изменённые файлы">
                      {gitChanges.slice(0, 4).map((change) => (
                        <li key={`${change.staged ? "s" : "w"}:${change.path}`}>
                          <NavLink
                            component="button" type="button" noWrap
                            label={<Text component="span" size="xs" ff="monospace">{change.path}</Text>}
                            title={`${change.path}${change.staged ? " · В индексе" : ""}`}
                            rightSection={<span className="inspector-file-status" data-status={change.status}>{change.status[0].toUpperCase()}</span>}
                            onClick={() => openDiffInApp({ mode: "git", path: change.path, staged: change.staged })}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <Button
                  variant="subtle" color="gray" justify="start" fullWidth leftSection={<FolderOpen size={16} />}
                  disabled={!bridge || choosingProject} onClick={() => void pickProject()}
                >
                  Открыть папку проекта
                </Button>
              )}

              <NavLink
                component="button" type="button" label="Субагенты" leftSection={<Robot size={16} />}
                rightSection={<Group gap={6} wrap="nowrap">
                  {activeSubagents.length > 0 && <Loader size={12} aria-label="Субагенты работают" />}
                  {subagentGroups.length > 0 && <Text size="xs" c="dimmed">{subagentGroups.length}</Text>}
                  <CaretRight size={12} />
                </Group>}
                onClick={() => setRightPanelView("subagents")}
              />
              {subagentGroups.length > 0 && (
                <ul className="inspector-preview-list" aria-label="Субагенты текущего чата">
                  {subagentGroups.slice(0, 4).map((group) => (
                    <li key={group.id}>
                      <NavLink
                        component="button" type="button" noWrap label={group.title} title={group.title}
                        leftSection={group.status === "running" ? <Loader size={12} aria-label="В работе" />
                          : group.status === "error" ? <Warning size={14} aria-label="Ошибка" color="var(--uya-danger)" />
                          : <ProviderIcon providerId={group.providerId} size={14} framed={false} />}
                        onClick={() => openGroup(group)}
                      />
                    </li>
                  ))}
                </ul>
              )}

              {hasSources && (
                <section className="inspector-sources">
                  <h3 className="right-section-heading">Контекст запроса</h3>
                  {projectRules.map((rule) => (
                    <NavLink
                      key={rule.path} component="button" type="button" noWrap
                      leftSection={<Scroll size={13} />} label={rule.path} title={rule.path} onClick={() => openFileInApp(rule.path)}
                    />
                  ))}
                  {contextPaths.map((path) => (
                    <NavLink
                      key={path} component="button" type="button" noWrap
                      leftSection={<FileCode size={13} />} label={path} title={path} onClick={() => openFileInApp(path)}
                    />
                  ))}

                  {mediaAttachments.map((item) => (
                    <Group key={item.id} gap={7} px={6} py={3} wrap="nowrap">
                      {item.kind === "document"
                        ? <FilePdf size={13} color="var(--uya-danger)" />
                        : <Image size={13} color="var(--uya-info)" />}
                      <Text size="xs" ff="monospace" c="var(--uya-text-secondary)" truncate="end">{item.name}</Text>
                    </Group>
                  ))}

                  {fileAttachments.map((item) => (
                    <Group key={item.id} gap={7} px={6} py={3} wrap="nowrap" title={item.path}>
                      <Files size={13} color="var(--uya-text-muted)" />
                      <Text size="xs" ff="monospace" c="var(--uya-text-secondary)" truncate="end">{item.name}</Text>
                    </Group>
                  ))}

                  {attachments.map((item) => (
                    <Group key={item.path} gap={7} px={6} py={3} wrap="nowrap">
                      <Files size={13} color="var(--uya-text-muted)" />
                      <Text size="xs" ff="monospace" c="dimmed" truncate="end">{item.path}</Text>
                    </Group>
                  ))}
                </section>
              )}
            </Stack>
          </ScrollArea>
        )}
      </Tabs>
    </aside>
  );
}
