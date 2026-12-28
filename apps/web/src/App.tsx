import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { ActionIcon, Group, MantineProvider, Select, Text, Tooltip } from "@mantine/core";
import { ArrowsOutSimple, CaretRight, TerminalWindow, X } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { useMediaQuery } from "@mantine/hooks";
import { COMPACT_TERMINAL_QUERY } from "./workbenchStore";
import { AppUpdateDialog, useAppUpdate } from "./AppUpdate";
import { AgentSidebar } from "./components/AgentSidebar";
import { AgentTitlebar } from "./components/AgentTitlebar";
import { AgentWorkspace } from "./components/AgentWorkspace";
import { CommandPalette, openCommandPalette, toggleCommandPalette } from "./components/CommandPalette";
import { HandoffModal } from "./components/HandoffModal";
import { QuickOpenModal } from "./components/QuickOpenModal";
import { RightInspector } from "./components/RightInspector";
import { UnifiedComposer } from "./components/UnifiedComposer";
import { WorkbenchToasts } from "./components/WorkbenchToasts";
import { Composer } from "./Composer";
import { useProtectEditorDrafts } from "./editorDrafts";
import { uyaCssVariablesResolver, uyaTheme } from "./mantineTheme";
import { useWorkbenchShortcuts } from "./shortcuts";
import { TerminalPanel } from "./TerminalPanel";
import { useColorScheme } from "./theme";
import { ActivityRail, WorkbenchDialogs, WorkbenchSidebar, WorkbenchStatus, WorkbenchTitlebar } from "./WorkbenchChrome";
import { StudioHost } from "./studio/StudioHost";
import { WorkbenchConnection } from "./WorkbenchConnection";
import { WorkbenchDock } from "./WorkbenchDock";
import { WindowCloseGuard } from "./WindowCloseGuard";
import { createWorkbench } from "./workbench";
import { WorkbenchContext, useTopModal, useWorkbench, useWorkbenchState } from "./workbenchContext";

function QuickOpenHost({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { openFileInApp } = useWorkbench();
  const root = useWorkbenchState((state) => state.workspace?.path ?? null);
  const rpc = useWorkbenchState((state) => state.bridge?.rpc);
  useTopModal(opened);
  return (
    <QuickOpenModal
      opened={opened}
      onClose={onClose}
      root={root}
      rpc={rpc}
      onOpenFile={(path) => openFileInApp(path)}
    />
  );
}

function HandoffHost() {
  const { handoffDialog } = useWorkbench();
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    handoffDialog.current = () => setOpened(true);
    return () => { handoffDialog.current = null; };
  }, [handoffDialog]);

  return <HandoffModal opened={opened} onClose={() => setOpened(false)} />;
}

function WorkspaceTerminalPanel() {
  const { store, toggleTerminalDrawer, closeTerminalSession, toggleRightPanelWide } = useWorkbench();
  const { bridge, root, sessions, activeId, open, pendingCommand, wide } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    root: state.workspace?.path ?? null,
    sessions: state.terminalSessions,
    activeId: state.activeTerminalSessionId,
    open: state.terminalOpen,
    pendingCommand: state.pendingTerminalCommand,
    wide: state.rightPanelWide,
  })));
  const onConsumedCommand = useCallback((nonce: number) => {
    if (store.getState().pendingTerminalCommand?.nonce === nonce) store.setState({ pendingTerminalCommand: null });
  }, [store]);

  if (!sessions.length) return null;
  const active = sessions.find((session) => session.id === activeId);
  return (
    <aside className={`workspace-terminal-side${wide ? " wide" : ""}`} hidden={!active || !open} aria-label="Интерактивный терминал">
      <Group component="header" className="agent-terminal-head" justify="space-between" gap="xs" wrap="nowrap">
        <Group flex={1} miw={0} gap="xs" wrap="nowrap">
          {sessions.length > 1 ? (
            <Select
              size="xs"
              aria-label="Терминальная сессия"
              value={activeId}
              leftSection={<TerminalWindow size={14} aria-hidden="true" />}
              data={sessions.map((session) => ({
                value: session.id,
                label: session.cwd === root ? session.title : `${session.title} · ${session.cwd ?? "Домашняя папка"}`,
              }))}
              onChange={(id) => { if (id !== null) store.setState({ activeTerminalSessionId: id }); }}
              comboboxProps={{ position: "bottom-start", width: 288, withinPortal: true }}
              styles={{ option: { overflowWrap: "anywhere" } }}
              flex="1 1 11rem" miw={0} maw="15rem"
            />
          ) : (
            <Group gap={6} wrap="nowrap" miw={0}>
              <TerminalWindow size={15} aria-hidden="true" />
              <Text size="sm" fw={550} truncate="end">{active?.title}</Text>
            </Group>
          )}
          <Text size="xs" c="dimmed" truncate="start" maw="45%" title={active?.cwd ?? undefined}>{active?.cwd ?? "Домашняя папка"}</Text>
        </Group>
        <Group gap={4} wrap="nowrap">
          <Tooltip label={wide ? "Обычная ширина терминала" : "Расширить терминал"}>
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label={wide ? "Обычная ширина терминала" : "Расширить терминал"}
              aria-pressed={wide} onClick={toggleRightPanelWide}>
              <ArrowsOutSimple size={15} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Скрыть терминал">
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Скрыть терминал" onClick={toggleTerminalDrawer}>
              <CaretRight size={15} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Закрыть терминальную сессию">
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Закрыть терминальную сессию"
              onClick={() => { if (active) closeTerminalSession(active.id); }}>
              <X size={15} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      {sessions.map((session) => (
        <div className="agent-terminal-body" hidden={session.id !== activeId} key={session.id}>
          <TerminalPanel
            bridge={bridge} cwd={session.cwd} title={session.title}
            program={session.program} args={session.args} embedded
            visible={open && session.id === active?.id}
            canRestart={session.cwd === root}
            pendingCommand={session.cwd === root && !session.program ? pendingCommand : null}
            onConsumedCommand={onConsumedCommand}
          />
        </div>
      ))}
    </aside>
  );
}

