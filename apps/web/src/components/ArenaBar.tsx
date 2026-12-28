import { useCallback, useContext, useEffect, useState } from "react";
import { ActionIcon, Badge, Button, Collapse, Group, Loader, Menu, Paper, Stack, Text, TextInput } from "@mantine/core";
import {
  Broom, CaretDown, CaretRight, CheckCircle, GitBranch, GitDiff, HardDrive, Play, Scales, Trash, WarningCircle, XCircle,
} from "@phosphor-icons/react";
import type { ArenaSlot, ArenaSummary, ArenaWorktreeHealth, VerifyPreset } from "@ide/protocol";
import { formatBytesCompact } from "../formatters";
import { WorkbenchContext } from "../workbenchContext";
import { ProviderIcon } from "./ProviderIcon";

const NOTABLE_WORKTREE_BYTES = 1024 * 1024;

function slotStatusColor(status: ArenaSlot["status"]): string {
  switch (status) {
    case "running": return "brand";
    case "succeeded": case "applied": return "teal";
    case "failed": return "red";
    default: return "gray";
  }
}

function slotStatusLabel(status: ArenaSlot["status"]): string {
  switch (status) {
    case "ready": return "Готов";
    case "running": return "В работе";
    case "succeeded": return "Готово";
    case "failed": return "Ошибка";
    case "applied": return "Применён";
    case "discarded": return "Сброшен";
  }
}

