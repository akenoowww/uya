import { useEffect, useState } from "react";
import {
  ActionIcon, Button, Group, Paper, ScrollArea, SegmentedControl, Stack, Text, TextInput, UnstyledButton,
} from "@mantine/core";
import { useConversationCopy } from "./conversationMarkdown";
import { Copy, GitFork, MagnifyingGlass, Trash } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { ProviderIcon } from "./components/ProviderIcon";
import { RunStatus } from "./RunPane";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { isSubagentConversation, shortModelName, workspaceLabel } from "./workbenchStore";

export function HistoryPanel() {
  const { core, openHistory, resumeConversation, forkConversationToSplit, confirmDeleteConversation, projectConfirm } = useWorkbench();
  const clipboard = useConversationCopy();
  const [view, setView] = useState<"threads" | "runs">("threads");
  const [scope, setScope] = useState<"all" | "project">("all");
  const [filter, setFilter] = useState("");
  const { history, threads, providers, workspace, bridge } = useWorkbenchState(useShallow((state) => ({
    history: state.history,
    threads: state.conversations,
    providers: state.providers,
    workspace: state.workspace,
    bridge: state.bridge,
  })));

  const conversations = threads.filter((conv) => !isSubagentConversation(conv));

  useEffect(() => {
    if (!bridge) return;
    const timer = setTimeout(() => {
      void core.setHistoryFilter({
        query: filter.trim() || undefined,
        workspacePath: scope === "project" ? (workspace?.path ?? null) : undefined,
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [bridge, core, filter, scope, workspace?.path]);

  return (
    <section className="tool-pane" aria-label="История чатов и запусков">
      <header className="tool-heading">
        <h2>История</h2>
        {workspace && (
          <Button
            size="compact-xs"
            variant={scope === "project" ? "light" : "subtle"}
            color={scope === "project" ? "brand" : "gray"}
            onClick={() => setScope((current) => current === "project" ? "all" : "project")}
          >
            {scope === "project" ? "Этот проект" : "Все"}
          </Button>
        )}
      </header>
      <Stack gap={6} p={8} style={{ borderBottom: "1px solid var(--line)" }}>
        <SegmentedControl
          fullWidth
          size="xs"
          value={view}
          onChange={(value) => setView(value as "threads" | "runs")}
          data={[
            { value: "threads", label: "Чаты" },
            { value: "runs", label: "Запуски" },
          ]}
        />
        <TextInput
          size="xs"
          placeholder="Поиск по запросам и ответам…"
          leftSection={<MagnifyingGlass size={13} />}
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          aria-label="Поиск по истории"
        />
        {clipboard.status && <Text size="xs" role="status">{clipboard.status}</Text>}
      </Stack>

      <ScrollArea className="tool-scroll" type="auto">
        <Stack gap={6} p={8}>
          {view === "threads" ? (
            conversations.length ? conversations.map((conv) => {
              const provider = conv.providerName ?? providers.find((entry) => entry.id === conv.providerId)?.name ?? conv.providerId;
              const currentRoot = workspace?.path ?? null;
              const sameWorkspace = conv.workspacePath === currentRoot;
              const otherWorkspaceHint = !sameWorkspace
                ? conv.workspacePath ? `Откройте проект «${workspaceLabel(conv.workspacePath)}» для доступа к чату` : "Закройте проект для доступа к чату"
                : undefined;
              return (
                <Paper
                  key={`${conv.workspacePath ?? ""}:${conv.id}`}
                  p={8}
                  withBorder
                  bg="var(--uya-bg-sidebar)"
                  className="history-card"
                >
                  <Group align="flex-start" gap={6} wrap="nowrap">
                    <UnstyledButton
                      style={{ flex: 1, minWidth: 0 }}
                      onClick={() => void resumeConversation(conv)}
                      title={otherWorkspaceHint ?? "Продолжить диалог в панели"}
                    >
                      <Text size="xs" fw={550} truncate="end">{conv.title}</Text>
                      <Group gap={5} mt={4} wrap="nowrap">
                        <ProviderIcon providerId={conv.providerId} size={11} framed={false} />
                        <Text size="11px" c="var(--uya-accent-text)" truncate="end">
                          {provider}{conv.model ? ` · ${shortModelName(conv.model)}` : ""}
                        </Text>
                      </Group>
                      <Group justify="space-between" gap={6} mt={4} wrap="nowrap">
                        <Text size="10px" c="dimmed" truncate="end">
                          Запросов — {conv.turnCount}
                          {!sameWorkspace && conv.workspacePath ? ` · ${workspaceLabel(conv.workspacePath)}` : ""}
                        </Text>
                        <Text size="10px" c="dimmed">
                          {new Date(conv.lastRunAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </Text>
                      </Group>
                    </UnstyledButton>
                    <Stack gap={2} className="history-item-actions">
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="brand"
                        disabled={!sameWorkspace}
                        aria-label="Создать ответвление в новой панели"
                        title={otherWorkspaceHint ?? "Создать ответвление в новой панели"}
                        onClick={() => void forkConversationToSplit(conv.id, conv.workspacePath)}
                      >
                        <GitFork size={12} />
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="gray"
                        disabled={!sameWorkspace || clipboard.busy}
                        aria-label="Скопировать чат в Markdown"
                        title={otherWorkspaceHint ?? "Скопировать чат в Markdown"}
                        onClick={() => void clipboard.copy(conv)}
                      >
                        <Copy size={12} />
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="red"
                        disabled={!sameWorkspace}
                        aria-label="Удалить чат"
                        title={otherWorkspaceHint ?? "Удалить чат"}
                        onClick={() => confirmDeleteConversation(conv)}
                      >
                        <Trash size={12} />
                      </ActionIcon>
                    </Stack>
                  </Group>
                </Paper>
              );
            }) : (
              <Text size="xs" c="dimmed" ta="center" py="lg">
                {filter.trim() ? "Чаты не найдены." : "Здесь появятся ваши чаты."}
              </Text>
            )
          ) : (
            history.length ? history.map((run) => {
              const provider = run.providerName ?? providers.find((entry) => entry.id === run.providerId)?.name ?? run.providerId;
              return (
                <Paper key={run.id} p={8} withBorder bg="var(--uya-bg-sidebar)" className="history-card">
                  <Group align="flex-start" gap={6} wrap="nowrap">
                    <UnstyledButton style={{ flex: 1, minWidth: 0 }} onClick={() => void openHistory(run.id)}>
                      <Text size="xs" fw={520} truncate="end">{run.prompt}</Text>
                      <Group gap={5} mt={4} wrap="nowrap">
                        <ProviderIcon providerId={run.providerId} size={11} framed={false} />
                        <Text size="11px" c="var(--uya-accent-text)" truncate="end">
                          {provider}{run.model ? ` · ${shortModelName(run.model)}` : ""}
                        </Text>
                      </Group>
                      <Group justify="space-between" gap={6} mt={4} wrap="nowrap">
                        <RunStatus run={run} />
                        <Text size="10px" c="dimmed">
                          {new Date(run.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </Text>
                      </Group>
                    </UnstyledButton>
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="red"
                      className="history-item-actions"
                      aria-label="Удалить запуск"
                      title="Удалить запуск"
                      disabled={run.status === "running"}
                      onClick={() => projectConfirm.current?.({
                        title: "Удалить запуск?",
                        description: "Запрос и ответ исчезнут из истории. Изменённые файлы сохранятся.",
                        confirmLabel: "Удалить запуск",
                        destructive: true,
                        onConfirm: () => { void core.deleteRun(run.id); },
                      })}
                    >
                      <Trash size={12} />
                    </ActionIcon>
                  </Group>
                </Paper>
              );
            }) : (
              <Text size="xs" c="dimmed" ta="center" py="lg">
                {filter.trim() ? "Запуски не найдены." : "Здесь появятся активные и завершённые запуски."}
              </Text>
            )
          )}
        </Stack>
      </ScrollArea>
    </section>
  );
}
