import { useEffect, useMemo, useRef, useState } from "react";
import {
  Badge, Button, Collapse, Group, Loader, Menu, Modal, Text, UnstyledButton,
} from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import {
  ArrowClockwise, ArrowDown, CaretDown, CaretRight, ChatCircle, Check, CheckCircle, Copy,
  File, FileArchive, FileCode, FilePdf, FileText, FolderOpen, GitBranch, GitDiff, GitFork, Globe,
  Image, Lightning, MagnifyingGlass, PencilSimple, Play, Scales, ShieldCheck, Terminal, Trash,
  Wrench, X, XCircle,
} from "@phosphor-icons/react";
import type {
  ApprovalDecision, ApprovalRequest, ArtifactItem, MissionPlan, Provider, RunAttachmentSummary,
  RunDetail, RunEvent, SynapseCallInfo, ToolKind, ToolMeta,
} from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { ArtifactCard } from "./ArtifactCard";
import { ChangedFilesCard } from "./ChangedFilesCard";
import { MarkdownView } from "./MarkdownView";
import { MissionCard } from "./MissionCard";
import { ProviderIcon, UyaBrandMark } from "./ProviderIcon";
import { SynapseCallCard } from "./SynapseCallCard";
import { formatBytesCompact, workspaceAttachmentPath } from "../fileAttachments";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, formatDurationCompact, shortModelName, workspaceLabel,
} from "../workbenchStore";
import type { RunMediaPreview } from "../workbenchStore";

type GroupedEvent =
  | { seq: number; type: "text" | "thinking"; text: string }
  | { seq: number; type: "tool"; text: string; meta?: ToolMeta }
  | { seq: number; type: "synapse_call"; call: SynapseCallInfo }
  | { seq: number; type: "artifact"; artifact: ArtifactItem }
  | { seq: number; type: "mission_proposed"; mission: MissionPlan };