function formatFileCount(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} файла`;
  return `${count} файлов`;
}

function verifyStatusLabel(status: NonNullable<ArenaSlot["verify"]>["status"]): string {
  switch (status) {
    case "passed": return "Проверка пройдена";
    case "running": return "Проверка…";
    case "cancelled": return "Проверка отменена";
    default: return "Ошибка проверки";
  }
}

function useOptionalBridge() {
  const workbench = useContext(WorkbenchContext);
  const [bridge, setBridge] = useState(() => workbench?.store.getState().bridge ?? null);
  useEffect(() => {
    if (!workbench) {
      setBridge(null);
      return;
    }
    setBridge(workbench.store.getState().bridge);
    return workbench.store.subscribe((state) => {
      setBridge(state.bridge);
    });
  }, [workbench]);
  return bridge;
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
  onDiscard: (arenaId: string) => Promise<void>;
  onJudgePatches: () => void;
}) {
  const bridge = useOptionalBridge();
  const [expanded, setExpanded] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);
  const [health, setHealth] = useState<ArenaWorktreeHealth | null>(null);
  const [verifyCmd, setVerifyCmd] = useState(() => verifyPresets[0]?.command ?? "bun run typecheck");
  const defaultVerifyCommand = verifyCmd.trim() || verifyPresets[0]?.command || "bun run typecheck";
  const slotsWithChanges = arena.slots.filter((slot) => slot.filesChanged > 0);
  const slotSignature = arena.slots.map((slot) => `${slot.id}:${slot.status}:${slot.filesChanged}`).join("|");

  const refreshHealth = useCallback(async () => {
    if (!bridge) return;
    try {
      const next = await bridge.rpc("arena.health", {});
      setHealth(next);
    } catch {
      // Non-fatal diagnostics badge
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) {
      setHealth(null);
      return;
    }
    let active = true;
    void bridge.rpc("arena.health", {}).then((next) => {
      if (active) setHealth(next);
    }).catch(() => {
      if (active) setHealth(null);
    });
    return () => { active = false; };
  }, [bridge, arena.id, arena.status, slotSignature]);

  const showHealthBadge = Boolean(
    health && (health.orphanedWorktrees > 0 || health.totalBytes >= NOTABLE_WORKTREE_BYTES),
  );

  return (
    <Paper p="6px 9px" mb={6} withBorder radius="sm" className="arena-bar">
      <Group justify="space-between" gap="xs" wrap="wrap">
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            aria-label={expanded ? "Свернуть арену веток" : "Развернуть арену веток"}
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <CaretDown size={12} weight="bold" /> : <CaretRight size={12} weight="bold" />}
          </ActionIcon>
          <Badge size="xs" variant="light" color="teal" leftSection={<GitBranch size={11} weight="duotone" />}>
            Арена веток ({arena.slots.length})
          </Badge>
          <Text size="xs" c="dimmed" truncate="end" maw={260} title={arena.prompt}>
            база {arena.baseBranch} · {arena.baseCommit.slice(0, 7)}
          </Text>
          {showHealthBadge && health && (
            <Badge
              size="xs"
              variant="light"
              color={health.orphanedWorktrees > 0 ? "orange" : "gray"}
              leftSection={<HardDrive size={11} weight="duotone" />}
              title={`Диск изолированных веток: ${formatBytesCompact(health.totalBytes)} · активных: ${health.activeWorktrees}, лишних: ${health.orphanedWorktrees} (${formatBytesCompact(health.orphanedBytes)})`}
            >
              {formatBytesCompact(health.totalBytes)}
            </Badge>
          )}
        </Group>

        <Group gap={6} wrap="wrap">
          {health && health.orphanedWorktrees > 0 && bridge && (
            <Button
              size="compact-xs"
              variant="light"
              color="orange"
              loading={pruning}
              disabled={busyAction !== null}
              leftSection={<Broom size={12} weight="duotone" />}
              title={`Освободить ${formatBytesCompact(health.orphanedBytes)} от неактивных изолированных веток`}
              onClick={() => {
                setPruning(true);
                void bridge.rpc("arena.prune", {})
                  .then(() => refreshHealth())
                  .catch(() => undefined)
                  .finally(() => setPruning(false));
              }}
            >
              Очистить {health.orphanedWorktrees} лишних
            </Button>
          )}
          <Button
            size="compact-xs"
            variant="light"
            color="brand"
            disabled={slotsWithChanges.length < 2}
            leftSection={<Scales size={12} weight="duotone" />}
            onClick={onJudgePatches}
          >
            Сравнить патчи
          </Button>
          {confirmDiscard ? (
            <Group gap={4} wrap="nowrap">
              <Button
                size="compact-xs"
                variant="light"
                color="red"
                loading={busyAction === "discard"}
                onClick={() => {
                  setBusyAction("discard");
                  void onDiscard(arena.id).finally(() => {
                    setBusyAction(null);
                    setConfirmDiscard(false);
                    void refreshHealth();
                  });
                }}
              >
                Подтвердить сброс
              </Button>
              <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setConfirmDiscard(false)}>
                Отмена
              </Button>
            </Group>
          ) : (
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              leftSection={<Trash size={12} />}
              onClick={() => setConfirmDiscard(true)}
            >
              Сбросить арену
            </Button>
          )}
        </Group>
      </Group>

      <Collapse expanded={expanded}>
        <Stack gap={6} mt={7} pt={7} style={{ borderTop: "1px solid var(--uya-border-subtle)" }}>
          <Group gap={6} wrap="wrap">
            <TextInput
              size="xs"
              style={{ flex: "1 1 160px", maxWidth: 260 }}
              aria-label="Команда проверки арены"
              placeholder="Команда проверки (например, bun test)"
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
              onClick={() => {
                for (const slot of arena.slots) {
                  if (slot.status !== "running") onVerifySlot(arena.id, slot.id, defaultVerifyCommand);
                }
              }}
            >
              Проверить все слоты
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
                        <Text fz="var(--uya-text-2xs)" c="dimmed" ff="monospace" truncate="end">
                          {slot.model.split("/").at(-1)}
                        </Text>
                      )}
                    </Group>
                    <Badge
                      size="xs"
                      variant="light"
                      color={slotStatusColor(slot.status)}
                      leftSection={slot.status === "running" ? <Loader size={8} /> : undefined}
                    >
                      {slotStatusLabel(slot.status)}
                    </Badge>
                  </Group>

                  <Group gap={6} wrap="wrap" mb={6}>
                    <Text size="xs" ff="monospace" c="dimmed">
                      {formatFileCount(slot.filesChanged)}
                    </Text>
                    {slot.filesChanged > 0 && (
                      <Text size="xs" ff="monospace">
                        <span style={{ color: "var(--uya-positive)" }}>+{slot.additions}</span>{" "}
                        <span style={{ color: "var(--uya-danger)" }}>-{slot.deletions}</span>
                      </Text>
                    )}
                    {verifyStatus && verifyStatus !== "idle" && (
                      <Badge
                        size="xs"
                        variant="light"
                        color={verifyStatus === "passed" ? "teal" : verifyStatus === "running" ? "brand" : "red"}
                        leftSection={
                          verifyStatus === "running" ? <Loader size={8} />
                            : verifyStatus === "passed" ? <CheckCircle size={11} weight="fill" />
                              : verifyStatus === "failed" ? <XCircle size={11} weight="fill" />
                                : <WarningCircle size={11} />
                        }
                        title={slot.verify?.output?.slice(0, 500) || slot.verify?.command}
                      >
                        {verifyStatusLabel(verifyStatus)}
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
                        <Menu.Label>Изменённые файлы · {slot.providerName}</Menu.Label>
                        {slot.files.map((file) => (
                          <Menu.Item
                            key={file.path}
                            onClick={() => onInspectFile(arena.id, slot.id, file.path, slot.providerName)}
                            rightSection={
                              <Text fz="var(--uya-text-2xs)" ff="monospace" c="dimmed">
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
                      disabled={slot.status === "running" || verifyStatus === "running"}
                      leftSection={<Play size={11} weight="fill" />}
                      onClick={() => onVerifySlot(arena.id, slot.id, defaultVerifyCommand)}
                    >
                      Проверить
                    </Button>

                    <Menu position="top-end" width={240}>
                      <Menu.Target>
                        <Button
                          size="compact-xs"
                          variant="filled"
                          color="ink"
                          loading={isApplying}
                          disabled={slot.filesChanged === 0 || slot.status === "running"}
                        >
                          Применить победителя
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          onClick={() => {
                            setBusyAction(`apply-${slot.id}`);
                            void onApplySlot(arena.id, slot.id, "workspace").finally(() => {
                              setBusyAction(null);
                              void refreshHealth();
                            });
                          }}
                        >
                          Применить в проект (с точкой отката)
                        </Menu.Item>
                        <Menu.Item
                          leftSection={<GitBranch size={12} />}
                          onClick={() => {
                            setBusyAction(`apply-${slot.id}`);
                            void onApplySlot(arena.id, slot.id, "branch").finally(() => {
                              setBusyAction(null);
                              void refreshHealth();
                            });
                          }}
                        >
                          Сохранить как новую ветку Git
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
