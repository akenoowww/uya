import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ActionIcon, Badge, Box, Button, Group, Indicator, Kbd, Loader, Menu, Modal,
  Stack, Text, UnstyledButton,
} from "@mantine/core";
import {
  BookOpen, Brain, ChartBar, Check, ClockCounterClockwise, ColumnsPlusRight,
  Files, GearSix, GitBranch, Keyboard, MagnifyingGlass, TerminalWindow,
} from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import type { GitBranch as GitBranchInfo } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { errorMessage } from "./bridge";
import { JudgeModal } from "./components/JudgeModal";
import { ProjectSwitcherMenu } from "./components/ProjectSwitcherMenu";
import { UyaBrandMark } from "./components/ProviderIcon";
import { SynapseModal } from "./components/SynapseModal";
import { TeamModal } from "./components/TeamModal";
import { HintTooltip } from "./components/Tooltip";
import { VerifyPopover } from "./components/VerifyPopover";
import { GitPanel } from "./GitPanel";
import { ProjectExplorer } from "./ProjectExplorer";
import { Transcript } from "./RunPane";
import { SearchPanel } from "./SearchPanel";
import { SettingsDialog } from "./SettingsDialog";
import { StudioTrigger } from "./studio/StudioTrigger";
import { formatShortcut, isMac } from "./shortcuts";
import type { ProjectConfirmRequest, SynapseModalTab } from "./workbench";
import { useTopModal, useWorkbench, useWorkbenchState } from "./workbenchContext";
import { unavailable } from "./workbenchStore";

const SIDEBAR_WIDTH_KEY = "uya:sidebar-width:v1";
const HistoryPanel = lazy(() => import("./HistoryPanel").then((module) => ({ default: module.HistoryPanel })));

function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 170 && raw <= 460) return raw;
  } catch {
    // Ignore storage failures.
  }
  return 236;
}

export function WorkbenchTitlebar({ onOpenPalette, onRestartToUpdate }: {
  onOpenPalette: () => void;
  onRestartToUpdate?: () => void;
}) {
  const { dock, openSettings, openSynapse } = useWorkbench();
  const activeMissionCount = useWorkbenchState((state) => Object.values(state.missionsById).filter(
    (mission) => mission.status === "running" || mission.status === "proposed",
  ).length);

  return (
    <Box component="header" className={`titlebar${isMac && isTauri() ? " titlebar-mac-overlay" : ""}`} data-tauri-drag-region="deep">
      <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
        <span className="brand-mark"><UyaBrandMark size={20} /></span>
        <ProjectSwitcherMenu variant="classic" />
      </Group>

      <Group justify="center" wrap="nowrap">
        <HintTooltip label="Палитра команд" shortcut={formatShortcut("palette")}>
          <Button
            variant="default"
            size="compact-xs"
            className="palette-trigger"
            leftSection={<MagnifyingGlass size={12} />}
            rightSection={<Kbd>{formatShortcut("palette")}</Kbd>}
            onClick={onOpenPalette}
          >
            <span className="palette-trigger-text">Команды</span>
          </Button>
        </HintTooltip>
      </Group>

      <Group justify="flex-end" gap={6} wrap="nowrap">
        {onRestartToUpdate && (
          <Button color="ink" size="compact-xs" onClick={onRestartToUpdate}>Обновить Uya</Button>
        )}
        <StudioTrigger />
        <VerifyPopover variant="classic" />
        <HintTooltip label="Новый сплит" shortcut={formatShortcut("new-split")}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label="Новый сплит"
            onClick={() => dock.newSplit()}
          >
            <ColumnsPlusRight size={15} weight="duotone" />
          </ActionIcon>
        </HintTooltip>
        <HintTooltip label="Инструменты, рейтинг моделей и миссии (/synapse)">
          <Button
            variant="default"
            size="compact-xs"
            leftSection={<Brain size={13} weight="duotone" color="var(--uya-accent)" />}
            rightSection={activeMissionCount > 0 ? <Badge size="xs" variant="light" color="brand" px={5}>{activeMissionCount}</Badge> : undefined}
            onClick={() => openSynapse(activeMissionCount > 0 ? "missions" : "matrix")}
          >
            Инструменты
          </Button>
        </HintTooltip>
        <HintTooltip label="Настройки" shortcut={formatShortcut("open-settings")}>
          <Button
            variant="default"
            size="compact-xs"
            leftSection={<GearSix size={14} />}
            onClick={openSettings}
          >
            Настройки
          </Button>
        </HintTooltip>
      </Group>
    </Box>
  );
}

