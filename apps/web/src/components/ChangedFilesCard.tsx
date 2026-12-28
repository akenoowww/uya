import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { Badge, Button, Group, Text, UnstyledButton } from "@mantine/core";
import {
  ArrowCounterClockwise, CaretDown, CaretRight, CaretUp, ChatCircleText, FileCode, GitDiff,
} from "@phosphor-icons/react";
import type { RunFileChange } from "@ide/protocol";
import { EMPTY_DIFF_REVIEW_COMMENTS, formatReviewCountRu, useDiffReviewStore } from "../diffReview";
import { WorkbenchContext } from "../workbenchContext";
import { HintTooltip } from "./Tooltip";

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
  hasGitChanges = true,
  onReviewFile,
  onRestoreCheckpoint,
}: {
  files: readonly RunFileChange[];
  checkpointId?: string;
  workspacePath?: string | null;
  hasGitChanges?: boolean;
  onReviewFile: (file?: RunFileChange) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [folded, setFolded] = useState(false);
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
        <Group gap={8} wrap="wrap" align="center" style={{ minWidth: 0 }}>
          <UnstyledButton
            type="button"
            className="changed-files-toggle"
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
          >
            <GitDiff size={16} aria-hidden />
            Изменено {filePluralRu(files.length)}
            {folded ? <CaretRight size={12} /> : <CaretDown size={12} />}
          </UnstyledButton>
          <Group gap={6} wrap="nowrap" align="center">
            {counts.added > 0 && (
              <Text size="xs" fw={500} style={{ color: "var(--uya-positive)" }}>
                +{counts.added}
              </Text>
            )}
            {counts.modified > 0 && (
              <Text size="xs" fw={500} style={{ color: "var(--uya-warning)" }}>
                ~{counts.modified}
              </Text>
            )}
            {counts.deleted > 0 && (
              <Text size="xs" fw={500} style={{ color: "var(--uya-danger)" }}>
                −{counts.deleted}
              </Text>
            )}
          </Group>
        </Group>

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
                title="Откатить изменения этого запуска"
                rightSection={<ArrowCounterClockwise size={12} />}
                onClick={() => setConfirmUndo(true)}
              >
                Откатить
              </Button>
            )
          )}

          {hasGitChanges && (
            <HintTooltip side="top" label="Текущие изменения Git в файлах этого ответа">
              <Button size="compact-xs" variant="default" className="changed-files-review-btn" onClick={() => onReviewFile()}>
                Просмотреть изменения
              </Button>
            </HintTooltip>
          )}
        </Group>
      </div>

      {!folded && (
        <div className="changed-files-list">
          {visible.map((file) => {
            const tag = statusTag(file.status);
            const split = Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\"));
            const commentCount = commentCountByPath.get(file.path) ?? 0;
            return (
              <HintTooltip key={file.path} side="top" label={tag.title + " · " + file.path}>
                <UnstyledButton
                  type="button"
                  className="changed-file-row"
                  aria-label={tag.title + " · " + file.path}
                  onClick={() => onReviewFile(file)}
                >
                  <FileCode size={15} aria-hidden />
                  <span>{file.path.slice(split + 1)}</span>
                  {split > 0 && <small>{file.path.slice(0, split)}</small>}
                  {commentCount > 0 && (
                    <Badge
                      size="xs"
                      variant="light"
                      color="brand"
                      radius="xl"
                      ml="auto"
                      style={{ flexShrink: 0 }}
                      leftSection={<ChatCircleText size={10} weight="duotone" />}
                      title={`Замечания к diff: ${formatReviewCountRu(commentCount)}`}
                      aria-label={`Замечания к diff: ${formatReviewCountRu(commentCount)}`}
                    >
                      {commentCount}
                    </Badge>
                  )}
                  <b style={{ color: tag.color, ...(commentCount > 0 ? { marginInlineStart: 0 } : undefined) }}>
                    {tag.label}
                  </b>
                </UnstyledButton>
              </HintTooltip>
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
