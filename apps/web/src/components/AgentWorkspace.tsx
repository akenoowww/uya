import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Badge, Button, Group, Loader, Menu, Modal, Text, UnstyledButton,
} from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import {
  ArrowClockwise, ArrowDown, CaretRight, ChatText, DotsThree, Check, CheckCircle, Copy,
  File, FileArchive, FileCode, FilePdf, FileText, FolderOpen, GitBranch, GitDiff, GitFork, Globe,
  Image, MagnifyingGlass, PencilSimple, Play, Scales, ShieldCheck, Terminal, Trash,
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
  | { seq: number; type: "text"; text: string }
  | { seq: number; type: "thinking"; text: string }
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

function QuietToolIcon({ kind, size = 14 }: { kind: ToolKind; size?: number }) {
  switch (kind) {
    case "read": return <FileText size={size} className="activity-icon" aria-hidden="true" />;
    case "search": return <MagnifyingGlass size={size} className="activity-icon" aria-hidden="true" />;
    case "edit":
    case "write": return <PencilSimple size={size} className="activity-icon edit" aria-hidden="true" />;
    case "shell": return <Terminal size={size} className="activity-icon" aria-hidden="true" />;
    case "fetch": return <Globe size={size} className="activity-icon" aria-hidden="true" />;
    default: return <Wrench size={size} className="activity-icon" aria-hidden="true" />;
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

type ActivityStep = Extract<GroupedEvent, { type: "thinking" | "tool" }>;
type ActivityGroup = { type: "activity"; seq: number; steps: ActivityStep[] };

function groupCompletedSteps(events: GroupedEvent[], running: boolean) {
  const result: (GroupedEvent | ActivityGroup)[] = [];
  let previousSteps: ActivityGroup | undefined;

  for (const event of events) {
    const completedThought = event.type === "thinking" && (!running || event !== events.at(-1));
    const completedTool = event.type === "tool" && (event.meta ? event.meta.status === "done" : !running);
    if (completedThought || completedTool) {
      if (!previousSteps) {
        previousSteps = { type: "activity", seq: event.seq, steps: [] };
        result.push(previousSteps);
      }
      previousSteps.steps.push(event);
    } else {
      previousSteps = undefined;
      result.push(event);
    }
  }
  return result;
}

function summarizeActivitySteps(steps: ActivityStep[]): { label: string; kind: ToolKind } {
  let reads = 0;
  let searches = 0;
  let edits = 0;
  let shells = 0;
  let fetches = 0;

  for (const step of steps) {
    if (step.type !== "tool") continue;
    switch (step.meta?.kind) {
      case "read": reads += 1; break;
      case "search": searches += 1; break;
      case "edit":
      case "write": edits += 1; break;
      case "shell": shells += 1; break;
      case "fetch": fetches += 1; break;
      default: break;
    }
  }

  if (edits > 0 && shells > 0) return { label: "Изменил файлы и выполнил команды", kind: "edit" };
  if (edits > 0) return { label: "Внёс правки в файлы", kind: "edit" };
  if (shells > 0 && (reads > 0 || searches > 0)) return { label: "Проверил проект и команды", kind: "shell" };
  if (shells > 0) return { label: "Выполнил команды", kind: "shell" };
  if (searches > 0 && reads > 0) return { label: "Изучил файлы и поиск", kind: "search" };
  if (searches > 0) return { label: "Выполнил поиск", kind: "search" };
  if (reads > 0) return { label: "Прочитал файлы", kind: "read" };
  if (fetches > 0) return { label: "Проверил внешние источники", kind: "fetch" };
  return { label: "Ход работы", kind: "other" };
}

function QuietToolRow({ text, meta, onOpenFile }: {
  text: string;
  meta?: ToolMeta;
  onOpenFile: (path: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const message = text.trim();
  const label = meta?.summary?.trim() || meta?.command?.trim() || meta?.name ||
    message.split("\n")[0]?.slice(0, 100) || "Действие инструмента";
  const output = meta?.output?.trim() || (message !== label ? message : "");
  const labelContent = (
    <>
      <QuietToolIcon kind={meta?.kind ?? "other"} />
      <span className="activity-label" title={label}>{label}</span>
      {output && <CaretRight size={11} aria-hidden="true" className={opened ? "activity-chevron expanded" : "activity-chevron"} />}
    </>
  );

  return (
    <div className="quiet-tool-row">
      <div className="quiet-tool-head">
        {output ? (
          <UnstyledButton className="quiet-tool-trigger" aria-expanded={opened} onClick={() => setOpened(!opened)}>
            {labelContent}
          </UnstyledButton>
        ) : <span className="quiet-tool-trigger">{labelContent}</span>}
        {meta?.path && (
          <UnstyledButton className="quiet-file-link" title={meta.path} onClick={() => onOpenFile(meta.path!)}>
            {workspaceLabel(meta.path)}
          </UnstyledButton>
        )}
        {meta?.status === "running" && <Loader size={11} aria-label="Выполняется" />}
        {meta?.status === "error" && <Text size="xs" c="var(--uya-danger)">Ошибка</Text>}
      </div>
      {opened && output && <pre className="quiet-tool-output">{output}</pre>}
    </div>
  );
}

function ActivityStepRow({
  step,
  onOpenFile,
  active,
  nested,
}: {
  step: ActivityStep;
  onOpenFile: (path: string) => void;
  active?: boolean;
  nested?: boolean;
}) {
  if (step.type === "tool") return <QuietToolRow text={step.text} meta={step.meta} onOpenFile={onOpenFile} />;
  const bodyText = step.text.trim();
  return (
    <details className="agent-activity agent-thinking">
      <summary>
        {nested && <ChatText size={14} className="activity-icon" aria-hidden="true" />}
        <span className={active ? "activity-summary-label pulsing" : "activity-summary-label"}>
          {active ? "Рассуждение…" : "Рассуждение"}
        </span>
        <CaretRight size={11} aria-hidden="true" className="activity-chevron" />
      </summary>
      {bodyText && <div className="activity-thinking-body">{bodyText}</div>}
    </details>
  );
}

function ActivitySequence({ steps, onOpenFile }: { steps: ActivityStep[]; onOpenFile: (path: string) => void }) {
  if (steps.length === 1) return <ActivityStepRow step={steps[0]} onOpenFile={onOpenFile} />;
  const summary = summarizeActivitySteps(steps);
  return (
    <details className="agent-activity">
      <summary>
        <QuietToolIcon kind={summary.kind} />
        <span className="activity-summary-label">{summary.label}</span>
        <span className="activity-count">{steps.length}</span>
        <CaretRight size={11} aria-hidden="true" className="activity-chevron" />
      </summary>
      <div className="activity-steps">
        {steps.map((step) => <ActivityStepRow key={step.seq} step={step} onOpenFile={onOpenFile} nested />)}
      </div>
    </details>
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
  const visibleGroups = useMemo(() => groupCompletedSteps(groups, run.status === "running"), [groups, run.status]);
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
          {visibleGroups.map((group) => {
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
            if (group.type === "activity") {
              return <ActivitySequence key={group.seq} steps={group.steps} onOpenFile={openFileInApp} />;
            }
            const isActiveThinking = group.type === "thinking" && run.status === "running" && group === visibleGroups.at(-1);
            return <ActivityStepRow key={group.seq} step={group} onOpenFile={openFileInApp} active={isActiveThinking} />;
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
          <Group gap={2} mt={8} className="agent-turn-actions" role="group" aria-label="Действия с ответом">
            {fullReplyText && (
              <UnstyledButton className="turn-icon-action" onClick={() => clipboard.copy(fullReplyText)}
                aria-label={clipboard.copied ? "Ответ скопирован" : "Копировать ответ"} title="Копировать ответ">
                {clipboard.copied ? <Check size={15} color="var(--uya-positive)" /> : <Copy size={15} />}
              </UnstyledButton>
            )}
            <UnstyledButton className="turn-icon-action" onClick={() => void retryAgentRun(run)}
              aria-label="Повторить запрос" title="Повторить запрос">
              <ArrowClockwise size={15} />
            </UnstyledButton>
            <Menu position="bottom-start" withinPortal>
              <Menu.Target>
                <UnstyledButton className="turn-icon-action" aria-label="Другие действия с ответом" title="Другие действия с ответом">
                  <DotsThree size={17} weight="bold" />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                {run.prompt && (
                  <Menu.Item leftSection={<PencilSimple size={14} />} onClick={() => editPromptInComposer(run.prompt)}>
                    Изменить запрос
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<GitFork size={14} />} onClick={() => void forkAgentThread(run.id)}>
                  Ответвить чат
                </Menu.Item>
                {(elapsedMs > 0 || run.outputTokens !== undefined) && (
                  <>
                    <Menu.Divider />
                    <Menu.Label>
                      {[
                        elapsedMs > 0 && formatDurationCompact(elapsedMs),
                        run.outputTokens !== undefined && `Токены ответа: ${run.outputTokens.toLocaleString("ru")}`,
                      ].filter(Boolean).join(" · ")}
                    </Menu.Label>
                  </>
                )}
              </Menu.Dropdown>
            </Menu>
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

export function AgentWorkspace({ children }: { children: ReactNode }) {
  const { pickProject } = useWorkbench();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const {
    workspace, providers, workMode, activeConversationId, offerProject,
    paneRuns, details, missionsById, activeArena, raceRunIds, highlightedCallId,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    offerProject: Boolean(state.bridge && !state.choosingProject && !state.workspace &&
      !state.recentWorkspaces.length && !state.history.length && !state.allConversations.length),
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
    <main className={`agent-main${!hasContent ? " agent-main-start" : ""}`}>
      {hasContent ? (
        <div className="agent-canvas-wrap">
          <div
            ref={scrollRef}
            className="agent-canvas-scroll"
            onScroll={(event) => {
              const el = event.currentTarget;
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
              stickToEnd.current = nearBottom;
              setShowJump(!nearBottom);
            }}
          >
            {showRace ? <RaceView /> : (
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
      ) : (
        <div className="agent-welcome">
          <UyaBrandMark size={40} />
          <h1>С чего начнём?</h1>
        </div>
      )}
      {children}
      {!hasContent && offerProject && (
        <div className="agent-first-project">
          <UnstyledButton className="composer-chip" onClick={() => void pickProject()}>
            <FolderOpen size={15} aria-hidden="true" />
            Открыть существующий проект…
          </UnstyledButton>
        </div>
      )}
    </main>
  );
}
