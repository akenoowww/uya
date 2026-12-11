import { useState } from "react";
import { Button, Group, Text, UnstyledButton } from "@mantine/core";
import { ArrowCounterClockwise, CaretDown, CaretUp, GitDiff } from "@phosphor-icons/react";
import type { RunFileChange } from "@ide/protocol";

function filePluralRu(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} файла`;
  return `${count} файлов`;
}

function statusTag(status: RunFileChange["status"]): { label: string; color: string } {
  switch (status) {
    case "added":
      return { label: "A", color: "var(--uya-positive)" };
    case "deleted":
      return { label: "D", color: "var(--uya-danger)" };
    default:
      return { label: "M", color: "var(--uya-warning)" };
  }
}

export function ChangedFilesCard({
  files,
  checkpointId,
  onReviewFile,
  onRestoreCheckpoint,
}: {
  files: readonly RunFileChange[];
  checkpointId?: string;
  onReviewFile: (file: RunFileChange) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [restoring, setRestoring] = useState(false);

  if (files.length === 0) return null;

  const visible = expanded ? files : files.slice(0, 3);
  const hiddenCount = Math.max(0, files.length - visible.length);

  return (
    <div className="changed-files-card">
      <div className="changed-files-head">
        <Group gap={10} wrap="nowrap" style={{ minWidth: 0 }}>
          <span className="changed-files-icon" aria-hidden="true">
            <GitDiff size={14} weight="regular" />
          </span>
          <div style={{ minWidth: 0 }}>
            <Text size="12px" fw={560} c="var(--uya-text-primary)">
              Изменено {filePluralRu(files.length)}
            </Text>
            <Text size="11px" c="dimmed">
              За время этого запуска
            </Text>
          </div>
        </Group>

        <Group gap={6} wrap="nowrap">
          {checkpointId && onRestoreCheckpoint && (
            confirmUndo ? (
              <Group gap={4} wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="light"
                  color="red"
                  loading={restoring}
                  onClick={async () => {
                    setRestoring(true);
                    try {
                      await onRestoreCheckpoint(checkpointId);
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
                rightSection={<ArrowCounterClockwise size={12} />}
                onClick={() => setConfirmUndo(true)}
              >
                Отменить
              </Button>
            )
          )}

          <Button
            size="compact-xs"
            variant="default"
            className="changed-files-review-btn"
            title="Открыть текущие изменения Git или файл"
            onClick={() => onReviewFile(files[0])}
          >
            Просмотреть изменения
          </Button>
        </Group>
      </div>

      {files.length > 0 && (
        <div className="changed-files-list">
          {visible.map((file) => {
            const tag = statusTag(file.status);
            return (
              <UnstyledButton
                key={file.path}
                className="changed-file-row"
                onClick={() => onReviewFile(file)}
              >
                <Text size="12px" ff="monospace" c="dimmed" truncate="end" style={{ flex: 1, minWidth: 0 }}>
                  {file.path}
                </Text>
                <Text size="11px" ff="monospace" fw={600} style={{ color: tag.color, flexShrink: 0 }}>
                  {tag.label}
                </Text>
              </UnstyledButton>
            );
          })}
          {hiddenCount > 0 && (
            <UnstyledButton className="changed-files-more" onClick={() => setExpanded(true)}>
              <Group gap={5} wrap="nowrap">
                <Text size="11px" c="dimmed">Показать ещё {filePluralRu(hiddenCount)}</Text>
                <CaretDown size={11} color="var(--uya-text-muted)" />
              </Group>
            </UnstyledButton>
          )}
          {expanded && files.length > 3 && (
            <UnstyledButton className="changed-files-more" onClick={() => setExpanded(false)}>
              <Group gap={5} wrap="nowrap">
                <Text size="11px" c="dimmed">Свернуть список</Text>
                <CaretUp size={11} color="var(--uya-text-muted)" />
              </Group>
            </UnstyledButton>
          )}
        </div>
      )}
    </div>
  );
}
