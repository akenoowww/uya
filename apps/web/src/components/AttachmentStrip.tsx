import { useState } from "react";
import { Group, Modal, Progress, Text } from "@mantine/core";
import {
  BookOpen, File, FileArchive, FileCode, FilePdf, Files, FileText, GitDiff, TerminalWindow, X,
} from "@phosphor-icons/react";
import type { EditorSelection, RenderedPrompt, TextContext } from "@ide/protocol";
import { formatBytesCompact } from "../fileAttachments";
import type { ComposerFileAttachment, ComposerMediaAttachment } from "../fileAttachments";
import { useTopModal } from "../workbenchContext";
import { workspaceLabel } from "../workbenchStore";

interface AttachmentStripProps {
  contextPaths: readonly string[];
  attachments: readonly TextContext[];
  mediaAttachments: readonly ComposerMediaAttachment[];
  fileAttachments: readonly ComposerFileAttachment[];
  selection: EditorSelection | null;
  template: RenderedPrompt | null;
  budget?: { bytes: number; ratio: number; approxTokens: number };
  onRemoveContext: (path: string) => void;
  onRemoveAttachment: (path: string) => void;
  onRemoveMedia: (id: string) => void;
  onRemoveFile: (id: string) => void;
  onClearSelection: () => void;
  onClearTemplate: () => void;
  onOpenFile?: (path: string) => void;
}

const ARCHIVE_RE = /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;
const CODE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|json|yaml|yml|toml|html|css|scss|sql|md)$/i;

function FileAttachmentIcon({ name }: { name: string }) {
  if (ARCHIVE_RE.test(name)) return <FileArchive size={12} color="var(--uya-warning)" />;
  if (/\.pdf$/i.test(name)) return <FilePdf size={12} color="var(--uya-danger)" />;
  if (CODE_RE.test(name)) return <FileCode size={12} color="var(--uya-info)" />;
  return <File size={12} color="var(--uya-text-muted)" />;
}

