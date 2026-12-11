import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActionIcon, Badge, Button, Collapse, Group, Kbd, Loader, Menu, Paper, Stack, Text, UnstyledButton,
} from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import {
  ArrowBendUpRight, ArrowClockwise, ArrowCounterClockwise, ArrowDown, ArrowUp, CaretDown, CaretRight, Check,
  ColumnsPlusRight, Copy, Files, FileText, FolderOpen, GitFork, Globe, Lightning, MagnifyingGlass, NotePencil,
  PencilSimple, Play, ShieldCheck, Stop, StopCircle, Terminal, TerminalWindow, Wrench, X,
} from "@phosphor-icons/react";
import type {
  ApprovalDecision, ApprovalRequest, ArtifactItem, EffortLevel, MissionPlan, Provider, RpcCall, RpcParams,
  RunDetail, RunEvent, RunSummary, SynapseCallInfo, ToolKind, ToolMeta,
} from "@ide/protocol";
import type { Bridge } from "./bridge";
import { modelFailureText } from "./modelRecovery";
import { ACCESS_MODE_META, AccessModePicker } from "./components/AccessModePicker";
import { ArtifactCard } from "./components/ArtifactCard";
import { EFFORT_META, EffortPicker } from "./components/EffortPicker";
import { MarkdownView } from "./components/MarkdownView";
import type { ApplyPreviewRequest } from "./components/MarkdownView";
import { MentionMenu } from "./components/MentionMenu";
import { MissionCard } from "./components/MissionCard";
import { ModelPicker } from "./components/ModelPicker";
import { ProviderIcon } from "./components/ProviderIcon";
import { ProviderPicker } from "./components/ProviderPicker";
import { SlashMenu } from "./components/SlashMenu";
import { SynapseCallCard } from "./components/SynapseCallCard";
import { HintTooltip } from "./components/Tooltip";
import { useMentionInput } from "./hooks/useMentionInput";
import { useSlashInput } from "./hooks/useSlashInput";
import { formatShortcut } from "./shortcuts";
import { TerminalPanel } from "./TerminalPanel";
import type { TerminalControls, TerminalStateSnapshot } from "./TerminalPanel";
import {
  formatDurationCompact, resolveAccessMode, resolveModel, shortModelName, workspaceLabel,
} from "./workbenchStore";
import type { PaneConfig } from "./workbenchStore";

export type { PaneConfig };

export function RunStatus({ run }: { run: RunSummary | undefined }) {
  if (!run) return <span className="run-state"><span className="state-dot" /> Ready</span>;
  const label = { running: "Идёт ответ", succeeded: "Завершено", failed: "Ошибка", cancelled: "Отменено" }[run.status];
  return <span className={`run-state ${run.status}`}><span className="state-dot" />{label}</span>;
}

type GroupedEvent =
  | { seq: number; type: "text" | "thinking"; text: string }
  | { seq: number; type: "tool"; text: string; meta?: ToolMeta }
  | { seq: number; type: "synapse_call"; call: SynapseCallInfo }
  | { seq: number; type: "artifact"; artifact: ArtifactItem }
  | { seq: number; type: "mission_proposed"; mission: MissionPlan };

function groupEvents(events: RunEvent[]): GroupedEvent[] {
  const groups: GroupedEvent[] = [];
  const toolIndexById = new Map<string, number>();
  const synapseIndexById = new Map<string, number>();

  for (const event of events) {
    if (event.type === "text" || event.type === "thinking") {
      const last = groups.at(-1);
      if (last?.type === event.type) last.text += event.text;
      else groups.push({ seq: event.seq, type: event.type, text: event.text });
      continue;
    }
    if (event.type === "tool") {
      const toolId = event.meta?.id;
      if (toolId && toolIndexById.has(toolId)) {
        const idx = toolIndexById.get(toolId)!;
        const existing = groups[idx];
        if (existing?.type === "tool") {
          existing.text = event.text || existing.text;
          existing.meta = { ...existing.meta, ...event.meta } as ToolMeta;
          continue;
        }
      }
      if (toolId) toolIndexById.set(toolId, groups.length);
      groups.push({ seq: event.seq, type: "tool", text: event.text, meta: event.meta });
      continue;
    }
    if (event.type === "synapse_call") {
      const existingIdx = synapseIndexById.get(event.call.id);
      if (existingIdx !== undefined) {
        const existing = groups[existingIdx];
        if (existing?.type === "synapse_call") {
          existing.call = event.call;
          continue;
        }
      }
      synapseIndexById.set(event.call.id, groups.length);
      groups.push({ seq: event.seq, type: "synapse_call", call: event.call });
      continue;
    }
    if (event.type === "artifact") {
      groups.push({ seq: event.seq, type: "artifact", artifact: event.artifact });
      continue;
    }
    if (event.type === "mission_proposed") {
      groups.push({ seq: event.seq, type: "mission_proposed", mission: event.mission });
    }
  }
  return groups;
}

