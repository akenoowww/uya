import { useState } from "react";
import { ActionIcon, Badge, Button, Collapse, Group, Loader, Menu, Paper, Stack, Text, TextInput } from "@mantine/core";
import {
  CaretDown, CaretRight, CheckCircle, GitBranch, GitDiff, Play, Scales, Trash, WarningCircle, XCircle,
} from "@phosphor-icons/react";
import type { ArenaSlot, ArenaSummary, VerifyPreset } from "@ide/protocol";
import { ProviderIcon } from "./ProviderIcon";

function slotStatusColor(status: ArenaSlot["status"]): string {
  switch (status) {
    case "running": return "brand";
    case "succeeded": case "applied": return "teal";
    case "failed": return "red";
    default: return "gray";
  }
}

export function ArenaBar({
  arena,
  verifyPresets,
  onInspectFile,
  onVerifySlot,
  onApplySlot,
  onDiscard,
  onJudgePatches,
}: {
  arena: ArenaSummary;
  verifyPresets: VerifyPreset[];
  onInspectFile: (arenaId: string, slotId: string, path: string, label: string) => void;
  onVerifySlot: (arenaId: string, slotId: string, command: string) => void;
  onApplySlot: (arenaId: string, slotId: string, mode: "workspace" | "branch", branchName?: string) => Promise<void>;
  onDiscard: (arenaId: string) => void;
  onJudgePatches: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [customCommand, setVerifyCmd] = useState<string>();
  const verifyCmd = customCommand ?? verifyPresets[0]?.command ?? "";
  const defaultVerifyCommand = verifyCmd.trim();
  const busy = Boolean(busyAction) || arena.slots.some((slot) => slot.status === "running" || slot.verify?.status === "running");
  const canVerify = (slot: ArenaSlot) => Boolean(defaultVerifyCommand) && !busyAction &&
    !["running", "applied", "discarded"].includes(slot.status) && slot.verify?.status !== "running";
  const slotsWithChanges = arena.slots.filter((slot) => slot.filesChanged > 0);

  return (
    <Paper p="6px 9px" mb={6} withBorder radius="sm" className="arena-bar">
      <Group justify="space-between" gap="xs" wrap="wrap">
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            aria-label={expanded ? "Свернуть сравнение" : "Развернуть сравнение"}
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <CaretDown size={12} weight="bold" /> : <CaretRight size={12} weight="bold" />}
          </ActionIcon>
          <Badge size="xs" variant="light" color="teal" leftSection={<GitBranch size={11} weight="duotone" />}>
            Изолированные ветки ({arena.slots.length})
          </Badge>
          <Text size="11px" c="dimmed" truncate="end" maw={260} title={arena.prompt}>
            от {arena.baseBranch} · {arena.baseCommit.slice(0, 7)}
          </Text>
        </Group>

        <Group gap={6} wrap="wrap">
          <Button
            size="compact-xs"
            variant="light"
            color="brand"
            disabled={busy || slotsWithChanges.length < 2}
            leftSection={<Scales size={12} weight="duotone" />}
            onClick={onJudgePatches}
          >
            Сравнить изменения
          </Button>
          <Button
            size="compact-xs"
            variant="subtle"
            color="red"
            disabled={busy}
            leftSection={<Trash size={12} />}
            onClick={() => onDiscard(arena.id)}
          >
            Сбросить
          </Button>
        </Group>
      </Group>

      <Collapse expanded={expanded}>
        <Stack gap={6} mt={7} pt={7} style={{ borderTop: "1px solid var(--line)" }}>
          <Group gap={6} wrap="wrap">
            <TextInput
              size="xs"
              w={240}
              aria-label="Команда проверки вариантов"
              placeholder="Команда проверки"
              value={verifyCmd}
              onChange={(event) => setVerifyCmd(event.currentTarget.value)}
            />
            {verifyPresets.slice(0, 3).map((preset) => (
              <Button
                key={preset.id}
                size="compact-xs"
                variant={verifyCmd === preset.command ? "light" : "default"}
                color={verifyCmd === preset.command ? "brand" : "gray"}
                onClick={() => setVerifyCmd(preset.command)}
              >
                {preset.label}
              </Button>
            ))}
            <Button
              size="compact-xs"
              variant="subtle"
              color="teal"
              leftSection={<Play size={11} weight="fill" />}
              disabled={!arena.slots.some(canVerify)}
              onClick={() => {
                for (const slot of arena.slots) {
                  if (canVerify(slot)) onVerifySlot(arena.id, slot.id, defaultVerifyCommand);
                }
              }}
            >
              Проверить готовые
            </Button>
          </Group>

          <div className="arena-slots-grid">
            {arena.slots.map((slot) => {
              const verifyStatus = slot.verify?.status;
              const isApplying = busyAction === `apply-${slot.id}`;
              return (
                <Paper key={slot.id} p="7px 9px" withBorder radius="sm" bg="var(--uya-bg-sidebar)" className="arena-slot-card">
                  <Group justify="space-between" gap={6} wrap="nowrap" mb={4}>
                    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                      <ProviderIcon providerId={slot.providerId} size={13} framed={false} />
                      <Text size="xs" fw={620} truncate="end">{slot.providerName}</Text>
                      {slot.model && (
                        <Text size="10px" c="dimmed" ff="monospace" truncate="end">
                          {slot.model.split("/").at(-1)}
                        </Text>
                      )}
                    </Group>
                    <Badge
                      size="xs"
                      variant="light"
                      color={slotStatusColor(slot.status)}
                      leftSection={slot.status === "running" ? <Loader size={8} color="brand" /> : undefined}
                    >
                      {{ ready: "Готово", running: "В работе", succeeded: "Завершено", failed: "Ошибка", applied: "Применено", discarded: "Сброшено" }[slot.status]}
                    </Badge>
                  </Group>

                  <Group gap={6} wrap="wrap" mb={6}>
                    <Text size="11px" ff="monospace" c="dimmed">
                      Изменено файлов · {slot.filesChanged}
                    </Text>
                    {slot.filesChanged > 0 && (
                      <Text size="11px" ff="monospace">
                        <span style={{ color: "var(--positive)" }}>+{slot.additions}</span>{" "}
                        <span style={{ color: "var(--danger)" }}>-{slot.deletions}</span>
                      </Text>
                    )}
                    {verifyStatus && verifyStatus !== "idle" && (
                      <Badge
                        size="xs"
                        variant="light"
                        color={verifyStatus === "passed" ? "teal" : verifyStatus === "running" ? "brand" : "red"}
                        leftSection={
                          verifyStatus === "running" ? <Loader size={8} color="brand" />
                            : verifyStatus === "passed" ? <CheckCircle size={11} weight="fill" />
                              : verifyStatus === "failed" ? <XCircle size={11} weight="fill" />
                                : <WarningCircle size={11} />
                        }
                        title={slot.verify?.output?.slice(0, 500) || slot.verify?.command}
                      >
                        {verifyStatus === "passed" ? "Пройдено" : verifyStatus === "running" ? "Проверка…"
                          : verifyStatus === "cancelled" ? "Отменено" : "Ошибка проверки"}
                      </Badge>
                    )}
                  </Group>

                  <Group gap={4} wrap="wrap">
                    <Menu position="top-start" width={260}>
                      <Menu.Target>
                        <Button
                          size="compact-xs"
                          variant="default"
                          disabled={slot.files.length === 0}
                          leftSection={<GitDiff size={12} />}
                        >
                          Изменения ({slot.files.length})
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Label>Файлы · {slot.providerName}</Menu.Label>
                        {slot.files.map((file) => (
                          <Menu.Item
                            key={file.path}
                            onClick={() => onInspectFile(arena.id, slot.id, file.path, slot.providerName)}
                            rightSection={
                              <Text size="10px" ff="monospace" c="dimmed">
                                +{file.additions}/-{file.deletions}
                              </Text>
                            }
                          >
                            <Text size="xs" truncate="end" maw={180}>{file.path}</Text>
                          </Menu.Item>
                        ))}
                      </Menu.Dropdown>
                    </Menu>

                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      disabled={!canVerify(slot)}
                      leftSection={<Play size={11} weight="fill" />}
                      onClick={() => onVerifySlot(arena.id, slot.id, defaultVerifyCommand)}
                    >
                      Проверить
                    </Button>

                    <Menu position="top-end" width={220}>
                      <Menu.Target>
                        <Button
                          size="compact-xs"
                          variant="light"
                          color="teal"
                          loading={isApplying}
                          disabled={slot.filesChanged === 0 || busy}
                        >
                          Применить
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          onClick={() => {
                            setBusyAction(`apply-${slot.id}`);
                            void onApplySlot(arena.id, slot.id, "workspace").finally(() => setBusyAction(null));
                          }}
                        >
                          В проект с возможностью отката
                        </Menu.Item>
                        <Menu.Item
                          leftSection={<GitBranch size={12} />}
                          onClick={() => {
                            setBusyAction(`apply-${slot.id}`);
                            void onApplySlot(arena.id, slot.id, "branch").finally(() => setBusyAction(null));
                          }}
                        >
                          В новую ветку Git
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </Paper>
              );
            })}
          </div>
        </Stack>
      </Collapse>
    </Paper>
  );
}