export function AttachmentStrip({
  contextPaths,
  attachments,
  mediaAttachments,
  fileAttachments,
  selection,
  template,
  budget,
  onRemoveContext,
  onRemoveAttachment,
  onRemoveMedia,
  onRemoveFile,
  onClearSelection,
  onClearTemplate,
  onOpenFile,
}: AttachmentStripProps) {
  const [lightbox, setLightbox] = useState<ComposerMediaAttachment | null>(null);
  useTopModal(Boolean(lightbox));

  const imageItems = mediaAttachments.filter((item) => item.kind !== "document" && Boolean(item.previewUrl));
  const docItems = mediaAttachments.filter((item) => item.kind === "document" || !item.previewUrl);

  const hasAny = imageItems.length > 0
    || docItems.length > 0
    || fileAttachments.length > 0
    || contextPaths.length > 0
    || attachments.length > 0
    || Boolean(selection)
    || Boolean(template);

  if (!hasAny) return null;

  const showBudget = Boolean(budget && budget.bytes >= 64 * 1024);
  const budgetColor = budget
    ? (budget.ratio > 0.95 ? "red" : budget.ratio > 0.7 ? "yellow" : "brand")
    : "brand";
  const budgetTextColor = budgetColor === "red"
    ? "var(--uya-danger)"
    : budgetColor === "yellow"
      ? "var(--uya-warning)"
      : "dimmed";
  const budgetPercent = budget ? Math.min(100, Math.round(budget.ratio * 100)) : 0;

  return (
    <>
      <div className="composer-attachments-strip">
        {imageItems.length > 0 && (
          <div className="composer-media-row">
            {imageItems.map((item) => (
              <div key={item.id} className="composer-media-thumb" title={`${item.name} · ${formatBytesCompact(item.bytes)}`}>
                <button
                  type="button"
                  className="composer-media-thumb-btn"
                  onClick={() => setLightbox(item)}
                  aria-label={`Открыть изображение ${item.name}`}
                >
                  <img src={item.previewUrl} alt={item.name} />
                </button>
                <button
                  type="button"
                  className="composer-media-remove"
                  aria-label={`Убрать ${item.name}`}
                  title={`Убрать ${item.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveMedia(item.id);
                  }}
                >
                  <X size={10} weight="bold" />
                </button>
                <span className="composer-media-caption">{item.name}</span>
              </div>
            ))}
          </div>
        )}

        {(docItems.length > 0 || fileAttachments.length > 0 || contextPaths.length > 0 || attachments.length > 0 || selection || template) && (
          <div className="composer-chips-row">
            {docItems.map((item) => (
              <span key={item.id} className="composer-file-chip" title={`${item.name} (${formatBytesCompact(item.bytes)})`}>
                <FilePdf size={12} color="var(--uya-danger)" />
                <span className="composer-file-chip-name">{item.name}</span>
                <span className="pill-meta">{formatBytesCompact(item.bytes)}</span>
                <button
                  type="button"
                  className="composer-file-chip-remove"
                  aria-label={`Убрать ${item.name}`}
                  onClick={() => onRemoveMedia(item.id)}
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            ))}

            {fileAttachments.map((item) => (
              <span key={item.id} className="composer-file-chip" title={`${item.path} (${formatBytesCompact(item.bytes)})`}>
                <FileAttachmentIcon name={item.name} />
                <span className="composer-file-chip-name">{item.name}</span>
                {item.bytes > 0 && <span className="pill-meta">{formatBytesCompact(item.bytes)}</span>}
                <button
                  type="button"
                  className="composer-file-chip-remove"
                  aria-label={`Убрать ${item.name}`}
                  onClick={() => onRemoveFile(item.id)}
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            ))}

            {contextPaths.map((path) => (
              <span key={path} className="composer-file-chip" title={path}>
                {onOpenFile ? (
                  <button
                    type="button"
                    className="composer-file-chip-link"
                    onClick={() => onOpenFile(path)}
                  >
                    <FileCode size={12} color="var(--uya-info)" />
                    <span className="composer-file-chip-name">{workspaceLabel(path)}</span>
                  </button>
                ) : (
                  <>
                    <FileCode size={12} color="var(--uya-info)" />
                    <span className="composer-file-chip-name">{workspaceLabel(path)}</span>
                  </>
                )}
                <button
                  type="button"
                  className="composer-file-chip-remove"
                  aria-label={`Убрать ${path}`}
                  onClick={() => onRemoveContext(path)}
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            ))}

            {attachments.map((item) => {
              const isTerminal = item.path.startsWith("@terminal");
              const isGit = item.path.startsWith("@git");
              const byteSize = new TextEncoder().encode(item.text).byteLength;
              return (
                <span key={item.path} className="composer-file-chip" title={`${item.path} (${formatBytesCompact(byteSize)})`}>
                  {isTerminal ? (
                    <TerminalWindow size={12} color="var(--uya-positive)" />
                  ) : isGit ? (
                    <GitDiff size={12} color="var(--uya-accent-text)" />
                  ) : (
                    <FileText size={12} color="var(--uya-text-muted)" />
                  )}
                  <span className="composer-file-chip-name">{item.path}</span>
                  <span className="pill-meta">{formatBytesCompact(byteSize)}</span>
                  <button
                    type="button"
                    className="composer-file-chip-remove"
                    aria-label={`Убрать ${item.path}`}
                    onClick={() => onRemoveAttachment(item.path)}
                  >
                    <X size={11} weight="bold" />
                  </button>
                </span>
              );
            })}

            {selection && (
              <span className="composer-file-chip" title={selection.path}>
                <Files size={12} color="var(--uya-text-muted)" />
                <span className="composer-file-chip-name">Выделение · {workspaceLabel(selection.path)}</span>
                <button
                  type="button"
                  className="composer-file-chip-remove"
                  aria-label="Убрать выделенный код"
                  onClick={onClearSelection}
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            )}

            {template && (
              <span className="composer-file-chip">
                <BookOpen size={12} color="var(--uya-text-muted)" />
                <span className="composer-file-chip-name">Шаблон промпта</span>
                <button
                  type="button"
                  className="composer-file-chip-remove"
                  aria-label="Убрать шаблон промпта"
                  onClick={onClearTemplate}
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            )}

            {showBudget && budget && (
              <Group
                gap={5}
                wrap="nowrap"
                className="composer-budget-chip"
                title={`Контекст: ${formatBytesCompact(budget.bytes)} / 256 КБ (~${budget.approxTokens.toLocaleString()} токенов)`}
              >
                <Progress value={budgetPercent} size={3} w={36} color={budgetColor} radius="xl" />
                <Text size="xs" ff="monospace" c={budgetTextColor}>
                  {formatBytesCompact(budget.bytes)}
                </Text>
              </Group>
            )}
          </div>
        )}
      </div>

      <Modal
        opened={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox ? `${lightbox.name} · ${formatBytesCompact(lightbox.bytes)}` : ""}
        closeButtonProps={{ "aria-label": "Закрыть просмотр" }}
        size="lg"
        centered
      >
        {lightbox?.previewUrl && (
          <div className="attachment-lightbox-body">
            <img src={lightbox.previewUrl} alt={lightbox.name} className="attachment-lightbox-img" />
          </div>
        )}
      </Modal>
    </>
  );
}