function ToolKindIcon({ kind }: { kind: ToolKind }) {
  switch (kind) {
    case "read": return <FileText size={12} weight="duotone" color="var(--accent)" aria-hidden="true" />;
    case "search": return <MagnifyingGlass size={12} weight="duotone" color="var(--accent)" aria-hidden="true" />;
    case "edit":
    case "write": return <PencilSimple size={12} weight="duotone" color="var(--positive)" aria-hidden="true" />;
    case "shell": return <Terminal size={12} weight="duotone" color="var(--warning)" aria-hidden="true" />;
    case "fetch": return <Globe size={12} weight="duotone" color="var(--accent)" aria-hidden="true" />;
    default: return <Wrench size={12} weight="duotone" color="var(--muted)" aria-hidden="true" />;
  }
}

function DisclosureBlock({ type, text }: { type: "thinking" | "tool"; text: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <Paper withBorder bg="var(--uya-bg-code)" radius="sm" my={6} className="disclosure-card">
      <UnstyledButton
        w="100%"
        px={8}
        py={5}
        onClick={() => setOpened((current) => !current)}
        aria-expanded={opened}
      >
        <Group gap={6} wrap="nowrap">
          {opened ? <CaretDown size={11} weight="bold" color="var(--muted)" /> : <CaretRight size={11} weight="bold" color="var(--muted)" />}
          <Lightning size={12} weight="duotone" color="var(--accent)" aria-hidden="true" />
          <Text size="11px" c="dimmed" fw={550}>
            {type === "thinking" ? "Рассуждение" : "Активность"}
          </Text>
          {!opened && (
            <Text size="10px" c="dimmed" truncate="end" style={{ opacity: 0.7 }}>
              {text.split("\n")[0]}
            </Text>
          )}
        </Group>
      </UnstyledButton>
      <Collapse expanded={opened}>
        <pre className="disclosure-pre">{text}</pre>
      </Collapse>
    </Paper>
  );
}

