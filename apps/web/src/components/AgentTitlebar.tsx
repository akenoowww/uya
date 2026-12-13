import {
  ActionIcon, Box, Button, Group, Kbd, Menu, Text,
} from "@mantine/core";
import {
  CaretDown, CaretRight, ChatCircle, Check, Command, FolderOpen, FolderSimple, GitBranch, SidebarSimple, TerminalWindow,
} from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { HintTooltip } from "./Tooltip";
import { formatShortcut, isMac } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { StudioTrigger } from "../studio/StudioTrigger";
import { UyaBrandMark } from "./ProviderIcon";
import { BrowserGuide } from "./BrowserDraft";
import { browserOnly } from "../bridge";
import { conversationKey, draftTitle, workspaceLabel } from "../workbenchStore";
import { VerifyButton } from "./VerifyButton";
import { ThreadFindButton } from "./ThreadFind";

export function AgentTitlebar({
  sidebarVisible,
  onOpenPalette,
  onRestartToUpdate,
}: {
  sidebarVisible: boolean;
  onOpenPalette: () => void;
  onRestartToUpdate?: () => void;
}) {
  const { pickProject, closeProject, toggleLeftSidebar, toggleRightPanel, toggleTerminalDrawer } = useWorkbench();
  const {
    workspace, recentWorkspaces, blocked, sidePaneOpen,
    threadTitle, gitBranch, gitChangeCount, activePanel, hasMessages,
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
      recentWorkspaces: state.recentWorkspaces,
      blocked: !state.bridge || state.choosingProject || state.submitting,
      sidePaneOpen: state.rightPanelOpen || state.terminalOpen,
      threadTitle: browserOnly ? draftTitle(state.composer) : trimmed || (state.workMode === "race" ? "Сравнение моделей" : "Новый чат"),
      hasMessages: !!firstRun || (state.workMode === "race" && (!!raceFirst || state.activeArena?.status === "active")),
      gitChangeCount: state.gitChangeCount,
      gitBranch: state.gitBranch,
      activePanel: state.terminalOpen ? "terminal" : state.rightPanelOpen ? state.rightPanelView : null,
    };
  }));

  const otherRecents = recentWorkspaces.filter((path) => path !== workspace?.path);

  return (
    <Box
      component="header"
      className={`agent-titlebar${isMac && isTauri() ? " agent-titlebar-mac" : ""}`}
      data-sidebar-open={sidebarVisible}
      data-tauri-drag-region="deep"
    >
      <Group className="agent-titlebar-rail" gap={4} wrap="nowrap">
        {sidebarVisible && <span className="agent-wordmark"><UyaBrandMark size={29} />Uya</span>}
        <HintTooltip label="Боковая панель" shortcut={formatShortcut("toggle-explorer")}>
          <ActionIcon
            variant="subtle"
            color="gray"
            className="quiet-icon-btn"
            data-active={sidebarVisible || undefined}
            size={28}
            aria-label="Переключить боковую панель"
            aria-pressed={sidebarVisible}
            onClick={toggleLeftSidebar}
          >
            <SidebarSimple size={18} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
      </Group>
      <div className="agent-titlebar-context">
        {!browserOnly && <>
        <Menu position="bottom-start" width={280}>
          <Menu.Target>
            <HintTooltip label={workspace?.path ?? "Выбрать проект"} shortcut={formatShortcut("open-project")}>
              <Button
                className="agent-project-trigger"
                variant="subtle" color="gray" size="compact-sm"
                disabled={blocked}
                leftSection={<FolderOpen size={16} />}
                rightSection={<CaretDown size={11} />}
              >
                <Text component="span" size="sm" truncate="end">
                  {workspace?.name ?? "Выбрать проект"}
                </Text>
              </Button>
            </HintTooltip>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              leftSection={<ChatCircle size={13} />}
              rightSection={!workspace ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
              onClick={() => void closeProject()}
            >
              Без проекта
            </Menu.Item>
            <Menu.Item
              leftSection={<FolderOpen size={13} weight="duotone" />}
              rightSection={<Kbd>{formatShortcut("open-project")}</Kbd>}
              onClick={() => void pickProject()}
            >
              Открыть папку…
            </Menu.Item>
            {otherRecents.length > 0 && (
              <>
                <Menu.Divider />
                <Menu.Label>Недавние проекты</Menu.Label>
                {otherRecents.map((path) => (
                  <Menu.Item
                    key={path}
                    leftSection={<FolderOpen size={12} />}
                    onClick={() => void pickProject(false, path)}
                    title={path}
                  >
                    <Text size="xs" truncate="end">{workspaceLabel(path)}</Text>
                  </Menu.Item>
                ))}
              </>
            )}
          </Menu.Dropdown>
        </Menu>

        <CaretRight className="agent-context-separator" size={12} aria-hidden="true" />
        </>}

        <Text className="agent-thread-title" size="sm" fw={550} truncate="end" title={threadTitle}>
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
          <button className="agent-command-trigger" type="button" aria-label="Палитра команд"
            onClick={onOpenPalette}>
            <Command size={16} aria-hidden="true" /><span>Команды</span><kbd>{formatShortcut("palette")}</kbd>
          </button>
        </HintTooltip>
        {browserOnly ? <BrowserGuide /> : <StudioTrigger />}
        {workspace && <VerifyButton key={workspace.path} compact />}

        {workspace && !browserOnly && (
          <div className="project-tools">
            {gitBranch && (
              <HintTooltip label={`Git · ${gitBranch} · изменений ${gitChangeCount}`} shortcut={formatShortcut("toggle-git")}>
                <button type="button" className="project-branch" onClick={() => toggleRightPanel("git")}
                  aria-label={`Открыть Git, ветка ${gitBranch}, изменений ${gitChangeCount}`}
                  aria-pressed={activePanel === "git"}>
                  <GitBranch size={16} aria-hidden />
                  <span dir="auto">{gitBranch}</span>
                  {gitChangeCount > 0 && <b>{gitChangeCount}</b>}
                </button>
              </HintTooltip>
            )}
            <HintTooltip label="Файлы проекта" shortcut={formatShortcut("project-files")}>
              <ActionIcon size={28} className="quiet-icon-btn" color="gray" variant="subtle"
                aria-label="Файлы проекта" aria-pressed={activePanel === "files"} onClick={() => toggleRightPanel("files")}>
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

            <HintTooltip label={gitChangeCount > 0 ? `Детали · изменений ${gitChangeCount}` : "Детали проекта"} shortcut={formatShortcut("new-split")}>
              <ActionIcon
                variant="subtle"
                color="gray"
                className="quiet-icon-btn"
                size={28}
                aria-label="Детали проекта"
                aria-pressed={false}
                onClick={() => toggleRightPanel()}
              >
                <SidebarSimple size={18} weight="regular"
                  style={{ transform: "scaleX(-1)" }} aria-hidden="true" />
              </ActionIcon>
            </HintTooltip>
          </>
        )}
      </Group>
    </Box>
  );
}