export function ActivityRail() {
  const { dock, toggleSidebar, openShortcuts, openUsage, openSynapse, toggleTerminalDrawer } = useWorkbench();
  const { sidebar, contextCount, gitChangeCount, terminalOpen } = useWorkbenchState(useShallow((state) => ({
    sidebar: state.sidebar,
    contextCount: state.contextPaths.length + state.attachments.length,
    terminalOpen: state.terminalOpen,
    gitChangeCount: state.gitChangeCount,
  })));
  return (
    <Stack component="nav" className="activity-rail" align="center" gap={4} aria-label="Инструменты рабочей области">
      <HintTooltip label="Проводник" shortcut={formatShortcut("toggle-explorer")} side="right">
        <Indicator disabled={contextCount === 0} label={contextCount} size={16} offset={3} px={4} color="brand" fw={600}>
          <ActionIcon
            size="lg"
            variant={sidebar === "explorer" ? "light" : "subtle"}
            color={sidebar === "explorer" ? "brand" : "gray"}
            className="rail-action"
            aria-label="Проводник"
            aria-pressed={sidebar === "explorer"}
            onClick={() => toggleSidebar("explorer")}
          >
            <Files size={18} weight={sidebar === "explorer" ? "duotone" : "regular"} />
          </ActionIcon>
        </Indicator>
      </HintTooltip>
      <HintTooltip label="Поиск по проекту" shortcut={formatShortcut("toggle-search")} side="right">
        <ActionIcon
          size="lg"
          variant={sidebar === "search" ? "light" : "subtle"}
          color={sidebar === "search" ? "brand" : "gray"}
          className="rail-action"
          aria-label="Поиск по проекту"
          aria-pressed={sidebar === "search"}
          onClick={() => toggleSidebar("search")}
        >
          <MagnifyingGlass size={18} weight={sidebar === "search" ? "duotone" : "regular"} />
        </ActionIcon>
      </HintTooltip>
      <HintTooltip label="Изменения Git" shortcut={formatShortcut("toggle-git")} side="right">
        <Indicator disabled={gitChangeCount === 0} label={gitChangeCount > 99 ? "99+" : gitChangeCount} size={16} offset={3} px={4} color="brand" fw={600}>
          <ActionIcon
            size="lg"
            variant={sidebar === "git" ? "light" : "subtle"}
            color={sidebar === "git" ? "brand" : "gray"}
            className="rail-action"
            aria-label="Изменения Git"
            aria-pressed={sidebar === "git"}
            onClick={() => toggleSidebar("git")}
          >
            <GitBranch size={18} weight={sidebar === "git" ? "duotone" : "regular"} />
          </ActionIcon>
        </Indicator>
      </HintTooltip>
      <HintTooltip label="Библиотека промптов" shortcut={formatShortcut("open-prompts")} side="right">
        <ActionIcon
          size="lg"
          variant="subtle"
          color="gray"
          className="rail-action"
          aria-label="Библиотека промптов"
          onClick={() => dock.openTool("prompts", "Библиотека промптов")}
        >
          <BookOpen size={18} weight="regular" />
        </ActionIcon>
      </HintTooltip>
      <HintTooltip label="История и беседы" shortcut={formatShortcut("toggle-history")} side="right">
        <ActionIcon
          size="lg"
          variant={sidebar === "history" ? "light" : "subtle"}
          color={sidebar === "history" ? "brand" : "gray"}
          className="rail-action"
          aria-label="История и беседы"
          aria-pressed={sidebar === "history"}
          onClick={() => toggleSidebar("history")}
        >
          <ClockCounterClockwise size={18} weight={sidebar === "history" ? "duotone" : "regular"} />
        </ActionIcon>
      </HintTooltip>
      <Box style={{ flex: 1 }} />
      <HintTooltip label="Терминал" shortcut={formatShortcut("open-terminal")} side="right">
        <ActionIcon
          size="lg"
          variant="subtle"
          color="gray"
          className="rail-action"
          aria-label="Терминал"
          aria-pressed={terminalOpen}
          onClick={toggleTerminalDrawer}
        >
          <TerminalWindow size={18} weight="regular" />
        </ActionIcon>
      </HintTooltip>
      <HintTooltip label="Uya Synapse — матрица и инструменты" side="right">
        <ActionIcon
          size="lg"
          variant="subtle"
          color="gray"
          className="rail-action"
          aria-label="Uya Synapse"
          onClick={() => openSynapse("capabilities")}
        >
          <Brain size={18} weight="regular" />
        </ActionIcon>
      </HintTooltip>
      <HintTooltip label="Статистика и скорость" side="right">
        <ActionIcon
          size="lg"
          variant="subtle"
          color="gray"
          className="rail-action"
          aria-label="Статистика и скорость"
          onClick={openUsage}
        >
          <ChartBar size={18} weight="regular" />
        </ActionIcon>
      </HintTooltip>
      <HintTooltip label="Горячие клавиши" shortcut={formatShortcut("shortcuts")} side="right">
        <ActionIcon
          size="lg"
          variant="subtle"
          color="gray"
          className="rail-action"
          aria-label="Горячие клавиши"
          onClick={openShortcuts}
        >
          <Keyboard size={18} weight="regular" />
        </ActionIcon>
      </HintTooltip>
    </Stack>
  );
}