function ToolCard({
  text,
  meta,
  onOpenFile,
}: {
  text: string;
  meta: ToolMeta;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const [opened, setOpened] = useState(false);
  const detailText = (meta.output ?? (text !== meta.summary && text !== meta.name ? text : "")).trim();
  const hasDetail = detailText.length > 0;
  const label = meta.summary?.trim() || meta.command?.trim() || meta.name;
  const statusColor = meta.status === "error" ? "red" : meta.status === "done" ? "teal" : "brand";

  return (
    <Paper withBorder bg="var(--uya-bg-code)" radius="sm" my={5} className="tool-card">
      <Group gap={6} px={8} py={5} wrap="nowrap" justify="space-between">
        <UnstyledButton
          style={{ flex: 1, minWidth: 0, cursor: hasDetail ? "pointer" : "default" }}
          onClick={() => { if (hasDetail) setOpened((v) => !v); }}
          aria-expanded={hasDetail ? opened : undefined}
        >
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            {hasDetail ? (
              opened ? <CaretDown size={10} weight="bold" color="var(--muted)" /> : <CaretRight size={10} weight="bold" color="var(--muted)" />
            ) : (
              <span style={{ width: 10 }} />
            )}
            <ToolKindIcon kind={meta.kind} />
            <Text size="11px" fw={550} c="var(--uya-text-secondary)" truncate="end" title={label}>
              {label}
            </Text>
          </Group>
        </UnstyledButton>
        <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
          {meta.path && onOpenFile ? (
            <UnstyledButton
              className="file-ref-link"
              onClick={() => onOpenFile(meta.path!)}
              title={`Открыть ${meta.path}`}
            >
              {workspaceLabel(meta.path)}
            </UnstyledButton>
          ) : meta.path ? (
            <Text size="10px" c="dimmed" ff="monospace">{workspaceLabel(meta.path)}</Text>
          ) : null}
          <Badge
            size="xs"
            variant="dot"
            color={statusColor}
            styles={{ label: { textTransform: "none", fontWeight: 500 } }}
          >
            {meta.status === "running" ? "running" : meta.status === "error" ? "error" : "done"}
          </Badge>
        </Group>
      </Group>
      {hasDetail && (
        <Collapse expanded={opened}>
          <pre className="disclosure-pre">{detailText}</pre>
        </Collapse>
      )}
    </Paper>
  );
}

function ApprovalCard({
  request,
  onRespond,
}: {
  request: ApprovalRequest;
  onRespond: (requestId: string, decision: ApprovalDecision) => Promise<void> | void;
}) {
  const [submitting, setSubmitting] = useState<ApprovalDecision | null>(null);

  async function decide(decision: ApprovalDecision) {
    if (submitting) return;
    setSubmitting(decision);
    try {
      await onRespond(request.requestId, decision);
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <Paper withBorder radius="sm" p="8px 10px" my={8} className="approval-card" role="alert">
      <Group justify="space-between" gap={8} wrap="nowrap" mb={4}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <ShieldCheck size={15} weight="duotone" color="var(--warning)" aria-hidden="true" />
          <Text size="xs" fw={650} truncate="end">{request.title || `Разрешить ${request.toolName}`}</Text>
        </Group>
        <Badge size="xs" variant="light" color="yellow">{request.toolKind}</Badge>
      </Group>
      {(request.command || request.path || request.detail) && (
        <pre className="approval-detail">
          {request.command ?? request.path ?? request.detail}
        </pre>
      )}
      <Group gap={6} mt={7} wrap="wrap">
        <Button
          size="compact-xs"
          color="teal"
          variant="light"
          loading={submitting === "allow_once"}
          disabled={submitting !== null}
          leftSection={<Check size={12} weight="bold" />}
          onClick={() => void decide("allow_once")}
        >
          Разрешить один раз
        </Button>
        <Button
          size="compact-xs"
          color="brand"
          variant="light"
          loading={submitting === "allow_session"}
          disabled={submitting !== null}
          onClick={() => void decide("allow_session")}
        >
          Разрешить на сеанс
        </Button>
        <Button
          size="compact-xs"
          color="red"
          variant="subtle"
          loading={submitting === "reject"}
          disabled={submitting !== null}
          leftSection={<X size={12} weight="bold" />}
          onClick={() => void decide("reject")}
        >
          Отклонить
        </Button>
      </Group>
    </Paper>
  );
}

function terminalArgsFor(provider: Provider | undefined, model: string | undefined, effort: EffortLevel | undefined): string[] | undefined {
  if (!provider) return undefined;
  if (provider.id === "ollama" && model) return ["run", model];
  if (provider.kind === "cli") {
    const args = [...(provider.terminalArgs ?? [])];
    if (provider.id === "codex" && effort) {
      const mapped = effort === "minimal" ? "low" : effort;
      const quote = /\.(?:cmd|bat)$/i.test(provider.command ?? "") ? "'" : '"';
      args.push("-c", `model_reasoning_effort=${quote}${mapped}${quote}`);
    }
    if (provider.id === "claude" && effort) {
      const mapped = effort === "minimal" ? "low" : effort === "xhigh" ? "high" : effort;
      args.push("--effort", mapped);
    }
    if (provider.id === "antigravity" && effort) {
      const mapped = effort === "minimal" ? "low" : effort;
      args.push("--effort", mapped);
    }
    if (model && ["codex", "claude", "antigravity", "gemini", "qwen", "opencode", "kimi"].includes(provider.id)) {
      args.push("--model", model);
    }
    return args.length ? args : provider.terminalArgs;
  }
  return provider.terminalArgs;
}

export interface PeerSplitTarget {
  id: string;
  title: string;
  providerId?: string;
}

type MissionStepOverride = NonNullable<RpcParams<"missions.approve">["stepOverrides"]>[number];

export function Transcript({
  detail,
  providers,
  cwd,
  rpc,
  missionsById,
  peerSplits,
  sourceAlias,
  onRetry,
  onFork,
  onOpenUrl,
  onOpenFile,
  onAttachFile,
  onPreviewDiff,
  onRunCommand,
  onRespondApproval,
  onRestoreCheckpoint,
  onApproveMission,
  onCancelMission,
  onForwardReply,
}: {
  detail: RunDetail;
  providers: Provider[];
  cwd?: string | null;
  rpc?: RpcCall;
  missionsById?: Record<string, MissionPlan>;
  peerSplits?: PeerSplitTarget[];
  sourceAlias?: string;
  onRetry?: (prompt: string) => void;
  onFork?: (runId: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onAttachFile?: (path: string) => void;
  onPreviewDiff?: (request: ApplyPreviewRequest) => void;
  onRunCommand?: (command: string) => void;
  onRespondApproval?: (runId: string, requestId: string, decision: ApprovalDecision) => Promise<void> | void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
  onApproveMission?: (id: string, options: { autonomous: boolean; stepOverrides: MissionStepOverride[] }) => Promise<void> | void;
  onCancelMission?: (id: string) => Promise<void> | void;
  onForwardReply?: (targetPaneId: string | "new", sourceAlias: string, sourceProviderId: string, replyText: string) => void;
}) {
  const clipboard = useClipboard({ timeout: 1600 });
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const { run, events } = detail;
  const start = events.find((event) => event.type === "status");
  const attempts = [{ run: start?.type === "status" ? start.run : run, events: [] as RunEvent[] }];
  for (const event of events) {
    const attempt = attempts[attempts.length - 1];
    if (event.type === "status" && event.run.providerId !== attempt.run.providerId) {
      attempts.push({ run: event.run, events: [] });
    } else if (event.type !== "status") {
      attempt.events.push(event);
    }
  }

  const pendingApprovals = useMemo(() => {
    if (run.status !== "running") return [];
    const resolved = new Set<string>();
    const pending: ApprovalRequest[] = [];
    for (const event of events) {
      if (event.type === "approval_resolved") resolved.add(event.requestId);
    }
    for (const event of events) {
      if (event.type === "approval_request" && !resolved.has(event.request.requestId)) {
        pending.push(event.request);
      }
    }
    return pending;
  }, [events, run.status]);

  const fullReplyText = useMemo(() => {
    const lastAttempt = attempts.at(-1);
    return (lastAttempt?.events ?? [])
      .flatMap((event) => event.type === "text" ? [event.text] : [])
      .join("");
  }, [detail]);

  const elapsedMs = run.finishedAt ? Math.max(1, run.finishedAt - run.startedAt) : 0;
  const tokPerSec = run.outputTokens && elapsedMs > 0
    ? Math.round((run.outputTokens * 1000) / elapsedMs)
    : undefined;
  const cachePct = run.inputTokens && run.cachedInputTokens && run.inputTokens > 0
    ? Math.min(100, Math.round((run.cachedInputTokens / run.inputTokens) * 100))
    : 0;

  return (
    <article className="transcript">
      <Paper p="8px 11px" withBorder radius="md" className="prompt-turn">
        <Group gap={6} mb={3} wrap="nowrap">
          <Text size="11px" fw={630} c="var(--uya-accent-text)">
            {run.originActor ? `От @${run.originActor.alias}` : "Вы"}
          </Text>
          {run.originActor && (
            <Badge size="xs" variant="light" color="brand">
              {run.originActor.kind.replaceAll("_", " ")}
            </Badge>
          )}
        </Group>
        {run.attachments && run.attachments.length > 0 && (
          <Group gap={5} wrap="wrap" mb={run.prompt ? 6 : 0}>
            {run.attachments.map((item, idx) => (
              <Badge key={`${item.name}-${idx}`} size="xs" variant="default" ff="monospace">
                {item.name}
              </Badge>
            ))}
          </Group>
        )}
        {run.prompt && (
          <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.55 }}>
            {run.prompt}
          </Text>
        )}
      </Paper>
      <div className="response-turn">
        {attempts.map(({ run: attempt, events: output }, index) => {
          const providerName = attempt.providerName ?? providers.find((item) => item.id === attempt.providerId)?.name ?? attempt.providerId;
          const displayModel = (index === attempts.length - 1 ? run.model : undefined) ?? attempt.model;
          const displayEffort = (index === attempts.length - 1 ? run.effort : undefined) ?? attempt.effort;
          const displayMode = (index === attempts.length - 1 ? run.accessMode : undefined) ?? attempt.accessMode;
          const groups = groupEvents(output);
          const hasText = groups.some((group) => group.type === "text");
          return (
            <section className="response-attempt" key={`${attempt.providerId}-${index}`}>
              <Group gap={7} align="center" wrap="nowrap">
                <ProviderIcon providerId={attempt.providerId} size={14} framed={false} />
                <Text size="xs" fw={620}>{providerName}</Text>
                {displayModel && (
                  <Badge size="xs" variant="outline" color="gray" ff="monospace">
                    {shortModelName(displayModel)}
                  </Badge>
                )}
                {displayEffort && (
                  <Badge size="xs" variant="light" color="brand">
                    {EFFORT_META[displayEffort].short}
                  </Badge>
                )}
                {displayMode && displayMode !== "isolated" && (
                  <Badge size="xs" variant="outline" color={displayMode === "agent" ? "teal" : "gray"}>
                    {ACCESS_MODE_META[displayMode].short}
                  </Badge>
                )}
              </Group>
              {groups.map((group) => group.type === "text" ? (
                <MarkdownView
                  key={group.seq}
                  text={group.text}
                  onOpenUrl={onOpenUrl}
                  onOpenFile={onOpenFile}
                  onPreviewDiff={onPreviewDiff}
                  onRunCommand={onRunCommand}
                />
              ) : group.type === "synapse_call" ? (
                <SynapseCallCard key={group.seq} call={group.call} />
              ) : group.type === "artifact" ? (
                <ArtifactCard
                  key={group.seq}
                  artifact={group.artifact}
                  workspacePath={cwd ?? null}
                  rpc={rpc}
                  onOpenFile={onOpenFile ? (path) => onOpenFile(path) : undefined}
                  onAttachFile={onAttachFile}
                />
              ) : group.type === "mission_proposed" ? (
                <MissionCard
                  key={group.seq}
                  mission={missionsById?.[group.mission.id] ?? group.mission}
                  providers={providers}
                  onApprove={onApproveMission}
                  onCancel={onCancelMission}
                />
              ) : group.type === "tool" && group.meta ? (
                <ToolCard key={group.seq} text={group.text} meta={group.meta} onOpenFile={onOpenFile} />
              ) : group.type === "thinking" || group.type === "tool" ? (
                <DisclosureBlock key={group.seq} type={group.type} text={group.text} />
              ) : null)}
              {index === attempts.length - 1 && pendingApprovals.length > 0 && onRespondApproval && (
                pendingApprovals.map((req) => (
                  <ApprovalCard
                    key={req.requestId}
                    request={req}
                    onRespond={(requestId, decision) => onRespondApproval(run.id, requestId, decision)}
                  />
                ))
              )}
              {!hasText && pendingApprovals.length === 0 && run.status === "running" && (
                <Group gap={8} mt={10} mb={4}>
                  <Loader size="xs" type="dots" color="brand" />
                  <Text size="xs" c="dimmed">{groups.length ? "В работе…" : "Ожидание ответа…"}</Text>
                </Group>
              )}
            </section>
          );
        })}
        {run.error && <Text size="xs" c="var(--uya-danger)" mt={8} role="status">{modelFailureText(run)}</Text>}
        {run.checkpointId && !!run.changedFiles?.length && run.status !== "running" && onRestoreCheckpoint && (
          <Group gap={6} mt={6} px={8} py={4} className="checkpoint-banner">
            <ArrowCounterClockwise size={12} weight="bold" color="var(--muted)" aria-hidden="true" />
            <Text size="11px" c="dimmed">Перед запуском создана контрольная точка</Text>
            <span className="toolbar-spacer" />
            {confirmUndo ? (
              <Group gap={4} wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="light"
                  color="red"
                  loading={restoring}
                  onClick={async () => {
                    setRestoring(true);
                    try {
                      await onRestoreCheckpoint(run.checkpointId!);
                      setConfirmUndo(false);
                    } finally {
                      setRestoring(false);
                    }
                  }}
                >
                  Подтвердить откат
                </Button>
                <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setConfirmUndo(false)}>
                  Отмена
                </Button>
              </Group>
            ) : (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                leftSection={<ArrowCounterClockwise size={11} />}
                onClick={() => setConfirmUndo(true)}
              >
                Откатить изменения
              </Button>
            )}
          </Group>
        )}
        <Group gap={8} pt={8} wrap="wrap" className="run-metadata">
          <RunStatus run={run} />
          {run.ttftMs !== undefined && <Text size="11px" c="dimmed" ff="monospace">TTFT {formatDurationCompact(run.ttftMs)}</Text>}
          {run.finishedAt && <Text size="11px" c="dimmed" ff="monospace">{formatDurationCompact(run.finishedAt - run.startedAt)}</Text>}
          {run.inputTokens !== undefined && (
            <Text size="11px" c="dimmed" ff="monospace">
              {run.inputTokens.toLocaleString()} in{cachePct > 0 ? ` (${cachePct}% cached)` : ""}
            </Text>
          )}
          {run.outputTokens !== undefined && <Text size="11px" c="dimmed" ff="monospace">{run.outputTokens.toLocaleString()} out</Text>}
          {tokPerSec !== undefined && tokPerSec > 0 && <Text size="11px" c="dimmed" ff="monospace">{tokPerSec} tok/s</Text>}
          {run.estimatedCostUsd !== undefined && run.estimatedCostUsd > 0 && (
            <Text size="11px" c="dimmed" ff="monospace">
              ~${run.estimatedCostUsd < 0.01 ? run.estimatedCostUsd.toFixed(4) : run.estimatedCostUsd.toFixed(3)}
            </Text>
          )}
          <span className="toolbar-spacer" />
          <Group gap={4} wrap="nowrap">
            {fullReplyText && (
              <Button
                size="compact-xs"
                variant="subtle"
                color={clipboard.copied ? "teal" : "gray"}
                leftSection={clipboard.copied ? <Check size={12} weight="bold" /> : <Copy size={12} />}
                onClick={() => clipboard.copy(fullReplyText)}
                aria-label="Копировать ответ"
              >
                {clipboard.copied ? "Скопировано" : "Копировать"}
              </Button>
            )}
            {fullReplyText && onForwardReply && run.status === "succeeded" && (
              <Menu position="top-end" width={220} withinPortal>
                <Menu.Target>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<ArrowBendUpRight size={12} />}
                    aria-label="Переслать ответ в другую панель"
                  >
                    Переслать
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Переслать ответ</Menu.Label>
                  {(peerSplits ?? []).map((peer) => (
                    <Menu.Item
                      key={peer.id}
                      leftSection={<ProviderIcon providerId={peer.providerId} size={13} framed={false} />}
                      onClick={() => onForwardReply(peer.id, sourceAlias ?? run.providerId, run.providerId, fullReplyText)}
                    >
                      <Text size="xs" truncate="end">{peer.title}</Text>
                    </Menu.Item>
                  ))}
                  {(peerSplits?.length ?? 0) > 0 && <Menu.Divider />}
                  <Menu.Item
                    leftSection={<ColumnsPlusRight size={13} />}
                    onClick={() => onForwardReply("new", sourceAlias ?? run.providerId, run.providerId, fullReplyText)}
                  >
                    <Text size="xs">В новую панель</Text>
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
            {onFork && run.conversationId && run.status === "succeeded" && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                leftSection={<GitFork size={12} />}
                onClick={() => onFork(run.id)}
                aria-label="Начать ветку с этого сообщения"
              >
                Создать ветку
              </Button>
            )}
            {onRetry && run.status !== "running" && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                leftSection={<ArrowClockwise size={12} />}
                onClick={() => onRetry(run.prompt)}
                aria-label="Повторить запрос"
              >
                Повторить
              </Button>
            )}
          </Group>
        </Group>
      </div>
    </article>
  );
}

