import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Badge, Button, Group, Loader, Menu, Modal, Text, TextInput, UnstyledButton, VisuallyHidden,
} from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import {
  ArrowBendUpRight, ArrowClockwise, ArrowDown, CaretRight, ChatText, Check, CheckCircle, Copy, DotsThree,
  File, FileArchive, FileCode, FilePdf, FileText, GitBranch, GitDiff, GitFork, Globe, Image, Kanban,
  MagnifyingGlass, PencilSimple, Play, Scales, Terminal, Trash, Wrench, XCircle,
} from "@phosphor-icons/react";
import type {
  ArtifactItem, MissionPlan, Provider, RunAttachmentSummary, RunDetail, RunEvent, SynapseCallInfo, ToolKind, ToolMeta,
} from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { pendingApprovalsFor, pendingInputsFor } from "../approvals";
import { reviewEntries } from "../editorTabs";
import { workspaceAttachmentPath } from "../fileAttachments";
import { formatBytesCompact, formatDurationCompact } from "../formatters";
import { isModelFailure } from "../modelRecovery";
import { toolActivity } from "../toolActivity";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import { conversationKey, shortModelName, workspaceLabel } from "../workbenchStore";
import type { RunMediaPreview } from "../workbenchStore";
import { ApprovalList } from "./ApprovalCard";
import { ArtifactCard } from "./ArtifactCard";
import { ChangedFilesCard } from "./ChangedFilesCard";
import { ConversationTurns } from "./ConversationTurns";
import { extractRunReplyText } from "./JudgeModal";
import { MarkdownView } from "./MarkdownView";
import { MissionCard } from "./MissionCard";
import { ModelRecovery } from "./ModelRecovery";
import { PromptStarters } from "./PromptStarters";
import { ProviderIcon } from "./ProviderIcon";
import { RunProgress } from "./RunProgress";
import { SubagentRequests, SynapseCallCard } from "./SynapseCallCard";
import { ThreadFind } from "./ThreadFind";
import { HintTooltip } from "./Tooltip";
import { WelcomeLandscape } from "./WelcomeLandscape";

type GroupedEvent =
  | { seq: number; type: "steer"; text: string }
  | { seq: number; type: "text"; text: string }
  | { seq: number; type: "thinking"; text: string }
  | { seq: number; type: "tool"; text: string; meta?: ToolMeta }
  | { seq: number; type: "synapse_call"; call: SynapseCallInfo }
  | { seq: number; type: "artifact"; artifact: ArtifactItem }
  | { seq: number; type: "mission_proposed"; mission: MissionPlan };

