import { ActionIcon, Group, Paper, Text } from "@mantine/core";
import { CheckCircle, Info, WarningCircle, X, XCircle } from "@phosphor-icons/react";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import type { WorkbenchToastTone } from "../workbenchStore";

function ToastToneIcon({ tone }: { tone: WorkbenchToastTone }) {
  switch (tone) {
    case "success":
      return <CheckCircle size={15} weight="fill" color="var(--uya-positive)" aria-hidden="true" />;
    case "warning":
      return <WarningCircle size={15} weight="fill" color="var(--uya-warning)" aria-hidden="true" />;
    case "error":
      return <XCircle size={15} weight="fill" color="var(--uya-danger)" aria-hidden="true" />;
    default:
      return <Info size={15} weight="fill" color="var(--uya-accent-text)" aria-hidden="true" />;
  }
}

export function WorkbenchToasts() {
  const { dismissToast, pauseToast, resumeToast } = useWorkbench();
  const toasts = useWorkbenchState((state) => state.toasts);

  return (
    <div
      className="workbench-toasts"
      role="region"
      aria-label="Уведомления"
      aria-live="polite"
      aria-atomic="false"
      style={{
        position: "fixed",
        insetBlockEnd: 18,
        insetInlineEnd: 16,
        zIndex: 350,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        maxInlineSize: "min(360px, calc(100vw - 32px))",
        pointerEvents: "none",
      }}
    >
      {toasts.map((toast) => (
        <Paper
          key={toast.id}
          className={`workbench-toast workbench-toast-${toast.tone}`}
          role="status"
          withBorder
          radius="md"
          px={12}
          py={8}
          style={{
            pointerEvents: "auto",
            background: "var(--uya-bg-elevated)",
            boxShadow: "var(--uya-shadow-popover)",
          }}
          onMouseEnter={() => pauseToast(toast.id)}
          onMouseLeave={() => resumeToast(toast.id)}
          onFocus={() => pauseToast(toast.id)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              resumeToast(toast.id);
            }
          }}
        >
          <Group gap={8} wrap="nowrap" align="center">
            <ToastToneIcon tone={toast.tone} />
            <Text
              size="xs"
              c="var(--uya-text-primary)"
              style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", lineHeight: 1.4 }}
            >
              {toast.message}
            </Text>
            <ActionIcon
              size={24}
              variant="subtle"
              color="gray"
              aria-label={`Закрыть уведомление: ${toast.message}`}
              title="Закрыть"
              onClick={() => dismissToast(toast.id)}
            >
              <X size={12} aria-hidden="true" />
            </ActionIcon>
          </Group>
        </Paper>
      ))}
    </div>
  );
}
