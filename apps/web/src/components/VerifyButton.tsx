import { useState } from "react";
import { ActionIcon, Badge, Button, Group, Loader, Popover, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import { Bug, CheckCircle, Play, Stop, XCircle } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { formatDurationCompact } from "../workbenchStore";

const labels = { running: "Выполняется", passed: "Пройдена", failed: "Ошибка", cancelled: "Остановлена" };

export function VerifyButton({ compact = false }: { compact?: boolean }) {
  const { core, sendVerifyFailureToAgent } = useWorkbench();
  const { workspace, verifyPresets, activeVerify } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    verifyPresets: state.verifyPresets,
    activeVerify: state.activeVerify,
  })));
  const [opened, setOpened] = useState(false);
  const [custom, setCommand] = useState<string>();
  const command = custom ?? verifyPresets[0]?.command ?? "";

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
    <Popover opened={opened} onChange={setOpened} position="bottom-end" width="min(390px, 94vw)" shadow="lg" withinPortal>
      <Popover.Target>
        {compact ? (
          <ActionIcon
            variant={status === "failed" || status === "running" ? "light" : "subtle"}
            color={status === "passed" ? "teal" : status === "failed" ? "red" : status === "running" ? "brand" : "gray"}
            size={28}
            aria-label="Проверить проект"
            title={status ? `Проверка проекта · ${labels[status]}` : "Проверить проект"}
            onClick={() => setOpened((v) => !v)}
          >
            {icon}
          </ActionIcon>
        ) : (
          <Button size="compact-xs" variant="subtle" color="gray" leftSection={icon}
            onClick={() => setOpened((v) => !v)} aria-label="Проверить проект">
            {status ? labels[status] : "Проверить"}
          </Button>
        )}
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
                {labels[activeVerify.status]}{elapsed ? ` · ${formatDurationCompact(elapsed)}` : ""}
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
                  disabled={status === "running"}
                  title={preset.command}
                  onClick={() => setCommand(preset.command)}
                >
                  {preset.label}
                </Button>
              ))}
            </Group>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (status !== "running" && command.trim()) void core.startVerify(command.trim());
            }}
          >
            <Group gap={6} wrap="nowrap">
              <TextInput
                size="xs"
                style={{ flex: 1 }}
                aria-label="Команда проверки"
                disabled={status === "running"}
                placeholder="bun test, npm run build, cargo check"
                value={command}
                onChange={(event) => setCommand(event.currentTarget.value)}
              />
              {status === "running" ? (
                <Button size="xs" color="red" variant="light" leftSection={<Stop size={12} weight="fill" />} onClick={() => void core.cancelVerify()}>
                  Стоп
                </Button>
              ) : (
                <Button type="submit" size="xs" color="brand" disabled={!command.trim()} leftSection={<Play size={12} weight="fill" />}>
                  Запуск
                </Button>
              )}
            </Group>
          </form>
          {activeVerify && (
            <>
              <Text size="xs" c="dimmed" ff="monospace" truncate="end" title={activeVerify.command}>{activeVerify.command}</Text>
              <ScrollArea.Autosize mah={200} type="auto">
                <pre className="verify-output">
                  {activeVerify.output || (activeVerify.status === "running" ? "Выполняется…" : "(нет вывода)")}
                </pre>
              </ScrollArea.Autosize>
              {activeVerify.truncated && <Text size="xs" c="dimmed">Вывод сокращён.</Text>}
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
                    Добавить ошибку в запрос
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