function WorkspaceExplorer() {
  const { dock, pickProject, toggleContext } = useWorkbench();
  const { root, rpc, activePath, contextPaths, refreshKey } = useWorkbenchState(useShallow((state) => ({
    root: state.workspace?.path ?? null,
    rpc: state.bridge?.rpc ?? unavailable,
    activePath: state.dock.filePath,
    contextPaths: state.contextPaths,
    refreshKey: state.refreshKey,
  })));
  return <ProjectExplorer root={root} api={rpc} onOpen={(path) => dock.openFile(path)} activePath={activePath}
    selectedContext={contextPaths} onToggleContext={toggleContext} onChooseProject={() => void pickProject()} refreshKey={refreshKey} />;
}

function WorkspaceSearch() {
  const { dock, pickProject, attachFile } = useWorkbench();
  const { root, rpc, seedQuery } = useWorkbenchState(useShallow((state) => ({
    root: state.workspace?.path ?? null,
    rpc: state.bridge?.rpc ?? unavailable,
    seedQuery: state.searchQuerySeed,
  })));
  return (
    <SearchPanel
      root={root}
      api={rpc}
      seedQuery={seedQuery}
      onOpenMatch={(path, line) => dock.openFile(path, line)}
      onAttachFiles={(paths) => {
        for (const path of paths) attachFile(path);
      }}
      onChooseProject={() => void pickProject()}
    />
  );
}

function WorkspaceGit() {
  const { store, core, dock, pickProject, attachGitDiff, generateCommitMessage } = useWorkbench();
  const { root, rpc, refreshKey } = useWorkbenchState(useShallow((state) => ({
    root: state.workspace?.path ?? null,
    rpc: state.bridge?.rpc ?? unavailable,
    refreshKey: state.refreshKey,
  })));
  return (
    <GitPanel
      root={root}
      api={rpc}
      refreshKey={refreshKey}
      onOpenDiff={(path, staged) => dock.openDiff({ mode: "git", path, staged })}
      onAttachDiff={(staged) => void attachGitDiff(staged)}
      onChooseProject={() => void pickProject()}
      onGenerateCommitMessage={generateCommitMessage}
      onGitChanged={() => {
        store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
        void core.refreshWorkspaceMetadata(root);
      }}
    />
  );
}

