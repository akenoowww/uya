import { useState } from "react";
import { Badge, Button, Group, Paper, Text } from "@mantine/core";
import { Check, ShieldCheck, X } from "@phosphor-icons/react";
import type { ApprovalDecision, ApprovalRequest } from "@ide/protocol";

const TOOL_KIND_LABELS: Record<ApprovalRequest["toolKind"], string> = {
  shell: "Терминал",
  edit: "Правка",
  write: "Запись",
  read: "Чтение",
  search: "Поиск",
  fetch: "Сеть",
  other: "Инструмент",
};

export function ApprovalCard({
  request,
  onRespond,
  variant = "card",
}: {
  request: ApprovalRequest;
  onRespond: (requestId: string, decision: ApprovalDecision) => Promise<void> | void;
  variant?: "card" | "inline" | "studio";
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

  if (variant === "studio") {
    const canAllowOnce = request.options.some((option) => option.kind === "allow_once");
    const details = [request.path, request.command, request.detail].filter(Boolean).join("\n");
    return (
      <div className="ut-callout" role="alert">
        <strong>{request.title || request.toolName}</strong>
        {details && <pre>{details}</pre>}
        <div className="ut-row">
          {canAllowOnce && (
            <button
              type="button"
              className="ut-primary"
              disabled={submitting !== null}
              onClick={() => void decide("allow_once")}
            >
              Разрешить один раз
            </button>
          )}
          <button
            type="button"
            disabled={submitting !== null}
            onClick={() => void decide("reject")}
          >
            Отклонить
          </button>
        </div>
      </div>
    );
  }

  const detailText = request.command ?? request.path ?? request.detail;
  const kindLabel = TOOL_KIND_LABELS[request.toolKind] ?? request.toolKind;

  if (variant === "inline") {
    return (
      <div className="inline-approval-box" role="alert">
        <Group justify="space-between" gap={8} mb={6} wrap="nowrap">
          <Group gap={7} wrap="nowrap" style={{ minWidth: 0 }}>
            <ShieldCheck size={15} weight="duotone" color="var(--uya-warning)" aria-hidden="true" />
            <Text size="xs" fw={600} truncate="end">{request.title || `Подтвердить ${request.toolName}`}</Text>
          </Group>
          <Text size="xs" c="dimmed">{kindLabel}</Text>
        </Group>
        {detailText && <pre className="approval-detail">{detailText}</pre>}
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
      </div>
    );
  }

  return (
    <Paper withBorder radius="sm" p="8px 10px" my={8} className="approval-card" role="alert">
      <Group justify="space-between" gap={8} wrap="nowrap" mb={4}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <ShieldCheck size={15} weight="duotone" color="var(--uya-warning)" aria-hidden="true" />
          <Text size="xs" fw={650} truncate="end">{request.title || `Разрешить ${request.toolName}`}</Text>
        </Group>
        <Badge size="xs" variant="light" color="yellow">{kindLabel}</Badge>
      </Group>
      {detailText && <pre className="approval-detail">{detailText}</pre>}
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
