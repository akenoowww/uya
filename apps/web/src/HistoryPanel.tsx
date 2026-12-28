import { useEffect, useMemo, useState } from "react";
import {
  ActionIcon, Button, Group, Loader, Paper, ScrollArea, SegmentedControl, Stack, Text, TextInput, UnstyledButton,
} from "@mantine/core";
import { Check, Copy, GitFork, MagnifyingGlass, Trash } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { useConversationCopy } from "./conversationMarkdown";
import { ProviderIcon } from "./components/ProviderIcon";
import { RunStatus } from "./RunPane";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { isSubagentConversation, shortModelName, workspaceLabel } from "./workbenchStore";

function formatTurnCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} ход`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} хода`;
  return `${count} ходов`;
}

export function HistoryPanel() {
  const { core, confirmAction, openHistory, resumeConversation, forkConversationToSplit, confirmDeleteConversation } = useWorkbench();
  const clipboard = useConversationCopy();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [view, setView] = useState<"threads" | "runs">("threads");
  const [scope, setScope] = useState<"all" | "project">("all");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const { history, allConversations, providers, workspace, bridge } = useWorkbenchState(useShallow((state) => ({
    history: state.history,
    allConversations: state.conversations,
    providers: state.providers,
    workspace: state.workspace,
    bridge: state.bridge,
  })));
  const conversations = useMemo(
    () => allConversations.filter((conv) => !isSubagentConversation(conv)),
    [allConversations],
  );

  useEffect(() => {
    if (!clipboard.status) setCopiedId(null);
  }, [clipboard.status]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void core.setHistoryFilter({
        query: filter.trim() || undefined,
        workspacePath: scope === "project" ? (workspace?.path ?? null) : undefined,
      }).finally(() => {
        if (active) setLoading(false);
      });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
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
            {scope === "project" ? "Этот проект" : "Все проекты"}
          </Button>
        )}
      </header>
      <Stack gap={6} p={8} style={{ borderBottom: "1px solid var(--uya-border-subtle)" }}>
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
          {(!bridge || loading) && (
            <Group gap={6} justify="center" py="xs" role="status">
              <Loader size={12} />
              <Text size="xs" c="dimmed">Загрузка…</Text>
            </Group>
          )}
          {view === "threads" ? (
            conversations.length ? conversations.map((conv) => {
              const rowKey = `${conv.workspacePath ?? ""}:${conv.id}`;
              const isCopied = copiedId === rowKey && clipboard.status === "Чат скопирован в Markdown";
              const provider = conv.providerName ?? providers.find((entry) => entry.id === conv.providerId)?.name ?? conv.providerId;
              const currentRoot = workspace?.path ?? null;
              const sameWorkspace = conv.workspacePath === currentRoot;
              const otherWorkspaceHint = !sameWorkspace
                ? conv.workspacePath
                  ? `Откройте проект «${workspaceLabel(conv.workspacePath)}» для доступа к чату`
                  : "Закройте проект для доступа к чату"
                : undefined;
              return (
                <Paper
                  key={rowKey}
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
                        <Text size="xs" c="var(--uya-accent-text)" truncate="end">
                          {provider}{conv.model ? ` · ${shortModelName(conv.model)}` : ""}
                        </Text>
                      </Group>
                      <Group justify="space-between" gap={6} mt={4} wrap="nowrap">
                        <Text fz="var(--uya-text-2xs)" c="dimmed" truncate="end">
                          {formatTurnCountRu(conv.turnCount)}
                          {!sameWorkspace && conv.workspacePath ? ` · ${workspaceLabel(conv.workspacePath)}` : ""}
                        </Text>
                        <Text fz="var(--uya-text-2xs)" c="dimmed">
                          {new Date(conv.lastRunAt).toLocaleDateString("ru", { month: "short", day: "numeric" })}
                        </Text>
                      </Group>
                    </UnstyledButton>
                    <Stack gap={2} className="history-item-actions">
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="gray"
                        disabled={!sameWorkspace}
                        aria-label="Создать ветку в новой панели"
                        title={otherWorkspaceHint ?? "Создать ветку в новой панели"}
                        onClick={() => void forkConversationToSplit(conv.id, conv.workspacePath)}
                      >
                        <GitFork size={12} />
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color={isCopied ? "teal" : "gray"}
                        disabled={!sameWorkspace || clipboard.busy}
                        aria-label={isCopied ? "Скопировано" : "Скопировать чат в Markdown"}
                        title={isCopied ? "Скопировано" : (otherWorkspaceHint ?? "Скопировать чат в Markdown")}
                        onClick={() => {
                          setCopiedId(rowKey);
                          void clipboard.copy(conv);
                        }}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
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
            }) : !loading && bridge ? (
              <Text size="xs" c="dimmed" ta="center" py="lg">
                {filter.trim() ? "Подходящих чатов не найдено." : "История пока пуста."}
              </Text>
            ) : null
          ) : (
            history.length ? history.map((run) => {
              const provider = run.providerName ?? providers.find((entry) => entry.id === run.providerId)?.name ?? run.providerId;
              return (
                <Paper key={run.id} p={8} withBorder bg="var(--uya-bg-sidebar)" className="history-card">
                  <Group align="flex-start" gap={6} wrap="nowrap">
                    <UnstyledButton style={{ flex: 1, minWidth: 0 }} onClick={() => void openHistory(run.id)} title="Открыть">
                      <Text size="xs" fw={520} truncate="end">{run.prompt}</Text>
                      <Group gap={5} mt={4} wrap="nowrap">
                        <ProviderIcon providerId={run.providerId} size={11} framed={false} />
                        <Text size="xs" c="var(--uya-accent-text)" truncate="end">
                          {provider}{run.model ? ` · ${shortModelName(run.model)}` : ""}
                        </Text>
                      </Group>
                      <Group justify="space-between" gap={6} mt={4} wrap="nowrap">
                        <RunStatus run={run} />
                        <Text fz="var(--uya-text-2xs)" c="dimmed">
                          {new Date(run.startedAt).toLocaleDateString("ru", { month: "short", day: "numeric" })}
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
                      onClick={() => confirmAction({
                        title: "Удалить запуск?",
                        description: "Запрос и ответ исчезнут из истории. Изменённые файлы сохранятся.",
                        confirmLabel: "Удалить запуск",
                        cancelLabel: "Отмена",
                        confirmColor: "red",
                        destructive: true,
                        onConfirm: () => { void core.deleteRun(run.id); },
                      })}
                    >
                      <Trash size={12} />
                    </ActionIcon>
                  </Group>
                </Paper>
              );
            }) : !loading && bridge ? (
              <Text size="xs" c="dimmed" ta="center" py="lg">
                {filter.trim() ? "Подходящих запусков не найдено." : "История пока пуста."}
              </Text>
            ) : null
          )}
        </Stack>
      </ScrollArea>
    </section>
  );
}
