import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionIcon, Button, Group, Loader, Paper, ScrollArea, SegmentedControl, Stack, Text, TextInput, UnstyledButton,
} from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import { Check, Copy, GitFork, MagnifyingGlass, Trash } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { extractRunReplyText } from "./components/JudgeModal";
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
  const { core, confirmAction, openHistory, resumeConversation, forkConversationToSplit } = useWorkbench();
  const clipboard = useClipboard({ timeout: 1500 });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  function markCopied(rowKey: string) {
    setCopiedId(rowKey);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId(null);
      copyTimerRef.current = null;
    }, 1500);
  }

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

  async function exportThreadMarkdown(id: string, workspacePath: string | null, rowKey: string) {
    if (!bridge) return;
    try {
      const rows = await bridge.rpc("runs.conversation", { id, workspacePath });
      const md = rows.map((detail) => {
        const provider = detail.run.providerName ?? detail.run.providerId;
        const reply = extractRunReplyText(detail);
        return `## Пользователь\n\n${detail.run.prompt}\n\n## ${provider}${detail.run.model ? ` (${detail.run.model})` : ""}\n\n${reply}`;
      }).join("\n\n---\n\n");
      clipboard.copy(md);
      markCopied(rowKey);
    } catch {
      // Ignore export errors cleanly.
    }
  }

  return (
    <section className="tool-pane" aria-label="История и беседы">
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
            { value: "threads", label: "Беседы" },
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
              const isCopied = copiedId === rowKey;
              const provider = conv.providerName ?? providers.find((entry) => entry.id === conv.providerId)?.name ?? conv.providerId;
              const currentRoot = workspace?.path ?? null;
              const sameWorkspace = conv.workspacePath === currentRoot;
              const otherWorkspaceHint = !sameWorkspace
                ? `Откройте ${conv.workspacePath ? workspaceLabel(conv.workspacePath) : "режим без проекта"}, чтобы открыть эту беседу`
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
                      title={otherWorkspaceHint ?? "Открыть"}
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
                        title={otherWorkspaceHint ?? "Создать ветку"}
                        onClick={() => void forkConversationToSplit(conv.id, conv.workspacePath)}
                      >
                        <GitFork size={12} />
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color={isCopied ? "teal" : "gray"}
                        disabled={!sameWorkspace}
                        aria-label={isCopied ? "Скопировано" : "Копировать беседу в Markdown"}
                        title={isCopied ? "Скопировано" : (otherWorkspaceHint ?? "Копировать")}
                        onClick={() => void exportThreadMarkdown(conv.id, conv.workspacePath, rowKey)}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      </ActionIcon>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="red"
                        disabled={!sameWorkspace}
                        aria-label="Удалить беседу"
                        title={otherWorkspaceHint ?? "Удалить"}
                        onClick={() => confirmAction({
                          title: "Удалить чат?",
                          description: `Чат «${conv.title}» и вся его история будут удалены безвозвратно.`,
                          confirmLabel: "Удалить",
                          cancelLabel: "Отмена",
                          confirmColor: "red",
                          onConfirm: () => { void core.deleteConversation(conv.id, conv.workspacePath); },
                        })}
                      >
                        <Trash size={12} />
                      </ActionIcon>
                    </Stack>
                  </Group>
                </Paper>
              );
            }) : !loading && bridge ? (
              <Text size="xs" c="dimmed" ta="center" py="lg">
                {filter.trim() ? "Подходящих бесед не найдено." : "История пока пуста."}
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
                      title="Удалить"
                      onClick={() => confirmAction({
                        title: "Удалить запуск?",
                        description: "Этот запуск будет безвозвратно удалён из истории.",
                        confirmLabel: "Удалить",
                        cancelLabel: "Отмена",
                        confirmColor: "red",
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