function groupRunEvents(events: RunEvent[]): GroupedEvent[] {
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
        const existing = groups[toolIndexById.get(toolId)!];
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

function QuietToolIcon({ kind }: { kind: ToolKind }) {
  switch (kind) {
    case "read": return <FileText size={12} color="var(--uya-text-muted)" />;
    case "search": return <MagnifyingGlass size={12} color="var(--uya-text-muted)" />;
    case "edit":
    case "write": return <PencilSimple size={12} color="var(--uya-positive)" />;
    case "shell": return <Terminal size={12} color="var(--uya-text-muted)" />;
    case "fetch": return <Globe size={12} color="var(--uya-text-muted)" />;
    default: return <Wrench size={12} color="var(--uya-text-muted)" />;
  }
}

function UserAttachmentsView({
  attachments,
  previews,
  onOpenFile,
}: {
  attachments: readonly RunAttachmentSummary[] | undefined;
  previews: readonly RunMediaPreview[] | undefined;
  onOpenFile: (path: string) => void;
}) {
  const [lightbox, setLightbox] = useState<RunMediaPreview | null>(null);
  const previewList = previews ?? [];
  const summaryList = attachments ?? [];
  const previewNames = new Set(previewList.map((item) => item.name));
  const chips = summaryList.filter((item) => !(item.kind === "image" && previewNames.has(item.name)));

  if (!previewList.length && !chips.length) return null;

  return (
    <>
      <div className="user-bubble-attachments">
        {previewList.length > 0 && (
          <div className="user-bubble-media-grid">
            {previewList.map((item, idx) => (
              <button
                key={`${item.name}-${idx}`}
                type="button"
                className="user-bubble-media-thumb"
                title={item.name}
                onClick={() => setLightbox(item)}
                aria-label={`Открыть изображение ${item.name}`}
              >
                <img src={item.previewUrl} alt={item.name} />
              </button>
            ))}
          </div>
        )}
        {chips.length > 0 && (
          <div className="user-bubble-file-chips">
            {chips.map((item, idx) => {
              const workspacePath = workspaceAttachmentPath(item);
              const isArchive = /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i.test(item.name);
              const icon = item.kind === "image"
                ? <Image size={12} color="var(--uya-info)" />
                : item.kind === "document"
                  ? <FilePdf size={12} color="var(--uya-danger)" />
                  : isArchive
                    ? <FileArchive size={12} color="var(--uya-warning)" />
                    : workspacePath
                      ? <FileCode size={12} color="var(--uya-info)" />
                      : item.kind === "file"
                        ? <File size={12} color="var(--uya-text-muted)" />
                        : item.name.startsWith("@terminal")
                          ? <Terminal size={12} color="var(--uya-positive)" />
                          : item.name.startsWith("@git")
                            ? <GitDiff size={12} color="var(--uya-accent-text)" />
                            : <FileText size={12} color="var(--uya-text-muted)" />;
              const label = workspacePath ? workspaceLabel(workspacePath) : item.name;
              const sizeText = typeof item.bytes === "number" && item.bytes > 0 ? formatBytesCompact(item.bytes) : null;
              return workspacePath ? (
                <button
                  key={`${item.name}-${idx}`}
                  type="button"
                  className="user-bubble-chip clickable"
                  title={item.path}
                  onClick={() => onOpenFile(workspacePath)}
                >
                  {icon}
                  <span>{label}</span>
                  {sizeText && <span className="user-bubble-chip-meta">{sizeText}</span>}
                </button>
              ) : (
                <span key={`${item.name}-${idx}`} className="user-bubble-chip" title={item.path ?? item.name}>
                  {icon}
                  <span>{label}</span>
                  {sizeText && <span className="user-bubble-chip-meta">{sizeText}</span>}
                </span>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        opened={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox?.name ?? ""}
        size="lg"
        centered
      >
        {lightbox && (
          <div className="attachment-lightbox-body">
            <img src={lightbox.previewUrl} alt={lightbox.name} className="attachment-lightbox-img" />
          </div>
        )}
      </Modal>
    </>
  );
}

function QuietToolRow({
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

  return (
    <div className="quiet-tool-row">
      <div className="quiet-tool-head">
        <UnstyledButton
          className="quiet-tool-trigger"
          onClick={() => { if (hasDetail) setOpened((v) => !v); }}
          style={{ cursor: hasDetail ? "pointer" : "default" }}
        >
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <QuietToolIcon kind={meta.kind} />
            <Text size="xs" ff={meta.kind === "shell" ? "monospace" : undefined} c="dimmed" truncate="end" title={label}>
              {label}
            </Text>
          </Group>
        </UnstyledButton>

        <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
          {meta.path && onOpenFile && (
            <UnstyledButton className="quiet-file-link" onClick={() => onOpenFile(meta.path!)}>
              {workspaceLabel(meta.path)}
            </UnstyledButton>
          )}
          {meta.status === "running" ? (
            <Loader size={10} />
          ) : meta.status === "error" ? (
            <Text size="xs" c="var(--uya-danger)">ошибка</Text>
          ) : (
            <Check size={11} weight="bold" color="var(--uya-positive)" />
          )}
          {hasDetail && (
            opened ? <CaretDown size={10} color="var(--uya-text-subtle)" /> : <CaretRight size={10} color="var(--uya-text-subtle)" />
          )}
        </Group>
      </div>
      {hasDetail && (
        <Collapse expanded={opened}>
          <pre className="quiet-tool-output">{detailText}</pre>
        </Collapse>
      )}
    </div>
  );
}

function QuietThinkingRow({ text }: { text: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <div className="quiet-tool-row">
      <UnstyledButton className="quiet-tool-head" style={{ width: "100%" }} onClick={() => setOpened((v) => !v)}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          {opened ? <CaretDown size={10} color="var(--uya-text-subtle)" /> : <CaretRight size={10} color="var(--uya-text-subtle)" />}
          <Lightning size={12} color="var(--uya-text-muted)" />
          <Text size="xs" c="dimmed">Рассуждение</Text>
          {!opened && (
            <Text size="xs" c="dimmed" truncate="end" style={{ opacity: 0.6 }}>
              {text.split("\n")[0]}
            </Text>
          )}
        </Group>
      </UnstyledButton>
      <Collapse expanded={opened}>
        <pre className="quiet-tool-output">{text}</pre>
      </Collapse>
    </div>
  );
}

function InlineApprovalCard({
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
    <div className="inline-approval-box" role="alert">
      <Group justify="space-between" gap={8} mb={6} wrap="nowrap">
        <Group gap={7} wrap="nowrap" style={{ minWidth: 0 }}>
          <ShieldCheck size={15} weight="duotone" color="var(--uya-warning)" />
          <Text size="xs" fw={600} truncate="end">{request.title || `Подтвердить ${request.toolName}`}</Text>
        </Group>
        <Text size="xs" c="dimmed">{request.toolKind}</Text>
      </Group>
      {(request.command || request.path || request.detail) && (
        <pre className="approval-detail">{request.command ?? request.path ?? request.detail}</pre>
      )}
      <Group gap={6} mt={8} wrap="wrap">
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
          Разрешить для задачи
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
    </div>
  );
}

function AgentTurn({
  detail,
  isLastTurn,
  providers,
  missionsById,
  highlightedCallId,
}: {
  detail: RunDetail;
  isLastTurn: boolean;
  providers: Provider[];
  missionsById: Record<string, MissionPlan>;
  highlightedCallId: string | null;
}) {
  const {
    core, openFileInApp, openDiffInApp, openExternalUrl, attachFile,
    previewDiffFromCode, runInTerminal, setRightPanelView, openSubagentTab,
    forkAgentThread, editPromptInComposer, retryAgentRun,
  } = useWorkbench();
  const { cwd, rpc, gitChanges, mediaPreviews } = useWorkbenchState(useShallow((state) => ({
    cwd: state.workspace?.path ?? null,
    rpc: state.bridge?.rpc,
    gitChanges: state.gitChanges,
    mediaPreviews: state.runMediaPreviews[detail.run.id],
  })));
  const clipboard = useClipboard({ timeout: 1500 });
  const { run, events } = detail;

  const groups = useMemo(() => groupRunEvents(events), [events]);
  const hasText = groups.some((g) => g.type === "text");
  const hasArtifactOrMission = groups.some((g) => g.type === "artifact" || g.type === "mission_proposed");
  const hasToolError = groups.some((g) => g.type === "tool" && g.meta?.status === "error");
  const fullReplyText = useMemo(
    () => groups.flatMap((g) => g.type === "text" ? [g.text] : []).join(""),
    [groups],
  );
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

  const providerName = run.providerName ?? providers.find((p) => p.id === run.providerId)?.name ?? run.providerId;
  const elapsedMs = run.finishedAt ? Math.max(1, run.finishedAt - run.startedAt) : 0;
  const showChangedCard = run.status !== "running" && (Boolean(run.checkpointId) || (isLastTurn && gitChanges.length > 0));

  const hasBubbleAttachments = Boolean((run.attachments && run.attachments.length > 0) || (mediaPreviews && mediaPreviews.length > 0));

  return (
    <article className="agent-turn">
      <div className="agent-user-row">
        <div className="agent-user-bubble">
          {hasBubbleAttachments && (
            <UserAttachmentsView
              attachments={run.attachments}
              previews={mediaPreviews}
              onOpenFile={(path) => openFileInApp(path)}
            />
          )}
          {run.prompt && <div className="agent-user-prompt-text">{run.prompt}</div>}
          {!run.prompt && !hasBubbleAttachments && <div className="agent-user-prompt-text">(вложение)</div>}
        </div>
      </div>

      <div className="agent-assistant-block">
        <Group gap={7} mb={6} wrap="nowrap">
          <ProviderIcon providerId={run.providerId} size={15} framed={false} />
          <Text size="xs" fw={500} c="var(--uya-text-primary)">{providerName}</Text>
          {run.model && (
            <Text size="xs" c="dimmed">{shortModelName(run.model)}</Text>
          )}
          {run.status === "running" && <Loader size={10} />}
        </Group>

        <div className="agent-stream-events">
          {groups.map((group) => {
            if (group.type === "text") {
              return (
                <MarkdownView
                  key={group.seq}
                  text={group.text}
                  onOpenUrl={(url) => void openExternalUrl(url)}
                  onOpenFile={(path, line) => openFileInApp(path, line)}
                  onPreviewDiff={previewDiffFromCode}
                  onRunCommand={runInTerminal}
                />
              );
            }
            if (group.type === "synapse_call") {
              return (
                <SynapseCallCard
                  key={group.seq}
                  call={group.call}
                  callerProviderId={run.providerId}
                  callerName={providerName}
                  highlighted={highlightedCallId === group.call.id}
                  onOpenSubagent={(call) => openSubagentTab({
                    id: call.subagentId ?? call.id,
                    title: call.title ?? call.providerName ?? call.target,
                    providerId: call.providerId,
                    childRunIds: call.childRunId ? [call.childRunId] : [],
                  })}
                  onOpenFile={(path, line) => openFileInApp(path, line)}
                  onOpenUrl={(url) => void openExternalUrl(url)}
                  onPreviewDiff={previewDiffFromCode}
                  onRunCommand={runInTerminal}
                />
              );
            }
            if (group.type === "mission_proposed") {
              return (
                <MissionCard
                  key={group.seq}
                  mission={missionsById[group.mission.id] ?? group.mission}
                  providers={providers}
                  onApprove={core.approveMission}
                  onCancel={core.cancelMission}
                />
              );
            }
            if (group.type === "artifact") {
              return (
                <ArtifactCard
                  key={group.seq}
                  artifact={group.artifact}
                  workspacePath={cwd}
                  rpc={rpc}
                  onOpenFile={(path) => openFileInApp(path)}
                  onAttachFile={attachFile}
                />
              );
            }
            if (group.type === "tool" && group.meta) {
              return (
                <QuietToolRow
                  key={group.seq}
                  text={group.text}
                  meta={group.meta}
                  onOpenFile={(path, line) => openFileInApp(path, line)}
                />
              );
            }
            if (group.type === "thinking") {
              return <QuietThinkingRow key={group.seq} text={group.text} />;
            }
            return null;
          })}

          {pendingApprovals.map((req) => (
            <InlineApprovalCard
              key={req.requestId}
              request={req}
              onRespond={(requestId, decision) => core.respondApproval(run.id, requestId, decision)}
            />
          ))}

          {!hasText && pendingApprovals.length === 0 && run.status === "running" && (
            <Group gap={8} py={6}>
              <Loader size={12} type="dots" />
              <Text size="xs" c="dimmed">
                {groups.length ? "Модели работают…" : "Думает над задачей…"}
              </Text>
            </Group>
          )}

          {run.error && (
            <Text size="xs" c="var(--uya-danger)" mt={6} role="status">{run.error}</Text>
          )}

          {run.status !== "running" && !hasText && !run.error && !hasArtifactOrMission && (
            <Text size="xs" c={hasToolError ? "var(--uya-danger)" : "dimmed"} mt={6} role="status">
              {hasToolError && run.accessMode === "isolated"
                ? "Модель завершила ход без ответа: в режиме «Без проекта» запуск команд отключён. Нажмите «Повторить» или откройте папку проекта."
                : hasToolError
                  ? "Модель завершила ход без ответа после ошибки инструмента. Нажмите «Повторить»."
                  : run.status === "cancelled"
                    ? "Запуск остановлен."
                    : "Модель завершила ход без текстового ответа."}
            </Text>
          )}
        </div>

        {showChangedCard && (
          <ChangedFilesCard
            files={isLastTurn ? gitChanges : []}
            checkpointId={run.checkpointId}
            onReviewDiff={(path, staged) => openDiffInApp({ mode: "git", path, staged })}
            onOpenAllChanges={() => setRightPanelView("git")}
            onRestoreCheckpoint={core.restoreCheckpoint}
          />
        )}

        {run.status !== "running" && (
          <Group gap={10} mt={8} className="agent-turn-actions">
            {fullReplyText && (
              <UnstyledButton className="turn-icon-action" onClick={() => clipboard.copy(fullReplyText)} title="Копировать ответ">
                <Group gap={4} wrap="nowrap">
                  {clipboard.copied ? <Check size={12} color="var(--uya-positive)" /> : <Copy size={12} />}
                  <Text size="11px">{clipboard.copied ? "Скопировано" : "Копировать"}</Text>
                </Group>
              </UnstyledButton>
            )}
            {run.prompt && (
              <UnstyledButton className="turn-icon-action" onClick={() => editPromptInComposer(run.prompt)} title="Изменить и отправить заново">
                <Group gap={4} wrap="nowrap">
                  <PencilSimple size={12} />
                  <Text size="11px">Изменить</Text>
                </Group>
              </UnstyledButton>
            )}
            <UnstyledButton className="turn-icon-action" onClick={() => void forkAgentThread(run.id)} title="Ответвить новый чат от этого шага">
              <Group gap={4} wrap="nowrap">
                <GitFork size={12} />
                <Text size="11px">Ответвить</Text>
              </Group>
            </UnstyledButton>
            <UnstyledButton className="turn-icon-action" onClick={() => void retryAgentRun(run)} title="Повторить запрос">
              <Group gap={4} wrap="nowrap">
                <ArrowClockwise size={12} />
                <Text size="11px">Повторить</Text>
              </Group>
            </UnstyledButton>
            <span className="toolbar-spacer" />
            {elapsedMs > 0 && <Text size="11px" c="dimmed" ff="monospace">{formatDurationCompact(elapsedMs)}</Text>}
            {run.outputTokens !== undefined && (
              <Text size="11px" c="dimmed" ff="monospace">{run.outputTokens.toLocaleString()} tok</Text>
            )}
          </Group>
        )}
      </div>
    </article>
  );
}

function RaceView() {
  const {
    core, openDiffInApp, openFileInApp, openExternalUrl, previewDiffFromCode, runInTerminal, judgeDialog,
  } = useWorkbench();
  const [busyApply, setBusyApply] = useState<string | null>(null);
  const { activeArena, raceRunIds, details, verifyPresets } = useWorkbenchState(useShallow((state) => ({
    activeArena: state.activeArena,
    raceRunIds: state.raceRunIds,
    details: state.details,
    verifyPresets: state.verifyPresets,
  })));

  const raceDetails = useMemo(
    () => raceRunIds.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d)),
    [raceRunIds, details],
  );
  const defaultVerify = verifyPresets[0]?.command ?? "bun test";
  const promptText = activeArena?.prompt ?? raceDetails[0]?.run.prompt ?? "";

  if (!activeArena && raceDetails.length === 0) return null;

  return (
    <div className="race-canvas">
      {promptText && (
        <div className="agent-user-row">
          <div className="agent-user-bubble">{promptText}</div>
        </div>
      )}

      <div className="race-toolbar-strip">
        <Group gap={8} wrap="wrap">
          <Text size="12px" fw={560} c="var(--uya-text-primary)">
            {activeArena ? `Сравнение в изолированных ветках (${activeArena.slots.length})` : `Параллельное сравнение (${raceDetails.length})`}
          </Text>
          {activeArena && (
            <Text size="11px" c="dimmed" ff="monospace">
              от {activeArena.baseBranch}
            </Text>
          )}
        </Group>

        <Group gap={6} wrap="wrap">
          {activeArena && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<Play size={11} weight="fill" />}
              onClick={() => {
                for (const slot of activeArena.slots) {
                  if (slot.status !== "running") void core.startVerify(defaultVerify, { arenaId: activeArena.id, arenaSlotId: slot.id });
                }
              }}
            >
              Проверить тестами все
            </Button>
          )}
          <Button
            size="compact-xs"
            variant="default"
            leftSection={<Scales size={12} weight="regular" />}
            onClick={() => judgeDialog.current?.()}
          >
            Спросить судью
          </Button>
          {activeArena && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="red"
              leftSection={<Trash size={12} />}
              onClick={() => void core.discardArena(activeArena.id)}
            >
              Сбросить
            </Button>
          )}
        </Group>
      </div>

      <div className="race-cards-grid">
        {activeArena ? activeArena.slots.map((slot, idx) => {
          const detail = slot.runId ? details[slot.runId] : undefined;
          const reply = detail
            ? detail.events.flatMap((e) => e.type === "text" ? [e.text] : []).join("").trim()
            : "";
          const verifyStatus = slot.verify?.status;

          return (
            <div key={slot.id} className="race-contender-card">
              <Group justify="space-between" gap={8} mb={8} wrap="nowrap">
                <Group gap={7} wrap="nowrap" style={{ minWidth: 0 }}>
                  <ProviderIcon providerId={slot.providerId} size={15} framed={false} />
                  <div style={{ minWidth: 0 }}>
                    <Text size="xs" fw={600} truncate="end">{slot.providerName}</Text>
                    <Text size="xs" c="dimmed">Ветка #{idx + 1}</Text>
                  </div>
                </Group>
                <Group gap={6} wrap="nowrap">
                  {verifyStatus === "passed" && (
                    <Badge size="xs" variant="light" color="teal" leftSection={<CheckCircle size={10} weight="fill" />}>
                      Тесты ✓
                    </Badge>
                  )}
                  {verifyStatus === "failed" && (
                    <Badge size="xs" variant="light" color="red" leftSection={<XCircle size={10} weight="fill" />}>
                      Тесты ✗
                    </Badge>
                  )}
                  {slot.status === "running" && <Loader size={11} />}
                </Group>
              </Group>

              <div className="race-contender-body">
                {reply ? (
                  <MarkdownView
                    text={reply}
                    onOpenUrl={(url) => void openExternalUrl(url)}
                    onOpenFile={(path, line) => openFileInApp(path, line)}
                    onPreviewDiff={previewDiffFromCode}
                    onRunCommand={runInTerminal}
                  />
                ) : slot.status === "running" ? (
                  <Group gap={7} py={8}>
                    <Loader size={11} type="dots" />
                    <Text size="xs" c="dimmed">Пишет решение в изолированной ветке…</Text>
                  </Group>
                ) : (
                  <Text size="xs" c="dimmed">Завершено без текстового комментария.</Text>
                )}
              </div>

              {slot.files.length > 0 && (
                <div className="race-contender-files">
                  {slot.files.slice(0, 4).map((f) => (
                    <UnstyledButton
                      key={f.path}
                      className="race-file-row"
                      onClick={() => openDiffInApp({
                        mode: "arena",
                        arenaId: activeArena.id,
                        arenaSlotId: slot.id,
                        arenaLabel: slot.providerName,
                        path: f.path,
                      })}
                    >
                      <Text size="11px" ff="monospace" c="dimmed" truncate="end">{f.path}</Text>
                      <Text size="11px" ff="monospace" style={{ flexShrink: 0 }}>
                        <span style={{ color: "var(--uya-positive)" }}>+{f.additions}</span>{" "}
                        <span style={{ color: "var(--uya-danger)" }}>-{f.deletions}</span>
                      </Text>
                    </UnstyledButton>
                  ))}
                </div>
              )}

              <Group justify="space-between" gap={6} pt={10} mt="auto" className="race-contender-foot">
                <Group gap={4}>
                  {slot.files.length > 0 && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<GitDiff size={12} />}
                      onClick={() => openDiffInApp({
                        mode: "arena",
                        arenaId: activeArena.id,
                        arenaSlotId: slot.id,
                        arenaLabel: slot.providerName,
                        path: slot.files[0].path,
                      })}
                    >
                      Diff ({slot.files.length})
                    </Button>
                  )}
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    disabled={slot.status === "running"}
                    onClick={() => void core.startVerify(defaultVerify, { arenaId: activeArena.id, arenaSlotId: slot.id })}
                  >
                    Тест
                  </Button>
                </Group>

                <Menu position="top-end" width={230}>
                  <Menu.Target>
                    <Button
                      size="compact-xs"
                      variant="filled"
                      color="ink"
                      loading={busyApply === slot.id}
                      disabled={slot.filesChanged === 0 || slot.status === "running"}
                    >
                      Применить
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      onClick={() => {
                        setBusyApply(slot.id);
                        void core.applyArenaSlot(activeArena.id, slot.id, "workspace").finally(() => setBusyApply(null));
                      }}
                    >
                      Применить в проект (с откатом)
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<GitBranch size={12} />}
                      onClick={() => {
                        setBusyApply(slot.id);
                        void core.applyArenaSlot(activeArena.id, slot.id, "branch").finally(() => setBusyApply(null));
                      }}
                    >
                      Сохранить как Git-ветку
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              </Group>
            </div>
          );
        }) : raceDetails.map((detail) => {
          const reply = detail.events.flatMap((e) => e.type === "text" ? [e.text] : []).join("").trim();
          return (
            <div key={detail.run.id} className="race-contender-card">
              <Group justify="space-between" mb={8}>
                <Group gap={7}>
                  <ProviderIcon providerId={detail.run.providerId} size={15} framed={false} />
                  <Text size="xs" fw={600}>{detail.run.providerName ?? detail.run.providerId}</Text>
                </Group>
                {detail.run.status === "running" && <Loader size={11} />}
              </Group>
              <div className="race-contender-body">
                {reply ? (
                  <MarkdownView
                    text={reply}
                    onOpenUrl={(url) => void openExternalUrl(url)}
                    onOpenFile={(path, line) => openFileInApp(path, line)}
                    onPreviewDiff={previewDiffFromCode}
                    onRunCommand={runInTerminal}
                  />
                ) : (
                  <Text size="12px" c="dimmed">Ожидание ответа…</Text>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AgentWorkspace() {
  const { pickProject, closeProject } = useWorkbench();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const {
    workspace, recentWorkspaces, providers, workMode, activeConversationId,
    paneRuns, details, missionsById, activeArena, raceRunIds, highlightedCallId,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    providers: state.providers,
    workMode: state.workMode,
    activeConversationId: state.activeConversationId,
    paneRuns: state.paneRuns,
    details: state.details,
    missionsById: state.missionsById,
    activeArena: state.activeArena,
    raceRunIds: state.raceRunIds,
    highlightedCallId: state.highlightedCallId,
  })));

  const root = workspace?.path ?? null;
  const threadRuns = useMemo(() => {
    const ids = paneRuns[conversationKey(root, activeConversationId)] ?? [];
    return ids.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
  }, [paneRuns, root, activeConversationId, details]);

  const showRace = workMode === "race" && (Boolean(activeArena && activeArena.status === "active") || raceRunIds.length > 0);
  const hasContent = showRace || threadRuns.length > 0;

  useEffect(() => {
    stickToEnd.current = true;
    setShowJump(false);
  }, [activeConversationId, root, workMode]);

  useEffect(() => {
    if (stickToEnd.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [threadRuns, activeArena]);

  return (
    <div className="agent-canvas-wrap">
      <div
        ref={scrollRef}
        className="agent-canvas-scroll"
        onScroll={(event) => {
          const el = event.currentTarget;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
          stickToEnd.current = nearBottom;
          setShowJump(!nearBottom && hasContent);
        }}
      >
        {showRace ? (
          <RaceView />
        ) : threadRuns.length > 0 ? (
          <div className="agent-thread-column">
            {threadRuns.map((detail, idx) => (
              <AgentTurn
                key={detail.run.id}
                detail={detail}
                isLastTurn={idx === threadRuns.length - 1}
                providers={providers}
                missionsById={missionsById}
                highlightedCallId={highlightedCallId}
              />
            ))}
          </div>
        ) : (
          <div className="agent-empty-state">
            <div className="empty-minimal-center">
              <UyaBrandMark size={38} />
              <h1 className="empty-prompt-heading">
                {workspace ? "Что создадим в " : "Над чем поработаем "}
                <Menu position="bottom" width={260}>
                  <Menu.Target>
                    <button type="button" className="empty-project-trigger">
                      {workspace ? workspace.name : "без проекта"}
                    </button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      leftSection={<ChatCircle size={14} />}
                      rightSection={!workspace ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                      onClick={() => void closeProject()}
                    >
                      Без проекта
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<FolderOpen size={14} />}
                      onClick={() => void pickProject()}
                    >
                      Открыть папку…
                    </Menu.Item>
                    {recentWorkspaces.length > 0 && (
                      <>
                        <Menu.Divider />
                        <Menu.Label>Недавние проекты</Menu.Label>
                        {recentWorkspaces.slice(0, 6).map((path) => (
                          <Menu.Item
                            key={path}
                            leftSection={<FolderOpen size={13} />}
                            rightSection={workspace?.path === path ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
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
                ?
              </h1>
            </div>
          </div>
        )}
      </div>

      {showJump && (
        <Button
          size="compact-xs"
          radius="xl"
          variant="default"
          className="jump-latest-quiet"
          leftSection={<ArrowDown size={12} weight="bold" />}
          onClick={() => {
            stickToEnd.current = true;
            setShowJump(false);
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }}
        >
          Вниз
        </Button>
      )}
    </div>
  );
}