function groupRunEvents(events: readonly RunEvent[]): GroupedEvent[] {
  const groups: GroupedEvent[] = [];
  const toolIndexById = new Map<string, number>();
  const synapseIndexById = new Map<string, number>();

  for (const event of events) {
    if (event.type === "steer") {
      groups.push({ seq: event.seq, type: "steer", text: event.text });
      continue;
    }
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
  // The MCP launch acknowledgment is not the specialist's final result.
  if (!synapseIndexById.size) return groups;
  return groups.filter((group) => group.type !== "tool" || !group.meta || group.meta.status === "error" ||
    !/(?:^|__|_|[:/])uya_(?:consult_specialist|subagents|red_team)$/i.test(group.meta.name));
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
  useTopModal(Boolean(lightbox));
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
        closeButtonProps={{ "aria-label": "Закрыть" }}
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

type ActivityStep = Extract<GroupedEvent, { type: "thinking" | "tool" | "synapse_call" }>;
type ActivityGroup = { type: "activity"; seq: number; steps: ActivityStep[] };

function groupWorkflowSteps(events: GroupedEvent[]) {
  const result: (GroupedEvent | ActivityGroup)[] = [];
  let currentGroup: ActivityGroup | undefined;

  for (const event of events) {
    if (event.type === "thinking" || event.type === "tool" || event.type === "synapse_call") {
      if (!currentGroup) {
        currentGroup = { type: "activity", seq: event.seq, steps: [] };
        result.push(currentGroup);
      }
      currentGroup.steps.push(event);
    } else {
      currentGroup = undefined;
      result.push(event);
    }
  }
  return result;
}

function summarizeActivitySteps(steps: ActivityStep[], running: boolean): { label: string; kind: ToolKind } {
  if (running) {
    const last = steps.at(-1);
    if (last?.type === "thinking") {
      return { label: extractThinkingSummary(last.text, true), kind: "other" };
    }
    const activeSubagents = steps.filter(
      (step): step is Extract<ActivityStep, { type: "synapse_call" }> =>
        step.type === "synapse_call" && step.call.status === "running",
    );
    if (activeSubagents.length === 1) {
      const call = activeSubagents[0].call;
      return { label: call.title?.trim() || call.providerName || call.target || "Субагент работает", kind: "other" };
    }
    if (activeSubagents.length > 1) {
      return { label: `Работают субагенты (${activeSubagents.length})`, kind: "other" };
    }
    if (last?.type === "tool") {
      const toolLabel = last.meta?.summary?.trim() || last.meta?.command?.trim() || last.meta?.name;
      if (toolLabel) return { label: toolLabel, kind: last.meta?.kind ?? "other" };
    }
  }

  let reads = 0;
  let searches = 0;
  let edits = 0;
  let shells = 0;
  let fetches = 0;
  let subagents = 0;

  for (const step of steps) {
    if (step.type === "synapse_call") {
      subagents += 1;
      continue;
    }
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

  if (edits > 0 && shells > 0) return { label: "Правки и команды", kind: "edit" };
  if (edits > 0) return { label: "Работа с файлами", kind: "edit" };
  if (subagents > 0) return { label: "Ход работы", kind: "other" };
  if (shells > 0 && (reads > 0 || searches > 0)) return { label: "Проверка проекта", kind: "shell" };
  if (shells > 0) return { label: "Команды и инструменты", kind: "shell" };
  if (searches > 0 && reads > 0) return { label: "Поиск и чтение файлов", kind: "search" };
  if (searches > 0) return { label: "Поиск по проекту", kind: "search" };
  if (reads > 0) return { label: "Чтение файлов", kind: "read" };
  if (fetches > 0) return { label: "Внешние источники", kind: "fetch" };
  return { label: "Ход работы", kind: "other" };
}

function QuietToolRow({ text, meta, onOpenFile, running }: {
  text: string;
  meta?: ToolMeta;
  onOpenFile: (path: string) => void;
  running?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const clipboard = useClipboard({ timeout: 1200 });
  const { label, summary, command, output, path, file } = toolActivity(text, meta);
  const expandable = !!(command || output || summary.length > 70);
  const labelContent = (
    <>
      <span className="quiet-tool-symbol">
        <QuietToolIcon kind={meta?.kind ?? "other"} />
        {expandable && <CaretRight size={12} aria-hidden="true" className={opened ? "activity-chevron expanded" : "activity-chevron"} />}
      </span>
      <span className="activity-label" title={summary}>{label}</span>
    </>
  );

  return (
    <div className="quiet-tool-row">
      <div className="quiet-tool-head">
        {expandable ? (
          <UnstyledButton
            className="quiet-tool-trigger"
            aria-label={file ? `${label} ${file}` : label}
            aria-expanded={opened}
            onClick={() => setOpened(!opened)}
          >
            {labelContent}
          </UnstyledButton>
        ) : <span className="quiet-tool-trigger">{labelContent}</span>}
        {path && (
          <UnstyledButton className="quiet-file-link" title={path} aria-label={`Открыть ${path}`} onClick={() => onOpenFile(path)}>
            {file}
          </UnstyledButton>
        )}
        {running && meta?.status === "running" && <Loader size={11} aria-label="Выполняется" />}
        {meta?.status === "done" && <VisuallyHidden>Выполнено</VisuallyHidden>}
        {meta?.status === "error" && <Text size="xs" c="var(--uya-danger)">Ошибка</Text>}
      </div>
      {opened && expandable && (
        <div className="run-tool-details">
          <div className="run-tool-bar">
            <span>{command ? "Команда" : "Подробности"}</span>
            <button
              type="button"
              title="Копировать"
              aria-label="Копировать подробности"
              onClick={() => clipboard.copy([command, output].filter(Boolean).join("\n") || summary)}
            >
              {clipboard.copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          {command && <pre className="run-command">{command}</pre>}
          {output && <pre>{output}</pre>}
          {!command && !output && <pre>{summary}</pre>}
        </div>
      )}
    </div>
  );
}

function cleanThinkingLine(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\*+|\*+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/:+$/, "");
}

function extractThinkingSummary(text: string, active?: boolean): string {
  const trimmed = text.trim();
  if (!trimmed) return active ? "Рассуждение…" : "Рассуждение";

  const lines = trimmed.split(/\r?\n/);
  let latestHeading: string | undefined;
  for (const line of lines) {
    const standaloneBold = line.match(/^\s*\*\*([^*\n]{2,120})\*\*\s*[:.]?\s*$/);
    if (standaloneBold) {
      const cleaned = cleanThinkingLine(standaloneBold[1]);
      if (cleaned) latestHeading = cleaned;
      continue;
    }
    const leadBold = line.match(/^\s*\*\*([^*\n]{2,100})\*\*\s*[:—–-]\s+/);
    if (leadBold) {
      const cleaned = cleanThinkingLine(leadBold[1]);
      if (cleaned) latestHeading = cleaned;
      continue;
    }
    const mdHeading = line.match(/^\s*#{1,6}\s+([^\n]{2,120})$/);
    if (mdHeading) {
      const cleaned = cleanThinkingLine(mdHeading[1]);
      if (cleaned) latestHeading = cleaned;
    }
  }
  if (latestHeading) return latestHeading;

  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("```") || /^[-*_]{3,}$/.test(stripped)) continue;
    const cleaned = cleanThinkingLine(stripped);
    if (cleaned) return cleaned;
  }

  return active ? "Рассуждение…" : "Рассуждение";
}

const stepsPlural = new Intl.PluralRules("ru");
function stepCount(count: number) {
  const form = stepsPlural.select(count);
  return count + (form === "one" ? " шаг" : form === "few" ? " шага" : " шагов");
}

function formatThinkingElapsed(ms: number, running: boolean): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const totalSec = running ? Math.floor(ms / 1000) : Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} с`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs ? `${mins} мин ${secs} с` : `${mins} мин`;
}

function ActivityStepRow({
  step,
  onOpenFile,
  active,
  nested,
  elapsedMs,
  runRunning,
}: {
  step: Extract<ActivityStep, { type: "thinking" | "tool" }>;
  onOpenFile: (path: string) => void;
  active?: boolean;
  nested?: boolean;
  elapsedMs?: number;
  runRunning?: boolean;
}) {
  if (step.type === "tool") return <QuietToolRow text={step.text} meta={step.meta} onOpenFile={onOpenFile} running={runRunning} />;
  const bodyText = step.text.trim();
  const summaryLabel = extractThinkingSummary(bodyText, active);
  const elapsedText = elapsedMs !== undefined ? formatThinkingElapsed(elapsedMs, Boolean(runRunning)) : null;
  return (
    <details className="agent-activity agent-thinking">
      <summary>
        {nested && <ChatText size={14} className="activity-icon" aria-hidden="true" />}
        <span className={active ? "activity-summary-label pulsing" : "activity-summary-label"} title={summaryLabel}>
          {summaryLabel}
        </span>
        {elapsedText && <span className="activity-elapsed">{elapsedText}</span>}
        <CaretRight size={11} aria-hidden="true" className="activity-chevron" />
      </summary>
      {bodyText && <div className="activity-thinking-body">{bodyText}</div>}
    </details>
  );
}

function ActivitySequence({
  steps,
  active,
  defaultExpanded,
  elapsedMs,
  runRunning,
  callerProviderId,
  callerName,
  highlightedCallId,
  onOpenSubagent,
  onOpenFile,
  onOpenUrl,
  onPreviewDiff,
  onRunCommand,
}: {
  steps: ActivityStep[];
  active: boolean;
  defaultExpanded: boolean;
  elapsedMs?: number;
  runRunning?: boolean;
  callerProviderId: string;
  callerName: string;
  highlightedCallId: string | null;
  onOpenSubagent: (call: SynapseCallInfo) => void;
  onOpenFile: (path: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  onPreviewDiff: (req: Parameters<NonNullable<Parameters<typeof MarkdownView>[0]["onPreviewDiff"]>>[0]) => void;
  onRunCommand: (cmd: string) => void;
}) {
  const hasHighlightedCall = Boolean(
    highlightedCallId && steps.some((step) => step.type === "synapse_call" && step.call.id === highlightedCallId),
  );
  const userToggledRef = useRef(false);
  const [open, setOpen] = useState(() => defaultExpanded || hasHighlightedCall);

  useEffect(() => {
    if (hasHighlightedCall) {
      setOpen(true);
      return;
    }
    if (!userToggledRef.current) {
      setOpen(defaultExpanded);
    }
  }, [defaultExpanded, hasHighlightedCall]);

  if (steps.length === 1 && steps[0].type === "thinking") {
    return (
      <ActivityStepRow
        step={steps[0]}
        onOpenFile={onOpenFile}
        active={active}
        elapsedMs={elapsedMs}
        runRunning={runRunning}
      />
    );
  }

  const summary = summarizeActivitySteps(steps, active);
  const failed = steps.filter((step) => step.type === "tool"
    ? step.meta?.status === "error"
    : step.type === "synapse_call" && step.call.status === "error" && !step.call.cancelled).length;
  const elapsedText = elapsedMs !== undefined ? formatThinkingElapsed(elapsedMs, Boolean(runRunning)) : null;

  return (
    <details className="agent-activity agent-workflow-accordion" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          userToggledRef.current = true;
          setOpen((prev) => !prev);
        }}
      >
        <QuietToolIcon kind={summary.kind} />
        <span className={active ? "activity-summary-label pulsing" : "activity-summary-label"} title={summary.label}>
          {summary.label}
        </span>
        <span className="activity-count">· {stepCount(steps.length)}</span>
        {failed > 0 && <span className="activity-count" style={{ color: "var(--uya-danger)" }}>Ошибок {failed}</span>}
        {elapsedText && <span className="activity-elapsed">· {elapsedText}</span>}
        <CaretRight size={11} aria-hidden="true" className="activity-chevron" />
      </summary>
      <div className="activity-steps">
        {steps.map((step, index) => {
          if (step.type === "synapse_call") {
            return (
              <SynapseCallCard
                key={step.seq}
                call={step.call}
                callerProviderId={callerProviderId}
                callerName={callerName}
                highlighted={highlightedCallId === step.call.id}
                onOpenSubagent={onOpenSubagent}
                onOpenFile={onOpenFile}
                onOpenUrl={onOpenUrl}
                onPreviewDiff={onPreviewDiff}
                onRunCommand={onRunCommand}
              />
            );
          }
          const isStepActive = active && step.type === "thinking" && index === steps.length - 1;
          return (
            <ActivityStepRow
              key={step.seq}
              step={step}
              onOpenFile={onOpenFile}
              active={isStepActive}
              runRunning={runRunning}
              nested
            />
          );
        })}
      </div>
    </details>
  );
}

function PromptActions({ text, edit }: { text: string; edit: (prompt: string) => void }) {
  const clipboard = useClipboard({ timeout: 1400 });
  const copyLabel = clipboard.copied ? "Запрос скопирован" : "Копировать запрос";
  return (
    <div className="agent-prompt-actions" role="group" aria-label="Действия с запросом">
      <HintTooltip side="top" label={copyLabel}>
        <UnstyledButton type="button" className="turn-icon-action" aria-label={copyLabel} onClick={() => clipboard.copy(text)}>
          {clipboard.copied ? <Check size={15} color="var(--uya-positive)" /> : <Copy size={15} />}
        </UnstyledButton>
      </HintTooltip>
      <HintTooltip side="top" label="Изменить в поле ввода">
        <UnstyledButton type="button" className="turn-icon-action" aria-label="Изменить запрос" onClick={() => edit(text)}>
          <PencilSimple size={15} />
        </UnstyledButton>
      </HintTooltip>
    </div>
  );
}

function AgentTurn({
  detail,
  providers,
  missionsById,
  highlightedCallId,
  isLatestTurn = false,
}: {
  detail: RunDetail;
  providers: Provider[];
  missionsById: Record<string, MissionPlan>;
  highlightedCallId: string | null;
  isLatestTurn?: boolean;
}) {
  const {
    core, openFileInApp, openDiffInApp, openExternalUrl, attachFile,
    previewDiffFromCode, runInTerminal, setRightPanelView, openSubagentTab,
    forkAgentThread, editPromptInComposer, retryAgentRun, createTaskFromText, prepareImplementation, openHandoff,
  } = useWorkbench();
  const { cwd, rpc, gitChanges, checkpoint, mediaPreviews } = useWorkbenchState(useShallow((state) => ({
    cwd: state.workspace?.path ?? null,
    rpc: state.bridge?.rpc,
    gitChanges: detail.run.changedFiles?.length ? state.gitChanges : undefined,
    checkpoint: state.checkpoints.find(({ id }) => id === detail.run.checkpointId),
    mediaPreviews: state.runMediaPreviews[detail.run.id],
  })));
  const clipboard = useClipboard({ timeout: 1500 });
  const { run, events } = detail;

  const groups = useMemo(() => groupRunEvents(events), [events]);
  const visibleGroups = useMemo(() => groupWorkflowSteps(groups), [groups]);
  const hasText = groups.some((g) => g.type === "text");
  const hasArtifactOrMission = groups.some((g) => g.type === "artifact" || g.type === "mission_proposed");
  const hasToolError = groups.some((g) => g.type === "tool" && g.meta?.status === "error");
  const fullReplyText = useMemo(
    () => groups.flatMap((g) => g.type === "text" ? [g.text] : []).join(""),
    [groups],
  );
  const waitingForUser = pendingApprovalsFor(detail).length > 0 || pendingInputsFor(detail).length > 0;

  const providerName = run.providerName ?? providers.find((p) => p.id === run.providerId)?.name ?? run.providerId;
  const elapsedMs = run.finishedAt ? Math.max(1, run.finishedAt - run.startedAt) : 0;
  const lastActivityGroupIndex = visibleGroups.reduce((acc, group, idx) => (
    group.type === "activity" ? idx : acc
  ), -1);
  const changedFiles = run.status !== "running" && run.changeTracking && !checkpoint?.restoredAt ? run.changedFiles : undefined;
  const review = useMemo(() => changedFiles && gitChanges ? reviewEntries(changedFiles, gitChanges) : [], [changedFiles, gitChanges]);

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
          {run.prompt && <div data-chat-prompt className="agent-user-prompt-text">{run.prompt}</div>}
          {!run.prompt && !hasBubbleAttachments && <div className="agent-user-prompt-text">(вложение)</div>}
        </div>
        {run.prompt && <PromptActions text={run.prompt} edit={editPromptInComposer} />}
      </div>

      <div className="agent-assistant-block">
        <header className="turn-agent">
          <ProviderIcon providerId={run.providerId} size={16} framed={false} />
          <strong>{providerName}</strong>
          {run.model && <span className="turn-agent-model" title={run.model}>{shortModelName(run.model)}</span>}
          {run.cliAgent && <span className="turn-agent-model" title={run.cliAgent}>@{run.cliAgent}</span>}
          {run.planMode && <span className="turn-agent-mode">План</span>}
          {run.approvalPolicy === "accept-edits" && <span className="turn-agent-mode">Автоправки</span>}
          {run.approvalPolicy === "auto" && <span className="turn-agent-mode">Решает агент</span>}
          {run.approvalPolicy === "allow-all" && <span className="turn-agent-mode elevated">Разрешено всё</span>}
        </header>
        <RunProgress detail={detail} />
        <div className="agent-stream-events">
          {visibleGroups.map((group, groupIndex) => {
            if (group.type === "steer") {
              return (
                <div key={group.seq} className="agent-user-row">
                  <div className="agent-user-bubble" aria-label="Уточнение в текущем ходе">
                    <div data-chat-prompt className="agent-user-prompt-text">{group.text}</div>
                  </div>
                </div>
              );
            }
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
                    aliasIds: [call.id],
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
              const isLastActivity = groupIndex === lastActivityGroupIndex;
              const isActiveGroup = run.status === "running" && !waitingForUser && (
                groupIndex === visibleGroups.length - 1
                || group.steps.some((step) => step.type === "synapse_call" && step.call.status === "running")
              );
              return (
                <ActivitySequence
                  key={group.seq}
                  steps={group.steps}
                  active={isActiveGroup}
                  defaultExpanded={isActiveGroup || (!hasText && !waitingForUser)}
                  elapsedMs={isLastActivity && elapsedMs > 0 ? elapsedMs : undefined}
                  runRunning={run.status === "running" && !waitingForUser}
                  callerProviderId={run.providerId}
                  callerName={providerName}
                  highlightedCallId={highlightedCallId}
                  onOpenSubagent={(call) => openSubagentTab({
                    id: call.subagentId ?? call.id,
                    aliasIds: [call.id],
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
            return null;
          })}

          <ApprovalList detail={detail} respond={core.respondApproval} />
          <SubagentRequests detail={detail} />

          {isModelFailure(run) ? <ModelRecovery run={run} /> : run.error && (
            <Text size="xs" c="var(--uya-danger)" mt={6} role="status">{run.error}</Text>
          )}

          {run.status !== "running" && !hasText && !run.error && !hasArtifactOrMission && (
            <Text size="xs" c={hasToolError ? "var(--uya-danger)" : "dimmed"} mt={6} role="status">
              {hasToolError && run.accessMode === "isolated"
                ? "Модель завершила ход без ответа: в режиме «Изолированно» запуск команд отключён. Нажмите «Повторить» или откройте папку проекта."
                : hasToolError
                  ? "Модель завершила ход без ответа после ошибки инструмента. Нажмите «Повторить»."
                  : run.status === "cancelled"
                    ? "Запуск остановлен."
                    : "Модель завершила ход без текстового ответа."}
            </Text>
          )}
        </div>

        {changedFiles && changedFiles.length > 0 && (
          <ChangedFilesCard
            files={changedFiles}
            checkpointId={run.changeTracking === "verified" && checkpoint?.runId === run.id ? checkpoint.id : undefined}
            workspacePath={cwd}
            hasGitChanges={review.length > 0}
            onReviewFile={(file) => {
              const current = file ? review.find((entry) => entry.path === file.path) : review[0];
              if (current) {
                openDiffInApp({
                  mode: "git",
                  path: current.path,
                  staged: current.staged,
                  review: review.length > 1 ? { runId: run.id, files: changedFiles } : undefined,
                });
              } else if (file && file.status !== "deleted") {
                openFileInApp(file.path);
              } else {
                setRightPanelView("git");
              }
            }}
            onRestoreCheckpoint={core.restoreCheckpoint}
          />
        )}

        {run.status !== "running" && (
          <Group gap={2} mt={8} className="agent-turn-actions" role="group" aria-label="Действия с ответом">
            {run.planMode && run.status === "succeeded" && fullReplyText.trim() && (
              <Button
                size="compact-xs"
                variant="light"
                mr={6}
                leftSection={<Play size={12} />}
                title="Прикрепить план к черновику и выйти из режима планирования"
                onClick={() => prepareImplementation(run, fullReplyText)}
              >
                К реализации
              </Button>
            )}
            {fullReplyText && (
              <HintTooltip side="top" label={clipboard.copied ? "Скопировано" : "Копировать ответ"}>
                <UnstyledButton
                  className="turn-icon-action"
                  onClick={() => clipboard.copy(fullReplyText)}
                  aria-label={clipboard.copied ? "Ответ скопирован" : "Копировать ответ"}
                >
                  {clipboard.copied ? <Check size={15} color="var(--uya-positive)" /> : <Copy size={15} />}
                </UnstyledButton>
              </HintTooltip>
            )}
            {!isModelFailure(run) && (
              <HintTooltip side="top" label="Повторить запрос">
                <UnstyledButton className="turn-icon-action" onClick={() => void retryAgentRun(run)} aria-label="Повторить запрос">
                  <ArrowClockwise size={15} />
                </UnstyledButton>
              </HintTooltip>
            )}
            <Menu position="bottom-start" withinPortal>
              <Menu.Target>
                <HintTooltip side="top" label="Другие действия с ответом">
                  <UnstyledButton className="turn-icon-action" aria-label="Другие действия с ответом">
                    <DotsThree size={18} weight="bold" />
                  </UnstyledButton>
                </HintTooltip>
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
                <Menu.Item leftSection={<ArrowBendUpRight size={14} />} onClick={openHandoff}>
                  Передать в новый чат
                </Menu.Item>
                {cwd && fullReplyText && (
                  <Menu.Item leftSection={<Kanban size={14} />} onClick={() => createTaskFromText(fullReplyText)}>
                    Создать задачу из ответа
                  </Menu.Item>
                )}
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
            {isLatestTurn && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                className="turn-handoff-action"
                leftSection={<ArrowBendUpRight size={13} aria-hidden="true" />}
                title="Передать сводку контекста в новый чат (/handoff)"
                onClick={openHandoff}
              >
                Передать в новый чат
              </Button>
            )}
            {elapsedMs > 0 && lastActivityGroupIndex < 0 && (
              <span className="turn-model-meta">{formatThinkingElapsed(elapsedMs, false)}</span>
            )}
          </Group>
        )}
      </div>
    </article>
  );
}

function ResponseActions({ detail, reply }: { detail: RunDetail; reply: string }) {
  const { createTaskFromText, continueComparison } = useWorkbench();
  const workspace = useWorkbenchState((state) => state.workspace);
  const clipboard = useClipboard({ timeout: 1500 });
  const { run } = detail;
  if (run.status === "running") return null;
  return (
    <>
      {run.status === "failed" && <Text size="xs" c="red" role="status" my={6}>{run.error || "Запуск завершился ошибкой."}</Text>}
      {reply && (
        <Group gap={2} mt="xs">
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            leftSection={clipboard.copied ? <Check size={13} /> : <Copy size={13} />}
            onClick={() => clipboard.copy(reply)}
          >
            {clipboard.copied ? "Скопировано" : "Копировать"}
          </Button>
          {workspace && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<Kanban size={13} />}
              onClick={() => createTaskFromText(reply)}
            >
              В задачу
            </Button>
          )}
          {run.conversationId && !run.arenaId && (
            <Button
              size="compact-xs"
              variant="light"
              leftSection={<ChatText size={13} />}
              onClick={() => continueComparison(run)}
            >
              Продолжить в чате
            </Button>
          )}
        </Group>
      )}
    </>
  );
}

function ComparisonAnswer({ detail, review = false }: { detail: RunDetail; review?: boolean }) {
  const { core, openExternalUrl, openFileInApp, previewDiffFromCode, runInTerminal } = useWorkbench();
  const { run } = detail;
  const reply = extractRunReplyText(detail);
  return (
    <article
      className={`race-contender-card${review ? " race-review" : ""}`}
      aria-label={review ? "Итог оценки" : run.providerName ?? run.providerId}
    >
      <Group justify="space-between" wrap="nowrap" gap="xs" mb={8}>
        <Group gap={7} wrap="nowrap" style={{ minWidth: 0 }}>
          {review
            ? <Scales size={16} color="var(--uya-accent-text)" />
            : <ProviderIcon providerId={run.providerId} size={15} framed={false} />}
          <Text size="xs" fw={600} truncate="end" title={run.model}>
            {review && "Итог оценки · "}{run.providerName ?? run.providerId}
            {run.model && <Text span size="xs" c="dimmed"> · {shortModelName(run.model)}</Text>}
          </Text>
        </Group>
        {run.status === "running" && <Loader size={11} />}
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
        ) : run.status !== "failed" && (
          <Text size="12px" c="dimmed">
            {run.status === "running"
              ? "Ожидание ответа…"
              : run.status === "cancelled"
                ? "Остановлено"
                : "Нет текстового ответа"}
          </Text>
        )}
      </div>
      <RunProgress detail={detail} />
      <ApprovalList detail={detail} respond={core.respondApproval} />
      <ResponseActions detail={detail} reply={reply} />
    </article>
  );
}

function RaceView() {
  const {
    core, openDiffInApp, openFileInApp, openExternalUrl, previewDiffFromCode, runInTerminal, judgeDialog, confirmDiscardArena,
  } = useWorkbench();
  const [busyApply, setBusyApply] = useState<string | null>(null);
  const { activeArena, raceRunIds, details, review, verifyPresets, submitting } = useWorkbenchState(useShallow((state) => ({
    activeArena: state.activeArena,
    review: state.raceReviewId ? state.details[state.raceReviewId] : undefined,
    submitting: state.submitting,
    raceRunIds: state.raceRunIds,
    details: state.details,
    verifyPresets: state.verifyPresets,
  })));

  const raceDetails = useMemo(
    () => raceRunIds.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d)),
    [raceRunIds, details],
  );
  const [customCommand, setCommand] = useState<string>();
  const command = customCommand ?? verifyPresets[0]?.command ?? "";
  const busy = submitting || review?.run.status === "running" || raceDetails.some((d) => d.run.status === "running")
    || activeArena?.slots.some((slot) => slot.status === "running" || slot.verify?.status === "running");
  const readyForReview = (activeArena?.slots.filter((s) => s.filesChanged > 0).length ?? 0) >= 2
    || raceDetails.filter((d) => d.run.status === "succeeded").length >= 2;
  const canTest = (slot: NonNullable<typeof activeArena>["slots"][number]) =>
    command.trim().length > 0 && !submitting && !busyApply
    && !["running", "applied", "discarded"].includes(slot.status) && slot.verify?.status !== "running";
  const promptText = activeArena?.prompt ?? raceDetails[0]?.run.prompt ?? "";

  if (!activeArena && raceDetails.length === 0) return null;

  return (
    <div className="race-canvas">
      {promptText && (
        <div className="agent-user-row">
          <div data-chat-prompt className="agent-user-bubble">{promptText}</div>
        </div>
      )}

      <div className="race-toolbar-strip">
        <Group gap={8} wrap="wrap">
          <Text size="xs" fw={560} c="var(--uya-text-primary)">
            {activeArena ? `Сравнение в изолированных ветках (${activeArena.slots.length})` : `Параллельное сравнение (${raceDetails.length})`}
          </Text>
          {activeArena && (
            <Text size="xs" c="dimmed" ff="monospace">
              от {activeArena.baseBranch}
            </Text>
          )}
        </Group>

        <Group gap={6} wrap="wrap">
          {activeArena && (
            <>
              <TextInput
                size="xs"
                aria-label="Команда проверки вариантов"
                placeholder="Команда проверки"
                value={command}
                onChange={(event) => setCommand(event.currentTarget.value)}
              />
              <Button
                size="compact-xs"
                variant="light"
                disabled={!activeArena.slots.some(canTest)}
                leftSection={<Play size={11} weight="fill" />}
                onClick={() => {
                  for (const slot of activeArena.slots) {
                    if (canTest(slot)) void core.startVerify(command, { arenaId: activeArena.id, arenaSlotId: slot.id });
                  }
                }}
              >
                Проверить готовые
              </Button>
            </>
          )}
          <Button
            size="compact-xs"
            variant="default"
            leftSection={<Scales size={12} weight="regular" />}
            disabled={busy || Boolean(busyApply) || !readyForReview}
            title={readyForReview ? "Проверить или объединить варианты" : "Для оценки нужны два готовых варианта"}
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
              disabled={busy || Boolean(busyApply)}
              onClick={() => confirmDiscardArena(activeArena.id)}
            >
              Сбросить
            </Button>
          )}
        </Group>
      </div>

      <div className="race-cards-grid">
        {activeArena ? activeArena.slots.map((slot, idx) => {
          const detail = slot.runId ? details[slot.runId] : undefined;
          const reply = detail ? extractRunReplyText(detail) : "";
          const verifyStatus = slot.verify?.status;

          return (
            <div key={slot.id} className="race-contender-card">
              <Group justify="space-between" gap={8} mb={8} wrap="nowrap">
                <Group gap={7} wrap="nowrap" style={{ minWidth: 0 }}>
                  <ProviderIcon providerId={slot.providerId} size={15} framed={false} />
                  <div style={{ minWidth: 0 }}>
                    <Text size="xs" fw={600} truncate="end">{slot.providerName}</Text>
                    <Text size="xs" c="dimmed" truncate="end" title={slot.model}>
                      Ветка {idx + 1}{slot.model && ` · ${shortModelName(slot.model)}`}
                    </Text>
                  </div>
                </Group>
                <Group gap={6} wrap="nowrap">
                  {verifyStatus === "passed" && (
                    <Badge size="xs" variant="light" color="teal" leftSection={<CheckCircle size={10} weight="fill" />}>
                      Тесты
                    </Badge>
                  )}
                  {verifyStatus === "failed" && (
                    <Badge size="xs" variant="light" color="red" leftSection={<XCircle size={10} weight="fill" />}>
                      Тесты
                    </Badge>
                  )}
                  {verifyStatus === "running" && <Badge size="xs" variant="light" leftSection={<Loader size={9} />}>Проверка</Badge>}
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

              {detail && <RunProgress detail={detail} />}
              {detail && <ApprovalList detail={detail} respond={core.respondApproval} />}
              {detail && <ResponseActions detail={detail} reply={reply} />}
              {slot.verify?.output && (
                <details className="race-verify-log">
                  <summary>Вывод проверки</summary>
                  <pre className="verify-output">{slot.verify.command}{"\n"}{slot.verify.output}</pre>
                </details>
              )}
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
                      <Text size="xs" ff="monospace" c="dimmed" truncate="end">{f.path}</Text>
                      <Text size="xs" ff="monospace" style={{ flexShrink: 0 }}>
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
                    disabled={!canTest(slot)}
                    title={command || "Укажите команду проверки"}
                    onClick={() => void core.startVerify(command, { arenaId: activeArena.id, arenaSlotId: slot.id })}
                  >
                    Тест
                  </Button>
                </Group>

                <Menu position="top-end" width={230}>
                  <Menu.Target>
                    <Button
                      size="compact-xs"
                      variant="outline"
                      color="ink"
                      loading={busyApply === slot.id}
                      disabled={slot.filesChanged === 0 || busy || Boolean(busyApply)}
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
        }) : raceDetails.map((detail) => <ComparisonAnswer key={detail.run.id} detail={detail} />)}
      </div>
      {review && <ComparisonAnswer key={review.run.id} detail={review} review />}
    </div>
  );
}

export function AgentWorkspace({ children }: { children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const {
    workspace, providers, workMode, activeConversationId,
    paneRuns, details, missionsById, activeArena, raceRunIds, highlightedCallId,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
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
  const latestRunId = threadRuns.at(-1)?.run.id;

  const showRace = workMode === "race" && (Boolean(activeArena && activeArena.status === "active") || raceRunIds.length > 0);
  const hasContent = showRace || threadRuns.length > 0;

  useEffect(() => {
    stickToEnd.current = true;
    setShowJump(false);
  }, [activeConversationId, root, workMode]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!stickToEnd.current || !el) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [threadRuns, activeArena]);

  // Composer height can change without a run event (queue, attachments, multiline draft).
  // Follow it only if the reader has not scrolled up into the transcript.
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !hasContent) return;
    const observer = new ResizeObserver(() => {
      if (stickToEnd.current) scroll.scrollTop = scroll.scrollHeight;
    });
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [hasContent]);

  return (
    <main className={`agent-main${!hasContent ? " agent-main-start" : ""}`}>
      {hasContent ? (
        <div className="agent-canvas-wrap">
          <ThreadFind key={JSON.stringify([root, activeConversationId, showRace, activeArena?.id])} scroll={scrollRef} />
          <div
            ref={scrollRef}
            className="agent-canvas-scroll"
            onWheel={(event) => {
              if (event.deltaY < 0) {
                const el = event.currentTarget;
                if (el.scrollHeight - el.clientHeight > 24) {
                  stickToEnd.current = false;
                  setShowJump(true);
                }
              }
            }}
            onScroll={(event) => {
              const el = event.currentTarget;
              const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
              const nearBottom = distanceFromBottom <= 24;
              stickToEnd.current = nearBottom;
              setShowJump(!nearBottom);
            }}
          >
            {showRace ? <RaceView key={activeArena?.id ?? activeConversationId} /> : (
              <ConversationTurns
                key={conversationKey(root, activeConversationId)}
                id={activeConversationId}
                workspacePath={root}
                recent={threadRuns}
              >
                {(detail) => (
                  <AgentTurn
                    key={detail.run.id}
                    detail={detail}
                    providers={providers}
                    missionsById={missionsById}
                    highlightedCallId={highlightedCallId}
                    isLatestTurn={detail.run.id === latestRunId}
                  />
                )}
              </ConversationTurns>
            )}
          </div>
          {showJump && (
            <Button
              size="compact-xs"
              radius="xl"
              variant="default"
              className="jump-latest-quiet"
              leftSection={<ArrowDown size={12} weight="bold" aria-hidden="true" />}
              onClick={() => {
                stickToEnd.current = true;
                setShowJump(false);
                if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
              }}
            >
              К новым сообщениям
            </Button>
          )}
        </div>
      ) : (
        <div className="agent-welcome">
          <WelcomeLandscape />
          <h1>{workMode === "race" ? "Что сравним?" : "С чего начнём?"}</h1>
        </div>
      )}
      {children}
      {!hasContent && <PromptStarters />}
    </main>
  );
}
