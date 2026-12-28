import { useEffect, useId, useRef, useState } from "react";
import { Collapse, Group, Text, UnstyledButton } from "@mantine/core";
import {
  ArrowSquareOut, CaretRight, ChatCircleDots, Check, GitBranch, PlugsConnected,
  Scales, ShieldCheck, StopCircle, Warning,
} from "@phosphor-icons/react";
import type { RunDetail, SynapseCallInfo } from "@ide/protocol";
import { activeSpecialists } from "../agentActivity";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { pendingApprovalsFor, pendingInputsFor } from "../approvals";
import { ApprovalList } from "./ApprovalCard";
import { EFFORT_META } from "./EffortPicker";
import { MarkdownView } from "./MarkdownView";
import type { ApplyPreviewRequest } from "./MarkdownView";
import { ProviderIcon } from "./ProviderIcon";
import { formatDurationCompact, shortModelName } from "../workbenchStore";

const CALL_KINDS = {
  consult: { title: "Субагент", icon: ChatCircleDots },
  red_team: { title: "Независимый аудит", icon: Scales },
  capability: { title: "Инструмент", icon: PlugsConnected },
  verify: { title: "Проверка", icon: ShieldCheck },
  handoff: { title: "Uya", icon: GitBranch },
};

function compactReplyPreview(call: SynapseCallInfo): string | undefined {
  if (call.reply) {
    const plain = call.reply
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^[#>\-*+\s]+/gm, "")
      .replace(/[*_~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain) return plain;
  }
  if (call.critiques && call.critiques.length > 0) {
    const reviewers = call.critiques.map((c) => c.reviewer).join(", ");
    return `${call.critiques.length} ревью · ${reviewers}`;
  }
  if (call.summary) {
    const trimmed = call.summary.trim();
    if (trimmed && !/^Consulted [^.]+\.?$/i.test(trimmed)) return trimmed;
  }
  return undefined;
}

function SpecialistRequests({ id, title }: { id: string; title: string }) {
  const { core } = useWorkbench();
  const detail = useWorkbenchState((state) => state.details[id]);
  useEffect(() => {
    void core.readRun(id).catch(() => core.reportError("Не удалось загрузить действия субагента."));
  }, [core, id]);
  if (!detail || !(pendingApprovalsFor(detail).length || pendingInputsFor(detail).length)) return null;
  return <section aria-label={title}>
    <Text size="sm" fw={600}>{title}</Text>
    <ApprovalList detail={detail} respond={core.respondApproval} />
  </section>;
}

// Keep permissions reachable even when the parent activity group is collapsed.
export function SubagentRequests({ detail }: { detail: RunDetail }) {
  return <>{activeSpecialists(detail).map((call) => call.childRunId &&
    <SpecialistRequests key={call.childRunId} id={call.childRunId} title={call.title || call.providerName || call.target} />)}</>;
}

function LiveSpecialist({ id, title }: { id: string; title: string }) {
  const { core } = useWorkbench();
  const detail = useWorkbenchState((state) => state.details[id]);
  const [stopping, setStopping] = useState(false);
  const text = detail?.events.flatMap((event) => event.type === "text" ? [event.text] : []).join("").trim();
  const tool = detail?.events.findLast((event) => event.type === "tool");
  const waiting = pendingApprovalsFor(detail).length || pendingInputsFor(detail).length;
  return <>
    <div className="handoff-branch-waiting">
      <span className="handoff-status-dot running" aria-hidden="true" />
      <Text size="xs" truncate="end" style={{ flex: 1 }}>{
        waiting ? "Требуется ваше решение" : stopping ? "Останавливаю…" :
          tool?.meta?.status === "running" ? tool.meta.summary || tool.text : "В работе"
      }</Text>
      <UnstyledButton className="specialist-stop" disabled={stopping} aria-label={`Остановить субагента ${title}`}
        onClick={async () => {
          setStopping(true);
          try { await core.cancelRun(id); } finally { setStopping(false); }
        }}>
        <StopCircle size={15} />Остановить
      </UnstyledButton>
    </div>
    {text && <div className="handoff-reply-markdown"><MarkdownView text={text} /></div>}
  </>;
}

export function SynapseCallCard({
  call,
  callerProviderId: _callerProviderId,
  callerName: _callerName,
  highlighted,
  onOpenSubagent,
  onOpenFile,
  onOpenUrl,
  onPreviewDiff,
  onRunCommand,
}: {
  call: SynapseCallInfo;
  callerProviderId?: string;
  callerName?: string;
  highlighted?: boolean;
  onOpenSubagent?: (call: SynapseCallInfo) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenUrl?: (url: string) => void;
  onPreviewDiff?: (request: ApplyPreviewRequest) => void;
  onRunCommand?: (command: string) => void;
}) {
  const isRichDialogue = Boolean(call.reply || (call.critiques && call.critiques.length > 0));
  const userToggledRef = useRef(false);
  const [expanded, setExpanded] = useState(
    () => call.status === "running" || call.status === "error",
  );
  const summaryId = useId();
  const { title, icon: Icon } = CALL_KINDS[call.kind];

  useEffect(() => {
    if (userToggledRef.current) return;
    setExpanded(call.status === "running" || call.status === "error");
  }, [call.status]);

  const targetName = call.providerName ?? call.target;
  const isDialogueCall = call.kind === "consult" || call.kind === "red_team";
  const headingTitle = isDialogueCall
    ? (call.title?.trim() || (call.kind === "red_team" ? "Ревью команды" : targetName))
    : (call.title?.trim() || `${title} · ${targetName}`);

  const includeProviderInMeta = isDialogueCall
    && targetName.trim().toLowerCase() !== headingTitle.trim().toLowerCase();
  const rightMeta = [
    call.model ? shortModelName(call.model) : undefined,
    call.effort ? EFFORT_META[call.effort].short : undefined,
    call.accessMode === "agent" ? "Правки" : undefined,
    includeProviderInMeta ? targetName : undefined,
  ].filter(Boolean).join(" · ");

  const taskPreview = call.task ? call.task.replace(/\s+/g, " ").trim() : undefined;
  const hasBody = Boolean(
    call.status === "running"
    || call.reply
    || call.critiques?.length
    || call.summary
    || taskPreview
    || call.fallbackFromProviderId,
  );
  const collapsedPreview = call.status === "done" ? compactReplyPreview(call) : undefined;
  const canInspectSubagent = Boolean(onOpenSubagent && isDialogueCall);

  const toggleExpanded = () => {
    if (!hasBody) return;
    userToggledRef.current = true;
    setExpanded((current) => !current);
  };

  return (
    <div
      className={`handoff-branch${highlighted ? " highlighted" : ""}${expanded ? " expanded" : ""}`}
      data-status={call.status}
      data-synapse-call-id={call.id}
    >
      <div className="handoff-branch-head-row">
        <UnstyledButton
          className="handoff-branch-head"
          aria-expanded={hasBody ? expanded : undefined}
          aria-controls={hasBody ? summaryId : undefined}
          onClick={toggleExpanded}
          style={{ cursor: hasBody ? "pointer" : "default" }}
        >
          <span className="handoff-branch-left">
            {call.providerId ? (
              <ProviderIcon providerId={call.providerId} size={14} framed={false} />
            ) : (
              <Icon size={14} weight="regular" className="handoff-branch-kind-icon" aria-hidden="true" />
            )}
            <span className="handoff-branch-title" title={headingTitle}>
              {headingTitle}
            </span>
            {hasBody && (
              <CaretRight
                size={11}
                aria-hidden="true"
                className={expanded ? "activity-chevron expanded" : "activity-chevron"}
              />
            )}
          </span>

          <span className="handoff-branch-right">
            {rightMeta && (
              <span className="handoff-branch-meta" title={rightMeta}>
                {rightMeta}
              </span>
            )}
            {call.durationMs !== undefined && call.status !== "running" && (
              <>
                {rightMeta && <span className="handoff-branch-sep" aria-hidden="true">·</span>}
                <span className="handoff-branch-duration">
                  {formatDurationCompact(call.durationMs)}
                </span>
              </>
            )}
            {call.status === "running" && !expanded && (
              <span className="handoff-status-dot running" aria-label="Выполняется" />
            )}
            {call.status === "done" && (
              <Check size={12} weight="bold" className="handoff-status-check" aria-label="Готово" />
            )}
            {call.cancelled && <Text size="xs" c="dimmed">Остановлен</Text>}
            {call.status === "error" && !call.cancelled && (
              <Warning size={12} weight="bold" className="handoff-status-error" aria-label="Ошибка" />
            )}
          </span>
        </UnstyledButton>

        {canInspectSubagent && (
          <UnstyledButton
            className="handoff-open-tab-btn"
            title="Открыть субагента во вкладке справа"
            aria-label="Открыть субагента"
            onClick={() => onOpenSubagent?.(call)}
          >
            <ArrowSquareOut size={13} />
          </UnstyledButton>
        )}
      </div>

      {!expanded && collapsedPreview && hasBody && (
        <UnstyledButton
          className="handoff-branch-preview"
          onClick={toggleExpanded}
          title={collapsedPreview}
        >
          {collapsedPreview}
        </UnstyledButton>
      )}

      {hasBody && (
        <Collapse id={summaryId} expanded={expanded}>
          <div className="handoff-branch-body">
            {taskPreview && (
              <p className={isRichDialogue ? "handoff-branch-task muted" : "handoff-branch-task"}>
                {taskPreview}
              </p>
            )}

            {call.status === "running" && call.childRunId && <LiveSpecialist id={call.childRunId} title={headingTitle} />}
            {call.status === "running" && !isRichDialogue && !call.childRunId && (
              <div className="handoff-branch-waiting" role="status">
                <span className="handoff-status-dot running" aria-hidden="true" />
                <span>
                  {call.kind === "red_team"
                    ? "Независимые модели проверяют код и ищут слабые места…"
                    : call.queued ? "Ожидает запуска" : `Ждём ответ от ${targetName}`}
                </span>
              </div>
            )}

            {call.fallbackFromProviderId && (
              <p className="handoff-branch-note">
                {call.fallbackFromProviderId} недоступен — задача передана {targetName}.
              </p>
            )}

            {call.reply && (
              <div className="handoff-reply-markdown">
                <MarkdownView
                  text={call.reply}
                  onOpenFile={onOpenFile}
                  onOpenUrl={onOpenUrl}
                  onPreviewDiff={onPreviewDiff}
                  onRunCommand={onRunCommand}
                />
              </div>
            )}

            {call.critiques && call.critiques.length > 0 && (
              <div className="handoff-critiques">
                {call.critiques.map((item, idx) => (
                  <div key={`${item.reviewer}-${idx}`} className="redteam-lens-block">
                    <Group gap={6} mb={4} wrap="nowrap">
                      {item.providerId && <ProviderIcon providerId={item.providerId} size={13} framed={false} />}
                      <Text size="12px" fw={550} c="var(--uya-text-primary)">{item.reviewer}</Text>
                      <Text size="11px" c="dimmed">· {item.lens}</Text>
                    </Group>
                    <div className="handoff-reply-markdown">
                      <MarkdownView
                        text={item.findings}
                        onOpenFile={onOpenFile}
                        onOpenUrl={onOpenUrl}
                        onPreviewDiff={onPreviewDiff}
                        onRunCommand={onRunCommand}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!call.cancelled && (!isRichDialogue || call.status === "error") && call.summary && (
              <p className={call.status === "error" ? "handoff-branch-error" : "handoff-branch-note"}>
                {call.summary}
              </p>
            )}
          </div>
        </Collapse>
      )}
    </div>
  );
}