interface Props {
  id: string;
  provider: Provider | undefined;
  providers: Provider[];
  config: PaneConfig;
  details: RunDetail[];
  draft: string;
  promptHistory: string[];
  busy: boolean;
  connected: boolean;
  choosingProject: boolean;
  contextCount: number;
  hasSelection: boolean;
  bridge: Bridge | null;
  rpc: RpcCall | undefined;
  cwd: string | null;
  sourceAlias?: string;
  peerSplits?: PeerSplitTarget[];
  missionsById?: Record<string, MissionPlan>;
  recentWorkspaces?: string[];
  onPickProject?: (recentPath?: string) => void;
  onDraftChange: (value: string) => void;
  onSend: (override?: string) => void;
  onConfig: (patch: PaneConfig) => void;
  onCancel: (id: string) => void;
  onRespondApproval?: (runId: string, requestId: string, decision: ApprovalDecision) => Promise<void> | void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
  onApproveMission?: (id: string, options: { autonomous: boolean; stepOverrides: MissionStepOverride[] }) => Promise<void> | void;
  onCancelMission?: (id: string) => Promise<void> | void;
  onForwardReply?: (targetPaneId: string | "new", sourceAlias: string, sourceProviderId: string, replyText: string) => void;
  onNewConversation: () => void;
  onOpenProviders: () => void;
  onRefreshProviders?: () => Promise<void> | void;
  onAttachFile: (path: string) => void;
  onAttachGitDiff: (staged: boolean) => void;
  onAttachTerminal: () => void;
  onForkFromRun?: (runId: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onPreviewDiff?: (request: ApplyPreviewRequest) => void;
  onRunCommand?: (command: string) => void;
}

export function RunPane({
  id, provider, providers, config, details, draft, promptHistory, busy, connected, choosingProject,
  contextCount, hasSelection, bridge, rpc, cwd, sourceAlias, peerSplits, missionsById,
  recentWorkspaces = [], onPickProject,
  onDraftChange, onSend, onConfig, onCancel, onRespondApproval, onRestoreCheckpoint,
  onApproveMission, onCancelMission, onForwardReply,
  onNewConversation, onOpenProviders, onRefreshProviders, onAttachFile, onAttachGitDiff, onAttachTerminal,
  onForkFromRun, onOpenUrl, onOpenFile, onPreviewDiff, onRunCommand,
}: Props) {
  const transcript = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const terminalControls = useRef<TerminalControls | null>(null);
  const stickToEnd = useRef(true);
  const [cursor, setCursor] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [terminalState, setTerminalState] = useState<TerminalStateSnapshot>({ running: false, hasStarted: false, status: "" });

  const last = details.at(-1);
  const lastRun = last?.run;
  const isRunning = lastRun?.status === "running";
  const mode = provider && !provider.structured && provider.terminal ? "terminal" : config.mode ?? "structured";
  const model = resolveModel(provider, config.model);
  const effectiveAccessMode = resolveAccessMode(provider, config.accessMode, Boolean(cwd));
  const terminalArgs = terminalArgsFor(provider, model, config.effort);
  const availableProviders = useMemo(() => providers.filter((item) => item.available), [providers]);

  const slashInput = useSlashInput({
    value: draft,
    onChange: onDraftChange,
    onRunCommand: (commandText) => onSend(commandText),
    onFocusInput: () => inputRef.current?.focus(),
    history: promptHistory,
  });

  const mentionInput = useMentionInput({
    value: draft,
    cursor,
    root: cwd,
    rpc,
    onChange: onDraftChange,
    onAttachFile,
    onAttachGitDiff,
    onAttachTerminal,
    onFocusInput: () => inputRef.current?.focus(),
  });

  const handleTerminalState = useCallback((next: TerminalStateSnapshot) => {
    setTerminalState(next);
  }, []);

  useEffect(() => {
    stickToEnd.current = true;
    setShowJump(false);
  }, [config.conversationId, cwd]);

  useEffect(() => {
    if (stickToEnd.current && transcript.current) {
      transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }, [details]);

  function scrollToBottom() {
    stickToEnd.current = true;
    setShowJump(false);
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }

  const attachedCount = contextCount + (hasSelection ? 1 : 0);
  const canSend = Boolean(
    draft.trim().startsWith("/")
    || ((draft.trim() || attachedCount > 0) && connected && provider?.structured && !busy && !choosingProject),
  );

  return (
    <div className="run-pane">
      <div className="panel-toolbar">
        <ProviderPicker
          value={provider?.id}
          providers={providers}
          onChange={(providerId) => onConfig({ providerId, model: undefined, effort: undefined, mode: "structured" })}
        />
        <ModelPicker
          paneId={id}
          provider={provider}
          configuredModel={config.model}
          onChange={(nextModel) => onConfig({ model: nextModel })}
          onRefresh={connected ? onRefreshProviders : undefined}
        />
        <EffortPicker
          paneId={id}
          provider={provider}
          model={model}
          effort={config.effort}
          onChange={(effort) => onConfig({ effort })}
        />
        {mode === "structured" && (
          <AccessModePicker
            paneId={id}
            provider={provider}
            accessMode={config.accessMode}
            hasWorkspace={Boolean(cwd)}
            onChange={(accessMode) => onConfig({ accessMode })}
          />
        )}
        {mode === "structured" && provider?.supportsPersistentSession && details.length > 0 && (
          <Badge
            size="xs"
            variant="dot"
            color="teal"
            title="Активный сеанс сохраняет контекст и кеш запросов между сообщениями"
            styles={{ label: { textTransform: "none", fontWeight: 500 } }}
          >
            Сеанс
          </Badge>
        )}
        <span className="toolbar-spacer" />

        {mode === "terminal" && provider?.terminal && (
          <Group gap={5} wrap="nowrap">
            {terminalState.status && <span className="terminal-status-inline">{terminalState.status}</span>}
            {terminalState.running ? (
              <Button
                size="compact-xs"
                variant="subtle"
                color="red"
                leftSection={<Stop size={11} weight="fill" />}
                onClick={() => terminalControls.current?.stop()}
              >
                Остановить
              </Button>
            ) : (
              <Button
                size="compact-xs"
                variant="subtle"
                color="brand"
                disabled={!bridge}
                leftSection={<Play size={11} weight="fill" />}
                onClick={() => terminalControls.current?.start()}
              >
                {terminalState.hasStarted ? "Перезапустить" : "Запустить"}
              </Button>
            )}
          </Group>
        )}

        {mode === "structured" && details.length > 0 && !isRunning && (
          <HintTooltip label="Новый чат" shortcut={formatShortcut("new-conversation")}>
            <ActionIcon aria-label="Новый чат" onClick={onNewConversation}>
              <NotePencil size={15} weight="duotone" />
            </ActionIcon>
          </HintTooltip>
        )}

        {provider?.terminal && (
          <HintTooltip
            label={provider.structured ? "Переключить режим терминала" : "Интерактивный терминал"}
            shortcut={provider.structured ? formatShortcut("toggle-terminal") : undefined}
          >
            <ActionIcon
              variant={mode === "terminal" ? "light" : "subtle"}
              color={mode === "terminal" ? "brand" : "gray"}
              aria-label="Режим интерактивного терминала"
              aria-pressed={mode === "terminal"}
              disabled={!provider.structured}
              onClick={() => onConfig({ mode: mode === "terminal" ? "structured" : "terminal" })}
            >
              <TerminalWindow size={15} weight="duotone" />
            </ActionIcon>
          </HintTooltip>
        )}
      </div>

      {mode === "terminal" && provider?.terminal && (
        <TerminalPanel
          key={JSON.stringify([id, provider.id, provider.command, terminalArgs, cwd])}
          bridge={bridge}
          cwd={cwd}
          program={provider.command}
          args={terminalArgs}
          title={model ? `${provider.name} · ${shortModelName(model)}` : provider.name}
          embedded
          autoStart={false}
          controlsRef={terminalControls}
          onStateChange={handleTerminalState}
        />
      )}

      {(mode === "structured" || !provider?.terminal) && (
        <>
          <div className="transcript-wrap">
            <div
              className="transcript-scroll"
              ref={transcript}
              onScroll={(event) => {
                const node = event.currentTarget;
                const nearEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
                stickToEnd.current = nearEnd;
                setShowJump(!nearEnd && details.length > 0);
              }}
            >
              {details.length ? details.map((detail) => (
                <Transcript
                  key={detail.run.id}
                  detail={detail}
                  providers={providers}
                  cwd={cwd}
                  rpc={rpc}
                  missionsById={missionsById}
                  peerSplits={peerSplits}
                  sourceAlias={sourceAlias}
                  onRetry={provider?.structured && !busy ? (prompt) => onSend(prompt) : undefined}
                  onFork={onForkFromRun}
                  onOpenUrl={onOpenUrl}
                  onOpenFile={onOpenFile}
                  onAttachFile={onAttachFile}
                  onPreviewDiff={onPreviewDiff}
                  onRunCommand={onRunCommand}
                  onRespondApproval={onRespondApproval}
                  onRestoreCheckpoint={onRestoreCheckpoint}
                  onApproveMission={onApproveMission}
                  onCancelMission={onCancelMission}
                  onForwardReply={onForwardReply}
                />
              )) : !cwd ? (
                <Stack align="center" justify="center" gap="sm" flex={1} p="lg" ta="center">
                  <Paper withBorder radius="md" p="md" bg="var(--uya-bg-sidebar)" className="welcome-card" maw={400} w="100%">
                    <Stack align="center" gap="xs">
                      <div className="empty-emblem">
                        <ProviderIcon providerId={provider?.id} size={32} framed />
                      </div>
                      <Text size="sm" fw={650}>
                        {provider?.structured ? `${provider.name} подключён` : "Откройте проект"}
                      </Text>
                      <Text size="xs" c="dimmed" lh={1.45}>
                        Откройте папку для поиска по коду, работы с агентами, контрольных точек и параллельных запусков в отдельных ветках.
                      </Text>
                      {onPickProject && (
                        <Button
                          size="xs"
                          color="brand"
                          mt={4}
                          leftSection={<FolderOpen size={14} weight="duotone" />}
                          onClick={() => onPickProject()}
                        >
                          Открыть папку проекта
                        </Button>
                      )}
                      {recentWorkspaces.length > 0 && onPickProject && (
                        <Group gap={5} justify="center" mt={4} wrap="wrap">
                          {recentWorkspaces.slice(0, 4).map((path) => (
                            <Button
                              key={path}
                              size="compact-xs"
                              variant="default"
                              leftSection={<FolderOpen size={11} />}
                              title={path}
                              onClick={() => onPickProject(path)}
                            >
                              {workspaceLabel(path)}
                            </Button>
                          ))}
                        </Group>
                      )}
                      <Group gap="sm" mt={6} justify="center">
                        <Badge size="xs" variant="light" color="gray">
                          {availableProviders.length} {availableProviders.length === 1 ? "provider" : "providers"} ready
                        </Badge>
                        {!provider && (
                          <Button variant="subtle" color="brand" size="compact-xs" onClick={onOpenProviders}>
                            Настроить провайдеры
                          </Button>
                        )}
                      </Group>
                    </Stack>
                  </Paper>
                </Stack>
              ) : (
                <Stack align="center" justify="center" gap="xs" flex={1} p="lg" ta="center">
                  <div className="empty-emblem">
                    <ProviderIcon providerId={provider?.id} size={36} framed />
                  </div>
                  <Text size="sm" fw={600}>
                    {provider?.structured ? `${provider.name} подключён` : "Подключите провайдера"}
                  </Text>
                  <Text size="xs" c="dimmed" maw={360}>
                    {provider?.structured
                      ? `${ACCESS_MODE_META[effectiveAccessMode].label} · ${ACCESS_MODE_META[effectiveAccessMode].hint}.`
                      : "Выберите установленный CLI или локальную модель в настройках провайдеров."}
                  </Text>
                  {provider?.structured && (
                    <Group gap="sm" mt={4} justify="center">
                      <Group gap={5}><Kbd>↵</Kbd><Text size="11px" c="dimmed">Отправить</Text></Group>
                      <Group gap={5}><Kbd>@</Kbd><Text size="11px" c="dimmed">Контекст</Text></Group>
                      <Group gap={5}><Kbd>/</Kbd><Text size="11px" c="dimmed">Команды</Text></Group>
                    </Group>
                  )}
                  {!provider && (
                    <Button variant="subtle" color="brand" size="compact-xs" onClick={onOpenProviders}>
                      Настроить провайдеры
                    </Button>
                  )}
                </Stack>
              )}
            </div>
            {showJump && (
              <Button
                size="compact-xs"
                radius="xl"
                variant="light"
                color="brand"
                className="jump-latest"
                leftSection={<ArrowDown size={12} weight="bold" />}
                onClick={scrollToBottom}
              >
                К последнему ответу
              </Button>
            )}
          </div>

          <div className="pane-composer-wrap">
            <SlashMenu
              commands={slashInput.slashMatches}
              selectedIndex={slashInput.activeSlashIndex}
              onSelect={slashInput.applySlashCommand}
            />
            {!slashInput.slashMatches.length && (
              <MentionMenu
                items={mentionInput.mentionItems}
                selectedIndex={mentionInput.activeMentionIndex}
                onSelect={mentionInput.applyMention}
              />
            )}
            <Paper withBorder radius="md" bg="var(--uya-bg-sidebar)" className="pane-composer-card">
              <form
                className="pane-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canSend) return;
                  slashInput.resetHistory();
                  onSend();
                }}
              >
                <div className="growable-textarea" data-replicated-value={draft}>
                  <textarea
                    ref={inputRef}
                    rows={1}
                    className="pane-input"
                    data-pane-input={id}
                    aria-label={provider ? `Сообщение для ${provider.name}` : "Сообщение в панель"}
                    value={draft}
                    onChange={(event) => {
                      setCursor(event.target.selectionStart ?? event.target.value.length);
                      slashInput.handleChange(event.target.value);
                    }}
                    onClick={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
                    onKeyUp={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
                    onKeyDown={(event) => {
                      if (mentionInput.handleMentionKeyDown(event)) return;
                      slashInput.handleKeyDown(event);
                    }}
                    placeholder={
                      provider?.structured
                        ? `Сообщение для ${provider.name} (${ACCESS_MODE_META[effectiveAccessMode].short})… (@ контекст, / команды)`
                        : "Выберите провайдера для чата…"
                    }
                  />
                </div>
                <Group gap={5} wrap="nowrap" pb={1}>
                  {attachedCount > 0 && (
                    <Badge
                      size="xs"
                      variant="light"
                      color="brand"
                      leftSection={<Files size={11} weight="duotone" />}
                      title="Контекст проекта будет добавлен к следующему запросу"
                    >
                      {attachedCount}
                    </Badge>
                  )}
                  {isRunning && lastRun ? (
                    <HintTooltip label="Остановить запуск" shortcut={formatShortcut("cancel-run")}>
                      <ActionIcon
                        size="sm"
                        variant="light"
                        color="red"
                        aria-label="Остановить запуск"
                        disabled={cancelPending}
                        onClick={async () => {
                          setCancelPending(true);
                          try {
                            await onCancel(lastRun.id);
                          } finally {
                            setCancelPending(false);
                          }
                        }}
                      >
                        <StopCircle size={15} weight="fill" />
                      </ActionIcon>
                    </HintTooltip>
                  ) : (
                    <ActionIcon
                      type="submit"
                      size="sm"
                      variant="filled"
                      color="ink"
                      aria-label={provider ? `Отправить в ${provider.name}` : "Отправить"}
                      disabled={!canSend}
                    >
                      <ArrowUp size={13} weight="bold" />
                    </ActionIcon>
                  )}
                </Group>
              </form>
            </Paper>
          </div>
        </>
      )}
    </div>
  );
}
