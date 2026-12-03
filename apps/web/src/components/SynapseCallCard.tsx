import { useId, useState } from "react";
import { Collapse, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import {
  ArrowSquareOut, CaretDown, CaretRight, ChatCircleDots, Check, GitBranch, PlugsConnected,
  Scales, ShieldCheck, Warning,
} from "@phosphor-icons/react";
import type { SynapseCallInfo } from "@ide/protocol";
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

export function SynapseCallCard({
  call,
  callerProviderId,
  callerName,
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
  const [expanded, setExpanded] = useState(
    () => call.kind === "consult" || call.kind === "red_team",
  );
  const summaryId = useId();
  const { title, icon: Icon } = CALL_KINDS[call.kind];

  const targetName = call.providerName ?? call.target;
  const specMeta = [
    call.model ? shortModelName(call.model) : undefined,
    call.effort ? EFFORT_META[call.effort].short : undefined,
    call.accessMode === "agent" ? "edit" : undefined,
  ].filter(Boolean).join(" · ");
  const hasBody = Boolean(call.reply || call.critiques?.length || call.summary || (call.task && call.task.length > 40));
  const taskPreview = call.task ? call.task.replace(/\s+/g, " ").trim() : undefined;
  const canInspectSubagent = Boolean(onOpenSubagent && (call.kind === "consult" || call.kind === "red_team"));

  return (
    <div
      className={`handoff-thread-item${highlighted ? " highlighted" : ""}`}
      data-synapse-call-id={call.id}
    >
      <div className="handoff-card">
        <div className="handoff-card-head-row">
          <UnstyledButton
            className="handoff-card-head"
            aria-expanded={hasBody ? expanded : undefined}
            aria-controls={hasBody ? summaryId : undefined}
            onClick={() => { if (hasBody) setExpanded((current) => !current); }}
            style={{ cursor: hasBody ? "pointer" : "default" }}
          >
            <Group gap={6} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
              {hasBody ? (
                expanded
                  ? <CaretDown size={10} weight="bold" color="var(--uya-text-subtle)" />
                  : <CaretRight size={10} weight="bold" color="var(--uya-text-subtle)" />
              ) : (
                <span style={{ width: 10 }} />
              )}

              {(call.kind === "consult" || call.kind === "red_team") && callerName ? (
                <Group gap={5} wrap="nowrap" style={{ minWidth: 0 }}>
                  {callerProviderId && <ProviderIcon providerId={callerProviderId} size={13} framed={false} />}
                  <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{callerName}</Text>
                  <Text size="11px" c="dimmed" style={{ opacity: 0.45, flexShrink: 0 }}>→</Text>
                  {call.providerId ? (
                    <ProviderIcon providerId={call.providerId} size={13} framed={false} />
                  ) : (
                    <Icon size={13} weight="duotone" color="var(--uya-accent-text)" aria-hidden="true" />
                  )}
                  <Text size="xs" fw={500} c="var(--uya-text-primary)" style={{ flexShrink: 0 }}>
                    {call.title ?? (call.kind === "red_team" ? "Ревью команды" : targetName)}
                  </Text>
                  {specMeta && (
                    <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                      · {specMeta}
                    </Text>
                  )}
                  {!call.title && taskPreview && (
                    <Text size="xs" c="dimmed" truncate="end" title={taskPreview}>
                      · {taskPreview}
                    </Text>
                  )}
                  {call.title && (
                    <Text size="xs" c="dimmed" truncate="end">
                      · {targetName}
                    </Text>
                  )}
                </Group>
              ) : (
                <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                  <Icon size={13} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />
                  <Text size="xs" fw={500} c="var(--uya-text-secondary)" truncate="end">
                    {title} · {targetName}
                  </Text>
                </Group>
              )}
            </Group>

            <Group gap={7} wrap="nowrap" style={{ flexShrink: 0 }}>
              {call.durationMs !== undefined && call.status !== "running" && (
                <Text size="xs" c="dimmed" ff="monospace">
                  {formatDurationCompact(call.durationMs)}
                </Text>
              )}
              {call.status === "running" ? (
                <Loader size={11} />
              ) : call.status === "done" ? (
                <Check size={12} weight="bold" color="var(--uya-positive)" />
              ) : (
                <Warning size={12} weight="bold" color="var(--uya-danger)" />
              )}
            </Group>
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

        {hasBody && (
          <Collapse id={summaryId} expanded={expanded}>
            <div className="handoff-card-body">
              {taskPreview && (
                <Text size="xs" c="dimmed" mb={6} lh={1.45}>
                  <span style={{ opacity: 0.7 }}>Задание: </span>{taskPreview}
                </Text>
              )}

              {call.status === "running" && !isRichDialogue && (
                <Group gap={7} py={2}>
                  <Loader size={10} type="dots" />
                  <Text size="xs" c="dimmed">
                    {call.kind === "red_team"
                      ? "Независимые модели проверяют код и ищут слабые места…"
                      : `Ждём ответ от ${targetName}${specMeta ? ` (${specMeta})` : ""}…`}
                  </Text>
                </Group>
              )}

              {call.fallbackFromProviderId && (
                <Text size="xs" c="dimmed" mb={6}>
                  {call.fallbackFromProviderId} недоступен. Задача передана {targetName}.
                </Text>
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
                <Stack gap={10}>
                  {call.critiques.map((item, idx) => (
                    <div key={`${item.reviewer}-${idx}`} className="redteam-lens-block">
                      <Group gap={6} mb={4} wrap="nowrap">
                        {item.providerId && <ProviderIcon providerId={item.providerId} size={13} framed={false} />}
                        <Text size="12px" fw={580} c="var(--uya-text-primary)">{item.reviewer}</Text>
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
                </Stack>
              )}

              {(!isRichDialogue || call.status === "error") && call.summary && (
                <Text size="12px" c="dimmed" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {call.summary}
                </Text>
              )}
            </div>
          </Collapse>
        )}
      </div>
    </div>
  );
}