function WorkbenchShell({
  update,
}: {
  update: ReturnType<typeof useAppUpdate>;
}) {
  const { uiMode, leftSidebarOpen, terminalOpen, agentSidebarWidth } = useWorkbenchState(useShallow((state) => ({
    uiMode: state.uiMode,
    leftSidebarOpen: state.leftSidebarOpen,
    terminalOpen: state.terminalOpen,
    agentSidebarWidth: state.agentSidebarWidth,
  })));
  const compact = useMediaQuery(COMPACT_TERMINAL_QUERY);
  const compactTerminal = terminalOpen && Boolean(compact);
  const classic = uiMode === "classic";
  const restart = update.pendingVersion ? () => void update.restart() : undefined;

  if (classic) {
    return (
      <div className="workspace-shell" data-terminal-open={terminalOpen}>
        <WorkbenchTitlebar onOpenPalette={openCommandPalette} onRestartToUpdate={restart} />
        <div className="workspace-body">
          <ActivityRail />
          <WorkbenchSidebar hidden={compactTerminal} />
          <main className="workbench">
            <WorkbenchDock />
            <Composer />
          </main>
          <WorkspaceTerminalPanel />
        </div>
        <WorkbenchStatus version={update.version} />
      </div>
    );
  }

  return (
    <div
      className="agent-shell"
      data-terminal-open={terminalOpen}
      style={{ "--agent-rail-width": `${agentSidebarWidth}px` } as CSSProperties}
    >
      <div className="agent-main-column">
        <AgentTitlebar sidebarVisible={leftSidebarOpen && !compactTerminal} onOpenPalette={openCommandPalette} onRestartToUpdate={restart} />
        <div className="agent-body">
          {leftSidebarOpen && <AgentSidebar hidden={compactTerminal} />}
          <AgentWorkspace><UnifiedComposer /></AgentWorkspace>
        </div>
      </div>
      <RightInspector />
    </div>
  );
}

export function App() {
  const [workbench] = useState(createWorkbench);
  const [quickOpen, setQuickOpen] = useState(false);
  const { resolved: colorScheme } = useColorScheme();
  const update = useAppUpdate(workbench.store, workbench.retryConnection);
  const shortcutControls = useMemo(() => ({
    togglePalette: toggleCommandPalette,
    openQuickOpen: () => setQuickOpen(true),
    openShortcuts: () => workbench.openShortcuts(),
  }), [workbench]);

  useProtectEditorDrafts(workbench.readEditorDrafts);
  useWorkbenchShortcuts(workbench, shortcutControls);

  return (
    <MantineProvider theme={uyaTheme} cssVariablesResolver={uyaCssVariablesResolver} forceColorScheme={colorScheme}>
      <WorkbenchContext.Provider value={workbench}>
        <WorkbenchConnection />
        <StudioHost />
        <WorkbenchShell update={update} />
        <WorkbenchDialogs />
        <HandoffHost />
        <QuickOpenHost opened={quickOpen} onClose={() => setQuickOpen(false)} />
        <CommandPalette
          onOpenQuickOpen={() => setQuickOpen(true)}
          onCheckForUpdates={update.enabled ? update.checkForUpdates : undefined}
        />
        <AppUpdateDialog update={update} />
        <WorkbenchToasts />
        <WindowCloseGuard installing={update.installing} />
      </WorkbenchContext.Provider>
    </MantineProvider>
  );
}
