import { ActionIcon, Box, Button, Group, Indicator, Text } from "@mantine/core";
import { Command, SidebarSimple, TerminalWindow } from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";
import { HintTooltip } from "./Tooltip";
import { VerifyPopover } from "./VerifyPopover";
import { formatShortcut, isMac } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { StudioTrigger } from "../studio/StudioTrigger";
import { conversationKey } from "../workbenchStore";

export function AgentTitlebar({
  sidebarVisible,
  onOpenPalette,
  onRestartToUpdate,
}: {
  sidebarVisible: boolean;
  onOpenPalette: () => void;
  onRestartToUpdate?: () => void;
}) {
  const { toggleLeftSidebar, toggleRightPanel, toggleTerminalDrawer } = useWorkbench();
  const {
    sidePaneOpen, threadTitle, gitChangeCount,
  } = useWorkbenchState(useShallow((state) => {
    const root = state.workspace?.path ?? null;
    const convKey = conversationKey(root, state.activeConversationId);
    const runIds = state.paneRuns[convKey] ?? [];
    const firstRun = runIds.length ? state.details[runIds[0]]?.run : undefined;
    const matchedConv = state.allConversations.find(
      (item) => item.id === state.activeConversationId && item.workspacePath === root,
    );
    const raceFirst = state.raceRunIds.length ? state.details[state.raceRunIds[0]]?.run : undefined;
    const rawTitle = state.workMode === "race" && raceFirst
      ? raceFirst.prompt
      : matchedConv?.title ?? firstRun?.prompt ?? "";
    const trimmed = rawTitle.replace(/\s+/g, " ").trim();
    return {
      sidePaneOpen: state.rightPanelOpen || state.terminalOpen,
      threadTitle: trimmed || (state.workMode === "race" ? "Сравнение моделей" : "Новый чат"),
      gitChangeCount: state.gitChangeCount,
    };
  }));

  return (
    <Box
      component="header"
      className={`agent-titlebar${isMac && isTauri() ? " agent-titlebar-mac" : ""}`}
      data-sidebar-open={sidebarVisible}
      data-tauri-drag-region="deep"
    >
      <Group className="agent-titlebar-rail" gap={4} wrap="nowrap">
        <HintTooltip label="Проекты и чаты" shortcut={formatShortcut("toggle-explorer")}>
          <ActionIcon
            variant="subtle"
            color="gray"
            className="quiet-icon-btn"
            data-active={sidebarVisible || undefined}
            size={28}
            aria-label={sidebarVisible ? "Скрыть проекты и чаты" : "Проекты и чаты"}
            aria-pressed={sidebarVisible}
            onClick={toggleLeftSidebar}
          >
            <SidebarSimple size={16} weight="regular" aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
      </Group>
      <div className="agent-titlebar-context">
        <ProjectSwitcherMenu variant="agent" />

        <span className="agent-context-separator" aria-hidden="true">/</span>

        <Text className="agent-thread-title safe-truncate" size="sm" fw={600} truncate="end" title={threadTitle}>
          {threadTitle}
        </Text>
      </div>

      <Group className="agent-titlebar-actions" gap={4} wrap="nowrap" role="group" aria-label="Инструменты рабочей области">
        {onRestartToUpdate && (
          <Button color="ink" size="compact-xs" onClick={onRestartToUpdate}>
            Обновить Uya
          </Button>
        )}
        <HintTooltip label="Палитра команд" shortcut={formatShortcut("palette")}>
          <ActionIcon
            variant="subtle"
            color="gray"
            className="quiet-icon-btn"
            size={28}
            aria-label="Палитра команд"
            onClick={onOpenPalette}
          >
            <Command size={15} weight="regular" aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
        <StudioTrigger />
        <VerifyPopover variant="agent" />

        {!sidePaneOpen && (
          <>
            <HintTooltip label="Терминал" shortcut={formatShortcut("open-terminal")}>
              <ActionIcon
                variant="subtle"
                color="gray"
                className="quiet-icon-btn"
                size={28}
                aria-label="Терминал"
                aria-pressed={false}
                onClick={toggleTerminalDrawer}
              >
                <TerminalWindow size={16} weight="regular" aria-hidden="true" />
              </ActionIcon>
            </HintTooltip>

            <HintTooltip
              label={gitChangeCount > 0 ? `Инспектор проекта · ${gitChangeCount}` : "Инспектор проекта"}
              shortcut={formatShortcut("new-split")}
            >
              <Indicator disabled={gitChangeCount === 0} size={7} offset={5} color="brand">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  className="quiet-icon-btn"
                  size={28}
                  aria-label="Инспектор проекта"
                  aria-pressed={false}
                  onClick={() => toggleRightPanel()}
                >
                  <SidebarSimple size={16} weight="regular"
                    style={{ transform: "scaleX(-1)" }} aria-hidden="true" />
                </ActionIcon>
              </Indicator>
            </HintTooltip>
          </>
        )}
      </Group>
    </Box>
  );
}
