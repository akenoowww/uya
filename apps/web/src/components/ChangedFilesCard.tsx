import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { Badge, Button, Group, Text, UnstyledButton } from "@mantine/core";
import { ArrowCounterClockwise, CaretDown, CaretUp, ChatCircleText, GitDiff } from "@phosphor-icons/react";
import type { RunFileChange } from "@ide/protocol";
import { EMPTY_DIFF_REVIEW_COMMENTS, formatReviewCountRu, useDiffReviewStore } from "../diffReview";
import { WorkbenchContext } from "../workbenchContext";

function filePluralRu(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} файла`;
  return `${count} файлов`;
}

function statusTag(status: RunFileChange["status"]): { label: string; title: string; color: string } {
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
  workspacePath,
  onReviewFile,
  onRestoreCheckpoint,
}: {
  files: readonly RunFileChange[];
  checkpointId?: string;
  workspacePath?: string | null;
  onReviewFile: (file: RunFileChange) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const workbench = useContext(WorkbenchContext);
  const workspaceFromStore = useSyncExternalStore(
    useCallback((onChange) => (workbench ? workbench.store.subscribe(onChange) : () => {}), [workbench]),
    () => workbench?.store.getState().workspace?.path ?? null,
    () => null,
  );
  const effectiveWorkspace = workspacePath ?? workspaceFromStore;

  const workspaceComments = useDiffReviewStore((state) =>
    effectiveWorkspace ? (state.byWorkspace[effectiveWorkspace] ?? EMPTY_DIFF_REVIEW_COMMENTS) : EMPTY_DIFF_REVIEW_COMMENTS,
  );

  const commentCountByPath = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of workspaceComments) {
      counts.set(item.path, (counts.get(item.path) ?? 0) + 1);
    }
    return counts;
  }, [workspaceComments]);

  const counts = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    for (const file of files) {
      if (file.status === "added") added += 1;
      else if (file.status === "deleted") deleted += 1;
      else modified += 1;
    }
    return { added, modified, deleted };
  }, [files]);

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
            <Text size="xs" fw={560} c="var(--uya-text-primary)">
              Изменено {filePluralRu(files.length)}
            </Text>
            <Group gap={6} wrap="wrap" align="center">
              <Text size="xs" c="dimmed">
                За этот запуск
              </Text>
              {counts.added > 0 && (
                <Text size="xs" fw={500} style={{ color: "var(--uya-positive)" }}>
                  +{counts.added} доб.
                </Text>
              )}
              {counts.modified > 0 && (
                <Text size="xs" fw={500} style={{ color: "var(--uya-warning)" }}>
                  ~{counts.modified} изм.
                </Text>
              )}
              {counts.deleted > 0 && (
                <Text size="xs" fw={500} style={{ color: "var(--uya-danger)" }}>
                  −{counts.deleted} уд.
                </Text>
              )}
            </Group>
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
                title="Откатить изменения этого запуска"
                rightSection={<ArrowCounterClockwise size={12} />}
                onClick={() => setConfirmUndo(true)}
              >
                Откатить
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
            const commentCount = commentCountByPath.get(file.path) ?? 0;
            return (
              <UnstyledButton
                key={file.path}
                className="changed-file-row"
                onClick={() => onReviewFile(file)}
              >
                <Text size="xs" ff="monospace" c="dimmed" truncate="end" style={{ flex: 1, minWidth: 0 }}>
                  {file.path}
                </Text>
                <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                  {commentCount > 0 && (
                    <Badge
                      size="xs"
                      variant="light"
                      color="brand"
                      radius="xl"
                      leftSection={<ChatCircleText size={10} weight="duotone" />}
                      title={`Замечания к diff: ${formatReviewCountRu(commentCount)}`}
                      aria-label={`Замечания к diff: ${formatReviewCountRu(commentCount)}`}
                    >
                      {commentCount}
                    </Badge>
                  )}
                  <Text
                    size="xs"
                    ff="monospace"
                    fw={600}
                    title={tag.title}
                    aria-label={tag.title}
                    style={{ color: tag.color, flexShrink: 0 }}
                  >
                    {tag.label}
                  </Text>
                </Group>
              </UnstyledButton>
            );
          })}
          {hiddenCount > 0 && (
            <UnstyledButton className="changed-files-more" onClick={() => setExpanded(true)}>
              <Group gap={5} wrap="nowrap">
                <Text size="xs" c="dimmed">Показать ещё {filePluralRu(hiddenCount)}</Text>
                <CaretDown size={11} color="var(--uya-text-muted)" />
              </Group>
            </UnstyledButton>
          )}
          {expanded && files.length > 3 && (
            <UnstyledButton className="changed-files-more" onClick={() => setExpanded(false)}>
              <Group gap={5} wrap="nowrap">
                <Text size="xs" c="dimmed">Свернуть список</Text>
                <CaretUp size={11} color="var(--uya-text-muted)" />
              </Group>
            </UnstyledButton>
          )}
        </div>
      )}
    </div>
  );
}
