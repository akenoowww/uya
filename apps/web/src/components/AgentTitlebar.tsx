import { useEffect, useState } from "react";
import {
  ActionIcon, Badge, Box, Button, Group, Kbd, Loader, Menu, Popover, ScrollArea,
  Stack, Text, TextInput,
} from "@mantine/core";
import {
  Bug, CaretDown, ChatCircle, Check, CheckCircle, FolderOpen, MagnifyingGlass, Play, SidebarSimple,
  Stop, TerminalWindow, XCircle,
} from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { HintTooltip } from "./Tooltip";
import { formatShortcut, isMac } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { conversationKey, formatDurationCompact, workspaceLabel } from "../workbenchStore";

function QuietVerifyTrigger() {
  const { core, sendVerifyFailureToAgent } = useWorkbench();
  const { workspace, verifyPresets, activeVerify } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    verifyPresets: state.verifyPresets,
    activeVerify: state.activeVerify,
  })));
  const [opened, setOpened] = useState(false);
  const [command, setCommand] = useState("");

  useEffect(() => {
    if (!command && verifyPresets.length > 0) setCommand(verifyPresets[0].command);
  }, [command, verifyPresets]);

  if (!workspace) return null;

  const status = activeVerify?.status;
  const elapsed = activeVerify?.finishedAt ? activeVerify.finishedAt - activeVerify.startedAt : undefined;
  const icon = status === "running"
    ? <Loader size={12} />
    : status === "passed"
      ? <CheckCircle size={14} weight="fill" color="var(--uya-positive)" />
      : status === "failed"
        ? <XCircle size={14} weight="fill" color="var(--uya-danger)" />
        : <Play size={13} weight="regular" />;

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" width={380} shadow="lg" withinPortal>
      <Popover.Target>
        <HintTooltip label="Проверить проект (тесты / сборка)">
          <ActionIcon
            variant={status === "failed" || status === "running" ? "light" : "subtle"}
            color={status === "passed" ? "teal" : status === "failed" ? "red" : status === "running" ? "brand" : "gray"}
            size={28}
            aria-label="Проверить проект"
            onClick={() => setOpened((v) => !v)}
          >
            {icon}
          </ActionIcon>
        </HintTooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={8}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" fw={600}>Проверка проекта</Text>
            {activeVerify && (
              <Badge
                size="xs"
                variant="light"
                color={status === "passed" ? "teal" : status === "failed" ? "red" : "brand"}
              >
                {activeVerify.status}{elapsed ? ` · ${formatDurationCompact(elapsed)}` : ""}
              </Badge>
            )}
          </Group>
          {verifyPresets.length > 0 && (
            <Group gap={4} wrap="wrap">
              {verifyPresets.slice(0, 6).map((preset) => (
                <Button
                  key={preset.id}
                  size="compact-xs"
                  variant={command === preset.command ? "light" : "default"}
                  color={command === preset.command ? "brand" : "gray"}
                  onClick={() => {
                    setCommand(preset.command);
                    void core.startVerify(preset.command);
                  }}
                >
                  {preset.label}
                </Button>
              ))}
            </Group>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (command.trim()) void core.startVerify(command.trim());
            }}
          >
            <Group gap={6} wrap="nowrap">
              <TextInput
                size="xs"
                style={{ flex: 1 }}
                placeholder="bun test, npm run build, cargo check"
                value={command}
                onChange={(event) => setCommand(event.currentTarget.value)}
              />
              {status === "running" ? (
                <Button size="xs" color="red" variant="light" leftSection={<Stop size={12} weight="fill" />} onClick={() => void core.cancelVerify()}>
                  Стоп
                </Button>
              ) : (
                <Button type="submit" size="xs" color="ink" disabled={!command.trim()} leftSection={<Play size={12} weight="fill" />}>
                  Запуск
                </Button>
              )}
            </Group>
          </form>
          {activeVerify && (
            <>
              <ScrollArea.Autosize mah={200} type="auto">
                <pre className="verify-output">
                  {activeVerify.output || (activeVerify.status === "running" ? "Выполняется…" : "(нет вывода)")}
                </pre>
              </ScrollArea.Autosize>
              {activeVerify.status === "failed" && (
                <Group justify="flex-end">
                  <Button
                    size="compact-xs"
                    variant="light"
                    color="brand"
                    leftSection={<Bug size={12} weight="duotone" />}
                    onClick={() => {
                      sendVerifyFailureToAgent();
                      setOpened(false);
                    }}
                  >
                    Отправить ошибку команде
                  </Button>
                </Group>
              )}
            </>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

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
    workspace, recentWorkspaces, blocked, rightPanelOpen, terminalOpen,
    threadTitle, gitChangeCount,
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
      rightPanelOpen: state.rightPanelOpen && !state.terminalOpen,
      terminalOpen: state.terminalOpen,
      threadTitle: trimmed || (state.workMode === "race" ? "Сравнение моделей" : "Новый чат"),
      gitChangeCount: state.gitChangeCount,
    };
  }));

  const otherRecents = recentWorkspaces.filter((path) => path !== workspace?.path);

  return (
    <Box
      component="header"
      className={`agent-titlebar${isMac && isTauri() ? " agent-titlebar-mac" : ""}`}
      data-sidebar-open={sidebarVisible}
      data-tauri-drag-region
    >
      <Group className="agent-titlebar-rail" gap={4} wrap="nowrap" data-tauri-drag-region>
        <HintTooltip label="Боковая панель" shortcut={formatShortcut("toggle-explorer")}>
          <ActionIcon
            variant={sidebarVisible ? "light" : "subtle"}
            color={sidebarVisible ? "ink" : "gray"}
            size={28}
            aria-label="Переключить боковую панель"
            aria-pressed={sidebarVisible}
            onClick={toggleLeftSidebar}
          >
            <SidebarSimple size={17} weight={sidebarVisible ? "fill" : "regular"} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
        <HintTooltip label="Команды" shortcut={formatShortcut("palette")}>
          <ActionIcon variant="subtle" color="gray" size={28} aria-label="Команды" onClick={onOpenPalette}>
            <MagnifyingGlass size={17} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
      </Group>
      <div className="agent-titlebar-context" data-tauri-drag-region>
        <Menu position="bottom-start" width={280}>
          <Menu.Target>
            <Button
              className="agent-project-trigger"
              variant="subtle" color="gray" size="compact-sm"
              leftSection={<FolderOpen size={15} aria-hidden="true" />}
              rightSection={<CaretDown size={10} aria-hidden="true" />}
              disabled={blocked}
              title={workspace?.path ?? "Выбрать проект"}
            >
              <Text component="span" size="sm" truncate="end">
                {workspace?.name ?? "Без проекта"}
              </Text>
            </Button>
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

        <span className="agent-context-separator" aria-hidden="true">/</span>

        <Text className="agent-thread-title" size="sm" fw={550} truncate="end" title={threadTitle} data-tauri-drag-region>
          {threadTitle}
        </Text>
      </div>

      <Group className="agent-titlebar-actions" gap={4} wrap="nowrap" role="group" aria-label="Инструменты рабочей области">
        {onRestartToUpdate && (
          <Button color="ink" size="compact-xs" onClick={onRestartToUpdate}>
            Обновить Uya
          </Button>
        )}
        <QuietVerifyTrigger />

        <HintTooltip label="Терминал" shortcut={formatShortcut("open-terminal")}>
          <ActionIcon
            variant={terminalOpen ? "light" : "subtle"}
            color={terminalOpen ? "ink" : "gray"}
            size={28}
            aria-label="Терминал"
            aria-pressed={terminalOpen}
            onClick={toggleTerminalDrawer}
          >
            <TerminalWindow size={17} weight={terminalOpen ? "fill" : "regular"} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>

        <HintTooltip label={gitChangeCount > 0 ? `Детали и изменения (${gitChangeCount})` : "Панель деталей"} shortcut={formatShortcut("new-split")}>
          <ActionIcon
            variant={rightPanelOpen ? "light" : "subtle"}
            color={rightPanelOpen ? "ink" : "gray"}
            size={28}
            aria-label="Панель деталей"
            aria-pressed={rightPanelOpen}
            onClick={() => toggleRightPanel()}
          >
            <SidebarSimple size={17} weight={rightPanelOpen ? "fill" : "regular"}
              style={{ transform: "scaleX(-1)" }} aria-hidden="true" />
          </ActionIcon>
        </HintTooltip>
      </Group>
    </Box>
  );
}
