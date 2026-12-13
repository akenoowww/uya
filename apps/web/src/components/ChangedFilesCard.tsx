import { useState } from "react";
import { Button, Group, Text, UnstyledButton } from "@mantine/core";
import { ArrowCounterClockwise, CaretDown, CaretRight, CaretUp, FileCode, GitDiff } from "@phosphor-icons/react";
import type { RunFileChange } from "@ide/protocol";
import { HintTooltip } from "./Tooltip";

function filePluralRu(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} файла`;
  return `${count} файлов`;
}

function statusTag(status: RunFileChange["status"]) {
  switch (status) {
    case "added":
      return { label: "A", title: "Добавлен", color: "var(--uya-positive)" };
    case "deleted":
      return { label: "D", title: "Удалён", color: "var(--uya-danger)" };
    default:
      return { label: "M", title: "Изменён", color: "var(--uya-warning)" };
  }
}

export function ChangedFilesCard({
  files,
  checkpointId,
  hasGitChanges,
  onReviewFile,
  onRestoreCheckpoint,
}: {
  files: readonly RunFileChange[];
  checkpointId?: string;
  hasGitChanges: boolean;
  onReviewFile: (file?: RunFileChange) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [folded, setFolded] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [restoring, setRestoring] = useState(false);

  if (files.length === 0) return null;

  const visible = expanded ? files : files.slice(0, 3);
  const hiddenCount = Math.max(0, files.length - visible.length);

  return (
    <div className="changed-files-card">
      <div className="changed-files-head">
        <UnstyledButton type="button" className="changed-files-toggle" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
          <GitDiff size={16} aria-hidden />
          Изменено {filePluralRu(files.length)}
          {folded ? <CaretRight size={12} /> : <CaretDown size={12} />}
        </UnstyledButton>

        <Group gap={6}>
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

          {hasGitChanges && <HintTooltip side="top" label="Текущие изменения Git в файлах этого ответа">
            <Button size="compact-xs" variant="default" className="changed-files-review-btn" onClick={() => onReviewFile()}>
              Просмотреть изменения
            </Button>
          </HintTooltip>}
        </Group>
      </div>

      {!folded && (
        <div className="changed-files-list">
          {visible.map((file) => {
            const tag = statusTag(file.status);
            const split = Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\"));
            return (
              <HintTooltip key={file.path} side="top" label={tag.title + " · " + file.path}>
                <UnstyledButton type="button" className="changed-file-row" aria-label={tag.title + " · " + file.path}
                  onClick={() => onReviewFile(file)}>
                  <FileCode size={15} aria-hidden />
                  <span>{file.path.slice(split + 1)}</span>
                  {split > 0 && <small>{file.path.slice(0, split)}</small>}
                  <b style={{ color: tag.color }}>{tag.label}</b>
                </UnstyledButton>
              </HintTooltip>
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