export function WorkbenchSidebar({ hidden = false }: { hidden?: boolean }) {
  const sidebar = useWorkbenchState((state) => state.sidebar);
  const [width, setWidth] = useState(loadSidebarWidth);
  const widthRef = useRef(width);
  const dragging = useRef(false);

  useEffect(() => {
    function onPointerMove(event: PointerEvent) {
      if (!dragging.current) return;
      const next = Math.max(170, Math.min(460, event.clientX - 46));
      widthRef.current = next;
      setWidth(next);
    }
    function onPointerUp() {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.style.cursor = "";
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(widthRef.current));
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

  if (!sidebar) return null;
  const ariaLabel = sidebar === "explorer"
    ? "Проводник проекта"
    : sidebar === "search"
      ? "Поиск по проекту"
      : sidebar === "git"
        ? "Изменения Git"
        : "История запусков";
  return (
    <aside
      className="sidebar"
      hidden={hidden}
      style={{ flexBasis: `${width}px` }}
      aria-label={ariaLabel}
    >
      <div className="sidebar-inner">
        {sidebar === "explorer"
          ? <WorkspaceExplorer />
          : sidebar === "search"
            ? <WorkspaceSearch />
            : sidebar === "git"
              ? <WorkspaceGit />
              : <Suspense fallback={<Loader size="sm" m="md" aria-label="Загрузка истории" />}><HistoryPanel /></Suspense>}
      </div>
      <div
        className="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Изменить ширину боковой панели"
        onPointerDown={(event) => {
          event.preventDefault();
          dragging.current = true;
          document.body.style.cursor = "col-resize";
        }}
      />
    </aside>
  );
}

export function WorkbenchStatus({ version }: { version?: string }) {
  const { store, core, toggleSidebar } = useWorkbench();
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [switching, setSwitching] = useState(false);
  const { bridge, root, connected, offline, gitBranch, gitChangeCount, busyRuns } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    root: state.workspace?.path ?? null,
    connected: Boolean(state.bridge),
    offline: Boolean(state.connectionError),
    gitBranch: state.gitBranch,
    gitChangeCount: state.gitChangeCount,
    busyRuns: state.history.filter((run) => run.status === "running").length,
  })));

  async function loadBranches() {
    if (!bridge || !root) return;
    try {
      const list = await bridge.rpc("git.branches", { workspacePath: root });
      setBranches(list);
    } catch {
      setBranches([]);
    }
  }

  async function checkoutBranch(branch: string) {
    if (!bridge || !root || switching) return;
    setSwitching(true);
    try {
      await bridge.rpc("git.checkout", { branch, workspacePath: root });
      store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
      await core.refreshWorkspaceMetadata(root);
    } catch (reason) {
      core.reportError(errorMessage(reason));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <Group component="footer" className="statusbar" justify="space-between" gap="xs" wrap="nowrap">
      <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
        <Group gap={6} wrap="nowrap">
          <span className={`state-dot ${connected ? "connected" : ""}`} />
          <Text fz="var(--uya-text-2xs)" c="dimmed" lh={1}>
            {connected ? "Ядро подключено" : offline ? "Ядро не в сети" : "Подключение…"}
          </Text>
        </Group>
        {gitBranch && (
          <Menu position="top-start" width={240} onOpen={() => void loadBranches()}>
            <Menu.Target>
              <UnstyledButton className="status-branch-btn" title="Переключить ветку или открыть Git">
                <Group gap={5} wrap="nowrap">
                  <GitBranch size={12} weight="duotone" />
                  <Text fz="var(--uya-text-2xs)" lh={1}>{gitBranch}</Text>
                  {gitChangeCount > 0 && <Badge size="xs" variant="light" color="brand" px={5}>{gitChangeCount}</Badge>}
                </Group>
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>Переключить ветку</Menu.Label>
              {branches.slice(0, 12).map((branch) => (
                <Menu.Item
                  key={branch.name}
                  disabled={branch.current || switching}
                  rightSection={branch.current ? <Check size={12} color="var(--uya-accent)" /> : undefined}
                  onClick={() => void checkoutBranch(branch.name)}
                >
                  <Text size="xs" truncate="end">{branch.name}</Text>
                </Menu.Item>
              ))}
              {branches.length > 0 && <Menu.Divider />}
              <Menu.Item leftSection={<GitBranch size={12} />} onClick={() => toggleSidebar("git")}>
                Открыть панель Git
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>

      <Group gap="sm" wrap="nowrap">
        {busyRuns > 0 && (
          <Badge size="xs" variant="light" color="brand" leftSection={<Loader size={9} />}>
            Активных запусков: {busyRuns}
          </Badge>
        )}
        {version && <Text fz="var(--uya-text-2xs)" c="dimmed" ff="monospace">v{version}</Text>}
      </Group>
    </Group>
  );
}

function RunHistoryDialog({ id }: { id: string }) {
  const { core, store, openExternalUrl, openFileInApp, previewDiffFromCode } = useWorkbench();
  const detail = useWorkbenchState((state) => state.details[id]);
  const providers = useWorkbenchState((state) => state.providers);
  const bridge = useWorkbenchState((state) => state.bridge);
  const root = useWorkbenchState((state) => state.workspace?.path);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    setError("");
    void core.readRun(id).catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [id, core, bridge, attempt]);
  const close = () => store.setState({ historyRunId: null });
  const leave = () => store.setState({ historyRunId: null, studioPage: null });
  // Paths inside an Arena slot must never target the main working tree.
  const project = detail && !detail.run.arenaId && detail.workspacePath === root ? root : undefined;
  return (
    <Modal opened onClose={close} title="История запуска" size="min(860px, 92vw)" centered
      closeButtonProps={{ "aria-label": "Закрыть историю" }}>
      {(!bridge || error) ? <Stack gap="xs">
        <Text role="alert" size="sm" c="red">{error || "Нет соединения с локальным ядром Uya"}</Text>
        <Button variant="default" disabled={!bridge} onClick={() => setAttempt((n) => n + 1)}>Повторить</Button>
      </Stack> : detail ? <Transcript detail={detail} collapsePrompt providers={providers} cwd={project} rpc={bridge.rpc}
        onOpenUrl={(url) => void openExternalUrl(url)}
        onOpenFile={project ? (path, line) => { leave(); openFileInApp(path, line); } : undefined}
        onPreviewDiff={project ? (request) => { leave(); previewDiffFromCode(request); } : undefined}
      /> : <Loader size="sm" aria-label="Загрузка запуска" />}
    </Modal>
  );
}

export function WorkbenchDialogs() {
  const historyRunId = useWorkbenchState((state) => state.historyRunId);
  const { core, settings, projectConfirm, judgeDialog, synapseDialog, teamDialog, setRules, runJudge } = useWorkbench();
  const [confirmRequest, setConfirmRequest] = useState<ProjectConfirmRequest | null>(null);
  const [judgeOpen, setJudgeOpen] = useState(false);
  const [synapseOpen, setSynapseOpen] = useState(false);
  const [synapseTab, setSynapseTab] = useState<SynapseModalTab>("matrix");
  const [roster, setRoster] = useState<"team" | "race" | null>(null);
  useTopModal(Boolean(historyRunId));
  useTopModal(Boolean(confirmRequest));
  useTopModal(judgeOpen);
  useTopModal(synapseOpen);
  useTopModal(roster !== null);
  const { providers, rules, rpc, workspacePath, lastBroadcastRunIds, details, activeArena } = useWorkbenchState(useShallow((state) => ({
    providers: state.providers,
    rules: state.rules,
    rpc: state.bridge?.rpc,
    workspacePath: state.workspace?.path ?? null,
    lastBroadcastRunIds: state.lastBroadcastRunIds,
    details: state.details,
    activeArena: state.activeArena,
  })));

  const judgeCandidates = lastBroadcastRunIds
    .map((id) => details[id])
    .filter((detail): detail is NonNullable<typeof detail> => Boolean(detail && detail.run.status === "succeeded"));

  useEffect(() => {
    projectConfirm.current = (request: ProjectConfirmRequest) => {
      setConfirmRequest(request);
    };
    return () => { projectConfirm.current = null; };
  }, [projectConfirm]);

  useEffect(() => {
    judgeDialog.current = () => setJudgeOpen(true);
    return () => { judgeDialog.current = null; };
  }, [judgeDialog]);

  useEffect(() => {
    synapseDialog.current = (tab?: SynapseModalTab) => {
      if (tab) setSynapseTab(tab);
      setSynapseOpen(true);
    };
    return () => { synapseDialog.current = null; };
  }, [synapseDialog]);

  useEffect(() => {
    teamDialog.current = setRoster;
    return () => { teamDialog.current = null; };
  }, [teamDialog]);

  return (
    <>
      {historyRunId && <RunHistoryDialog key={historyRunId} id={historyRunId} />}
      <SettingsDialog controls={settings} providers={providers} rules={rules} rpc={rpc} onRefresh={core.refreshProviders} onRules={setRules} />
      <TeamModal opened={roster !== null} race={roster === "race"} onClose={() => setRoster(null)} />
      <SynapseModal
        opened={synapseOpen}
        initialTab={synapseTab}
        onClose={() => setSynapseOpen(false)}
        workspacePath={workspacePath}
        providers={providers}
        rpc={rpc}
      />
      <JudgeModal
        opened={judgeOpen}
        onClose={() => setJudgeOpen(false)}
        providers={providers}
        candidates={judgeCandidates}
        arena={activeArena}
        onRunJudge={(options) => void runJudge(options)}
      />
      {confirmRequest && <Modal
        opened
        zIndex={420}
        onClose={() => setConfirmRequest(null)}
        closeButtonProps={{ "aria-label": "Закрыть" }}
        title={confirmRequest.title}
        size="sm"
      >
        <Text size="sm" c="dimmed" mb="md" style={{ overflowWrap: "anywhere" }}>
          {confirmRequest.description}
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={() => setConfirmRequest(null)} autoFocus data-autofocus>
            {confirmRequest.cancelLabel ?? "Продолжить правку"}
          </Button>
          {confirmRequest.alternative && (
            <Button variant="subtle" color="red" onClick={() => {
              setConfirmRequest(null);
              confirmRequest.alternative?.action();
            }}>{confirmRequest.alternative.label}</Button>
          )}
          <Button
            color={confirmRequest.confirmColor ?? (confirmRequest.destructive ? "red" : "ink")}
            onClick={() => {
              setConfirmRequest(null);
              confirmRequest.onConfirm();
            }}
          >
            {confirmRequest.confirmLabel}
          </Button>
        </Group>
      </Modal>}
    </>
  );
}
