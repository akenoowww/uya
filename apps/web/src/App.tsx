import { useCallback, useEffect, useMemo, useState } from "react";
import { ActionIcon, Group, MantineProvider, Text } from "@mantine/core";
import { TerminalWindow, X } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { AppUpdateDialog, useAppUpdate } from "./AppUpdate";
import { AgentSidebar } from "./components/AgentSidebar";
import { AgentTitlebar } from "./components/AgentTitlebar";
import { AgentWorkspace } from "./components/AgentWorkspace";
import { CommandPalette, openCommandPalette, toggleCommandPalette } from "./components/CommandPalette";
import { QuickOpenModal } from "./components/QuickOpenModal";
import { RightInspector } from "./components/RightInspector";
import { UnifiedComposer } from "./components/UnifiedComposer";
import { Composer } from "./Composer";
import { useProtectEditorDrafts } from "./editorDrafts";
import { uyaCssVariablesResolver, uyaTheme } from "./mantineTheme";
import { useWorkbenchShortcuts } from "./shortcuts";
import { TerminalPanel } from "./TerminalPanel";
import { useColorScheme } from "./theme";
import { ActivityRail, WorkbenchDialogs, WorkbenchSidebar, WorkbenchStatus, WorkbenchTitlebar } from "./WorkbenchChrome";
import { WorkbenchConnection } from "./WorkbenchConnection";
import { WorkbenchDock } from "./WorkbenchDock";
import { createWorkbench } from "./workbench";
import { COMPACT_INSPECTOR_QUERY } from "./workbenchStore";
import { WorkbenchContext, useWorkbench, useWorkbenchState } from "./workbenchContext";

function QuickOpenHost({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { openFileInApp } = useWorkbench();
  const root = useWorkbenchState((state) => state.workspace?.path ?? null);
  const rpc = useWorkbenchState((state) => state.bridge?.rpc);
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

function AgentTerminalDrawer() {
  const { store, toggleTerminalDrawer } = useWorkbench();
  const { bridge, root, pendingCommand } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    root: state.workspace?.path ?? null,
    pendingCommand: state.pendingTerminalCommand,
  })));
  const onConsumedCommand = useCallback(() => {
    store.setState({ pendingTerminalCommand: null });
  }, [store]);

  return (
    <div className="agent-terminal-drawer">
      <div className="agent-terminal-head">
        <Group gap={6} wrap="nowrap">
          <TerminalWindow size={13} color="var(--muted)" />
          <Text size="11px" fw={550} c="dimmed">Терминал</Text>
        </Group>
        <ActionIcon size="xs" variant="subtle" color="gray" aria-label="Скрыть терминал" onClick={toggleTerminalDrawer}>
          <X size={13} />
        </ActionIcon>
      </div>
      <div className="agent-terminal-body">
        <TerminalPanel
          key={root ?? "shell"}
          bridge={bridge}
          cwd={root}
          title="Shell"
          embedded
          autoStart
          pendingCommand={pendingCommand}
          onConsumedCommand={onConsumedCommand}
        />
      </div>
    </div>
  );
}

function WorkbenchShell({
  update,
}: {
  update: ReturnType<typeof useAppUpdate>;
}) {
  const { uiMode, leftSidebarOpen, rightPanelOpen, terminalOpen } = useWorkbenchState(useShallow((state) => ({
    uiMode: state.uiMode,
    leftSidebarOpen: state.leftSidebarOpen,
    rightPanelOpen: state.rightPanelOpen,
    terminalOpen: state.terminalOpen,
  })));

  if (uiMode === "classic") {
    return (
      <div className="workspace-shell">
        <WorkbenchTitlebar
          onOpenPalette={openCommandPalette}
          onRestartToUpdate={update.pendingVersion ? () => void update.restart() : undefined}
        />
        <div className="workspace-body">
          <ActivityRail />
          <WorkbenchSidebar />
          <main className="workbench">
            <WorkbenchDock />
            <Composer />
          </main>
        </div>
        <WorkbenchStatus version={update.version} />
      </div>
    );
  }

  return (
    <div className="agent-shell">
      <AgentTitlebar
        onOpenPalette={openCommandPalette}
        onRestartToUpdate={update.pendingVersion ? () => void update.restart() : undefined}
      />
      <div className="agent-body">
        {leftSidebarOpen && <AgentSidebar />}
        <main className="agent-main">
          <AgentWorkspace />
          {terminalOpen && <AgentTerminalDrawer />}
          <UnifiedComposer />
        </main>
        {rightPanelOpen && <RightInspector />}
      </div>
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
  useEffect(() => {
    const media = window.matchMedia(COMPACT_INSPECTOR_QUERY);
    const adjustInspector = (event: MediaQueryListEvent) => {
      const state = workbench.store.getState();
      if (state.rightPanelPreference === undefined && state.rightPanelView === "overview") {
        workbench.store.setState({ rightPanelOpen: !event.matches });
      }
    };
    media.addEventListener("change", adjustInspector);
    return () => media.removeEventListener("change", adjustInspector);
  }, [workbench]);

  return (
    <MantineProvider theme={uyaTheme} cssVariablesResolver={uyaCssVariablesResolver} forceColorScheme={colorScheme}>
      <WorkbenchContext.Provider value={workbench}>
        <WorkbenchConnection />
        <WorkbenchShell update={update} />
        <WorkbenchDialogs />
        <QuickOpenHost opened={quickOpen} onClose={() => setQuickOpen(false)} />
        <CommandPalette
          onOpenQuickOpen={() => setQuickOpen(true)}
          onCheckForUpdates={update.enabled ? update.checkForUpdates : undefined}
        />
        <AppUpdateDialog update={update} />
      </WorkbenchContext.Provider>
    </MantineProvider>
  );
}
