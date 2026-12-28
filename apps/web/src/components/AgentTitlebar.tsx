import { ActionIcon, Box, Button, Group, Indicator, Text } from "@mantine/core";
import { CaretRight, Command, FolderSimple, GitBranch, SidebarSimple, TerminalWindow } from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { browserOnly } from "../bridge";
import { formatShortcut, isMac } from "../shortcuts";
import { StudioTrigger } from "../studio/StudioTrigger";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { conversationKey, draftTitle } from "../workbenchStore";
import { BrowserGuide } from "./BrowserDraft";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";
import { UyaBrandMark } from "./ProviderIcon";
import { ThreadFindButton } from "./ThreadFind";
import { HintTooltip } from "./Tooltip";
import { VerifyPopover } from "./VerifyPopover";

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
    workspace, sidePaneOpen, threadTitle, gitBranch, gitChangeCount, activePanel, hasMessages,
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
      workspace: state.workspace,
      sidePaneOpen: state.rightPanelOpen || state.terminalOpen,
      threadTitle: browserOnly
        ? draftTitle(state.composer)
        : trimmed || (state.workMode === "race" ? "Сравнение моделей" : "Новый чат"),
      hasMessages: !!firstRun || (state.workMode === "race" && (!!raceFirst || state.activeArena?.status === "active")),
      gitChangeCount: state.gitChangeCount,
      gitBranch: state.gitBranch,
      activePanel: state.terminalOpen ? "terminal" : state.rightPanelOpen ? state.rightPanelView : null,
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
        {sidebarVisible && <span className="agent-wordmark"><UyaBrandMark size={29} />Uya</span>}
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
            <SidebarSimple size={18} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
      </Group>

      <div className="agent-titlebar-context">
        {!browserOnly && (
          <>
            <ProjectSwitcherMenu variant="agent" />
            <CaretRight className="agent-context-separator" size={12} aria-hidden="true" />
          </>
        )}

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
        {hasMessages && !browserOnly && <ThreadFindButton />}
        <HintTooltip label="Палитра команд" shortcut={formatShortcut("palette")}>
          <button
            className="agent-command-trigger"
            type="button"
            aria-label="Палитра команд"
            onClick={onOpenPalette}
          >
            <Command size={16} aria-hidden="true" />
            <span>Команды</span>
            <kbd>{formatShortcut("palette")}</kbd>
          </button>
        </HintTooltip>
        {browserOnly ? <BrowserGuide /> : <StudioTrigger />}
        {workspace && !browserOnly && <VerifyPopover key={workspace.path} variant="agent" />}

        {workspace && !browserOnly && (
          <div className="project-tools">
            {gitBranch && (
              <HintTooltip label={`Git · ${gitBranch} · изменений ${gitChangeCount}`} shortcut={formatShortcut("toggle-git")}>
                <button
                  type="button"
                  className="project-branch"
                  onClick={() => toggleRightPanel("git")}
                  aria-label={`Открыть Git, ветка ${gitBranch}, изменений ${gitChangeCount}`}
                  aria-pressed={activePanel === "git"}
                >
                  <GitBranch size={16} aria-hidden />
                  <span dir="auto">{gitBranch}</span>
                  {gitChangeCount > 0 && <b>{gitChangeCount}</b>}
                </button>
              </HintTooltip>
            )}
            <HintTooltip label="Файлы проекта" shortcut={formatShortcut("project-files")}>
              <ActionIcon
                size={28}
                className="quiet-icon-btn"
                color="gray"
                variant="subtle"
                aria-label="Файлы проекта"
                aria-pressed={activePanel === "files"}
                onClick={() => toggleRightPanel("files")}
              >
                <FolderSimple size={18} aria-hidden />
              </ActionIcon>
            </HintTooltip>
          </div>
        )}

        {!sidePaneOpen && !browserOnly && (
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
                <TerminalWindow size={18} aria-hidden="true" />
              </ActionIcon>
            </HintTooltip>

            <Indicator disabled={gitChangeCount === 0} size={7} offset={5} color="brand">
              <HintTooltip
                label={gitChangeCount > 0 ? `Инспектор проекта · ${gitChangeCount}` : "Инспектор проекта"}
                shortcut={formatShortcut("new-split")}
              >
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  className="quiet-icon-btn"
                  size={28}
                  aria-label="Инспектор проекта"
                  aria-pressed={false}
                  onClick={() => toggleRightPanel()}
                >
                  <SidebarSimple
                    size={18}
                    weight="regular"
                    style={{ transform: "scaleX(-1)" }}
                    aria-hidden="true"
                  />
                </ActionIcon>
              </HintTooltip>
            </Indicator>
          </>
        )}
      </Group>
    </Box>
  );
}
