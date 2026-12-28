import { useEffect, useState } from "react";
import { ActionIcon, Badge, Button, Group, Loader, Popover, ScrollArea, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { Bug, CheckCircle, Play, Stop, XCircle } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { formatDurationCompact } from "../formatters";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { isImeComposing } from "../workbenchStore";

export function VerifyPopover({ variant = "agent" }: { variant?: "classic" | "agent" }) {
  const { core, sendVerifyFailureToAgent } = useWorkbench();
  const { workspace, verifyPresets, activeVerify } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    verifyPresets: state.verifyPresets,
    activeVerify: state.activeVerify,
  })));
  const [opened, setOpened] = useState(false);
  const [command, setCommand] = useState("");

  useEffect(() => {
    if (!command && verifyPresets.length > 0) {
      setCommand(verifyPresets[0].command);
    }
  }, [command, verifyPresets]);

  if (!workspace) return null;

  const status = activeVerify?.status;
  const isClassic = variant === "classic";
  const color = status === "passed" ? "teal" : status === "failed" ? "red" : status === "running" ? "brand" : "gray";
  const elapsed = activeVerify?.finishedAt ? activeVerify.finishedAt - activeVerify.startedAt : undefined;
  const icon = status === "running"
    ? <Loader size={isClassic ? 11 : 12} color={isClassic ? "brand" : undefined} />
    : status === "passed"
      ? <CheckCircle size={isClassic ? 13 : 14} weight="fill" color="var(--uya-positive)" />
      : status === "failed"
        ? <XCircle size={isClassic ? 13 : 14} weight="fill" color="var(--uya-danger)" />
        : <Play size={isClassic ? 12 : 13} weight={isClassic ? "fill" : "regular"} />;

  const statusLabel = status === "running" ? "Выполняется" : status === "passed" ? "Пройдено" : status === "failed" ? "Ошибка" : status === "cancelled" ? "Отменено" : status;
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-end"
      width={isClassic ? 400 : 380}
      shadow={isClassic ? "md" : "lg"}
      zIndex={180}
      trapFocus
      returnFocus
      closeOnEscape
      closeOnClickOutside
      withinPortal
    >
      <Popover.Target>
        {isClassic ? (
          <Button
            variant={status && status !== "cancelled" ? "light" : "default"}
            color={color}
            size="compact-xs"
            leftSection={icon}
            onClick={() => setOpened((v) => !v)}
            aria-label="Проверка проекта"
          >
            {status === "running" ? "Проверка…" : status === "passed" ? "Пройдено" : status === "failed" ? "Ошибка" : "Проверить"}
          </Button>
        ) : (
          <Tooltip label="Проверить проект (тесты / сборка)" position="bottom" disabled={opened}>
            <ActionIcon
              variant={status === "failed" || status === "running" ? "light" : "subtle"}
              color={color}
              className="quiet-icon-btn"
              size={28}
              aria-label="Проверить проект"
              aria-expanded={opened}
              onClick={() => setOpened((v) => !v)}
            >
              {icon}
            </ActionIcon>
          </Tooltip>
        )}
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={8}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" fw={600}>Проверка проекта</Text>
            {activeVerify && (
              <Badge size="xs" variant="light" color={color}>
                {statusLabel}{elapsed ? ` · ${formatDurationCompact(elapsed)}` : ""}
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
                aria-label="Команда проверки"
                placeholder="bun test, npm run build, cargo check"
                value={command}
                onChange={(event) => setCommand(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && isImeComposing(event)) event.preventDefault();
                }}
              />
              {status === "running" ? (
                <Button
                  size="xs"
                  color="red"
                  variant="light"
                  leftSection={<Stop size={12} weight="fill" />}
                  onClick={() => void core.cancelVerify()}
                >
                  Стоп
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="xs"
                  color="ink"
                  disabled={!command.trim()}
                  leftSection={<Play size={12} weight="fill" />}
                >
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
                    {isClassic ? "Отправить ошибку агенту" : "Отправить ошибку команде"}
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
