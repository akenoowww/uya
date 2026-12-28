import { useMemo, useState } from "react";
import {
  Badge, Button, Divider, Group, Popover, Progress, Stack, Switch, Text, UnstyledButton,
} from "@mantine/core";
import {
  ArrowBendUpRight, BookOpenText, FileText, Gauge, PlugsConnected, SlidersHorizontal,
} from "@phosphor-icons/react";
import type { EffortLevel, Provider, RunDetail } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { EFFORT_META } from "./EffortPicker";
import { formatBytesCompact, formatCacheHitPct, formatCostUsd } from "../formatters";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function SessionLoadoutPopover({
  lead,
  displayModel,
  activeEffort,
  permissionLabel,
  activeConvRuns,
  budget,
}: {
  lead: Provider | undefined;
  displayModel: string | undefined;
  activeEffort: EffortLevel | undefined;
  permissionLabel: string;
  activeConvRuns: readonly RunDetail[];
  budget: { bytes: number; approxTokens: number; limitBytes: number; ratio: number };
}) {
  const {
    toggleProjectRules, openFileInApp, openHandoff, openSynapse, openProviders, openStudio,
  } = useWorkbench();
  const [opened, setOpened] = useState(false);

  const {
    workspace, projectRules, projectMemoryShared, includeProjectRules,
    contextPaths, attachments, mediaAttachments, fileAttachments, selection,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    projectRules: state.projectRules,
    projectMemoryShared: state.projectMemoryShared,
    includeProjectRules: state.includeProjectRules,
    contextPaths: state.contextPaths,
    attachments: state.attachments,
    mediaAttachments: state.mediaAttachments,
    fileAttachments: state.fileAttachments,
    selection: state.selection,
  })));

  const metrics = useMemo(() => {
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let totalCostUsd = 0;
    let warmSession = false;

    for (const { run } of activeConvRuns) {
      if (typeof run.inputTokens === "number") inputTokens += run.inputTokens;
      if (typeof run.cachedInputTokens === "number") cachedInputTokens += run.cachedInputTokens;
      if (typeof run.outputTokens === "number") outputTokens += run.outputTokens;
      if (typeof run.estimatedCostUsd === "number") totalCostUsd += run.estimatedCostUsd;
      if (run.providerSessionId) warmSession = true;
    }

    const cacheHitPct = formatCacheHitPct(cachedInputTokens, inputTokens);
    return { inputTokens, cachedInputTokens, outputTokens, totalCostUsd, warmSession, cacheHitPct };
  }, [activeConvRuns]);

  const totalSessionTokens = metrics.inputTokens + metrics.outputTokens;
  const pillLabel = useMemo(() => {
    const parts: string[] = [];
    if (totalSessionTokens > 0) {
      parts.push(formatCompactTokens(totalSessionTokens));
    } else if (budget.approxTokens > 0) {
      parts.push(`~${formatCompactTokens(budget.approxTokens)}`);
    }
    if (metrics.totalCostUsd > 0) {
      parts.push(formatCostUsd(metrics.totalCostUsd));
    } else if (metrics.cacheHitPct) {
      parts.push(`кэш ${metrics.cacheHitPct}`);
    }
    return parts.length > 0 ? parts.join(" · ") : "Контекст";
  }, [budget.approxTokens, totalSessionTokens, metrics.totalCostUsd, metrics.cacheHitPct]);

  const budgetPercent = Math.min(100, Math.round(budget.ratio * 100));
  const budgetColor = budget.ratio > 0.85 ? "red" : budget.ratio > 0.6 ? "yellow" : "brand";
  const warmStatusLabel = metrics.warmSession
    ? "Тёплая сессия"
    : lead?.supportsPersistentSession
      ? "Сохраняется"
      : "Без кэша";

  const usageSummary = useMemo(() => {
    const parts: string[] = [
      metrics.totalCostUsd > 0 ? formatCostUsd(metrics.totalCostUsd) : "$0.00",
    ];
    if (totalSessionTokens > 0) {
      parts.push(formatCompactTokens(totalSessionTokens));
    }
    if (metrics.cacheHitPct) {
      parts.push(`кэш ${metrics.cacheHitPct}`);
    }
    return parts.join(" · ");
  }, [metrics.totalCostUsd, metrics.cacheHitPct, totalSessionTokens]);

  const mediaAndFileCount = mediaAttachments.length + fileAttachments.length;
  const hasNonZeroAttachments = contextPaths.length > 0
    || attachments.length > 0
    || mediaAndFileCount > 0
    || Boolean(selection);

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="top-end"
      width={388}
      withinPortal
      shadow="md"
      trapFocus
      returnFocus
    >
      <Popover.Target>
        <UnstyledButton
          type="button"
          className="composer-select-trigger loadout-trigger"
          aria-label={`Состав сессии и контекст: ${pillLabel}`}
          aria-expanded={opened}
          title="Состав сессии, правила проекта и бюджет контекста"
          onClick={() => setOpened((prev) => !prev)}
        >
          <Gauge size={13} aria-hidden="true" />
          <span className="composer-trigger-label">{pillLabel}</span>
        </UnstyledButton>
      </Popover.Target>

      <Popover.Dropdown className="loadout-popover" p="sm">
        <Stack gap={10}>
          <Group justify="space-between" gap={6} wrap="nowrap">
            <Text size="xs" fw={600} c="var(--uya-text-primary)">
              Состав сессии и контекст
            </Text>
            <Badge
              size="xs"
              variant="light"
              color={metrics.warmSession ? "teal" : "gray"}
            >
              {warmStatusLabel}
            </Badge>
          </Group>

          <div className="loadout-metrics-grid">
            <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
              <Text size="xs" c="dimmed">Модель</Text>
              <Group gap={6} wrap="wrap" align="baseline" style={{ minWidth: 0 }}>
                {displayModel ? (
                  <>
                    <Text
                      size="xs"
                      fw={500}
                      ff="monospace"
                      c="var(--uya-text-primary)"
                      style={{ overflowWrap: "anywhere" }}
                      title={displayModel}
                    >
                      {displayModel}
                    </Text>
                    {lead && (
                      <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                        {lead.name}
                      </Text>
                    )}
                  </>
                ) : (
                  <Text size="xs" fw={500} c="var(--uya-text-primary)" truncate="end">
                    {lead?.name ?? "Не выбрана"}
                  </Text>
                )}
              </Group>
            </div>
            <div style={{ minWidth: 0 }}>
              <Text size="xs" c="dimmed">Режим</Text>
              <Text size="xs" fw={500} style={{ whiteSpace: "nowrap" }}>
                {activeEffort ? EFFORT_META[activeEffort].short : "Авто"} · {permissionLabel}
              </Text>
            </div>
            <div style={{ minWidth: 0 }}>
              <Text size="xs" c="dimmed">Расход и кэш</Text>
              <Text size="xs" fw={500} ff="monospace" style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                {usageSummary}
              </Text>
            </div>
          </div>

          <div className="loadout-section">
            <Group justify="space-between" gap={6} mb={4} wrap="nowrap">
              <Text size="xs" fw={600} c="var(--uya-text-secondary)">
                Инструкции и память проекта
              </Text>
              <Switch
                size="xs"
                checked={includeProjectRules}
                onChange={() => toggleProjectRules()}
                aria-label="Включать правила и память проекта в контекст"
              />
            </Group>

            {projectRules.length > 0 ? (
              <Stack gap={3}>
                {projectRules.map((rule) => (
                  <UnstyledButton
                    key={rule.path}
                    className="loadout-rule-link"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "4px 6px",
                      borderRadius: "var(--uya-radius-sm)",
                      background: "var(--uya-bg-control)",
                    }}
                    onClick={() => {
                      setOpened(false);
                      openFileInApp(rule.path);
                    }}
                    title={`Открыть ${rule.path}`}
                  >
                    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                      <FileText size={13} color="var(--uya-accent-text)" aria-hidden="true" />
                      <Text size="xs" ff="monospace" truncate="end" c="var(--uya-text-primary)">
                        {rule.path}
                      </Text>
                    </Group>
                    <Text size="xs" c="dimmed" style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                      {formatBytesCompact(rule.bytes)}
                    </Text>
                  </UnstyledButton>
                ))}
              </Stack>
            ) : (
              <Text size="xs" c="dimmed">
                Файлы инструкций (AGENTS.md / CLAUDE.md) не найдены.
              </Text>
            )}

            {workspace && (
              <Group justify="space-between" gap={6} mt={6} wrap="nowrap">
                <Group gap={5} wrap="nowrap">
                  <BookOpenText size={13} color="var(--uya-text-muted)" aria-hidden="true" />
                  <Text size="xs" c="dimmed">
                    {projectMemoryShared ? "Память проекта подключена" : "Память проекта не задана"}
                  </Text>
                </Group>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    setOpened(false);
                    openStudio("memory");
                  }}
                >
                  Память
                </Button>
              </Group>
            )}
          </div>

          <Divider />

          <div className="loadout-section">
            <Group justify="space-between" gap={6} mb={4} wrap="nowrap">
              <Text size="xs" fw={600} c="var(--uya-text-secondary)">
                Бюджет вложений
              </Text>
              <Text size="xs" c="dimmed" ff="monospace" style={{ fontVariantNumeric: "tabular-nums" }}>
                {formatBytesCompact(budget.bytes)} / {formatBytesCompact(budget.limitBytes)}
                {budget.approxTokens > 0 ? ` (~${formatCompactTokens(budget.approxTokens)})` : ""}
              </Text>
            </Group>
            <Progress value={budgetPercent} size="xs" radius="xl" color={budgetColor} aria-label="Заполненность бюджета контекста" />
            {hasNonZeroAttachments ? (
              <Group gap={6} mt={6} wrap="wrap">
                {contextPaths.length > 0 && (
                  <Badge size="xs" variant="light" color="gray">
                    Файлы: {contextPaths.length}
                  </Badge>
                )}
                {attachments.length > 0 && (
                  <Badge size="xs" variant="light" color="gray">
                    Текст: {attachments.length}
                  </Badge>
                )}
                {mediaAndFileCount > 0 && (
                  <Badge size="xs" variant="light" color="gray">
                    Вложения: {mediaAndFileCount}
                  </Badge>
                )}
                {selection && (
                  <Badge size="xs" variant="light" color="brand">
                    Выделение: 1
                  </Badge>
                )}
              </Group>
            ) : (
              <Text size="xs" c="dimmed" mt={6}>
                Файлы: 0 · Текст: 0 · Вложения: 0
              </Text>
            )}
          </div>

          <Divider />

          <Stack gap={4} className="loadout-quick-links">
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              justify="flex-start"
              leftSection={<ArrowBendUpRight size={13} aria-hidden="true" />}
              onClick={() => {
                setOpened(false);
                openHandoff();
              }}
            >
              Передать в новый чат
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              justify="flex-start"
              leftSection={<PlugsConnected size={13} aria-hidden="true" />}
              onClick={() => {
                setOpened(false);
                openSynapse("capabilities");
              }}
            >
              Инструменты и MCP
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              justify="flex-start"
              leftSection={<SlidersHorizontal size={13} aria-hidden="true" />}
              onClick={() => {
                setOpened(false);
                openProviders();
              }}
            >
              Подключения и квоты
            </Button>
          </Stack>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
