import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Loader, Text, Textarea, UnstyledButton } from "@mantine/core";
import {
  ArrowClockwise, CaretDown, CaretUp, ChatCircleText, Check, Columns, FloppyDisk, GitDiff,
  PaperPlaneTilt, Rows, Trash, X,
} from "@phosphor-icons/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type { IDisposable, editor } from "monaco-editor";
import type { RpcCall, RunFileChange } from "@ide/protocol";
import { HintTooltip } from "./components/Tooltip";
import type { EditorDrafts } from "./editorDrafts";
import { diffSummary } from "./editorTabs";
import { applySelectedFiles, applyUnifiedDiff, checkEditorDraft, isUnifiedDiff, parseUnifiedDiff, readPatchSource } from "./patchApply";
import type { MultiFilePatchEntry } from "./patchApply";
import { patchSession, savePatch, syncPatchDraft } from "./patchSession";
import { useWorkbench } from "./workbenchContext";
import {
  type DiffReviewComment,
  EMPTY_DIFF_REVIEW_COMMENTS,
  formatDiffReviewPrompt,
  formatLineRange,
  formatReviewCountRu,
  formatSnippetPreview,
  useDiffReviewStore,
} from "./diffReview";
import { isMac } from "./shortcuts";
import { monacoThemeName, resolveColorScheme, themeTokens } from "./theme";
import { isImeComposing, workspaceLabel } from "./workbenchStore";
import "./editor.css";

export interface DiffTarget {
  mode: "git" | "apply" | "arena";
  path: string;
  staged?: boolean;
  /** Current Git changes in the files reported by one agent turn. */
  review?: { runId: string; files: readonly RunFileChange[] };
  proposedCode?: string;
  language?: string;
  multiFiles?: MultiFilePatchEntry[];
  arenaId?: string;
  arenaSlotId?: string;
  arenaLabel?: string;
}

interface DiffLineSelection {
  startLine: number;
  endLine: number;
  snippet: string;
}

interface CommentDraftTarget extends DiffLineSelection {
  path: string;
}

interface Props {
  root: string | null;
  api: RpcCall;
  drafts?: EditorDrafts;
  target: DiffTarget;
  refreshKey?: number;
  onApplied?: (path: string) => void;
}

export function DiffEditorPanel(props: Props) {
  const { store } = useWorkbench();
  const session = patchSession(store, props.target);
  return <DiffView key={session.id} {...props} session={session} />;
}

function DiffView({ root, api, drafts, target, refreshKey = 0, onApplied, session }: Props & {
  session: ReturnType<typeof patchSession>;
}) {
  const { store, attachContextToComposer, openDiffInApp, readEditorDrafts } = useWorkbench();
  const activeDrafts = drafts ?? readEditorDrafts();
  const modelId = useId();
  const host = useRef<HTMLDivElement>(null);
  const diffEditorRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const sentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [inlineChoice, setInlineChoice] = useState<boolean>();
  const inlineMode = inlineChoice ?? narrow;
  const inlineModeRef = useRef(inlineMode);
  const { saving, error: saveError, version } = useStore(session.status);
  const [summary, setSummary] = useState<ReturnType<typeof diffSummary>>();
  const [savedBanner, setSavedBanner] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [revision, setRevision] = useState<string | null>(null);
  const [isNewFile, setIsNewFile] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [activeFileIndex, setActiveFileIndex] = useState(session.index);
  const { completed, selections, revisions, edits } = session;
  const [manual, setManual] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [lineSelection, setLineSelection] = useState<DiffLineSelection | null>(null);
  const [commentDraft, setCommentDraft] = useState<CommentDraftTarget | null>(null);
  const [commentText, setCommentText] = useState("");
  const [trayExpanded, setTrayExpanded] = useState(true);
  const [sentBanner, setSentBanner] = useState(false);

  const workspaceComments = useDiffReviewStore((state) =>
    root ? (state.byWorkspace[root] ?? EMPTY_DIFF_REVIEW_COMMENTS) : EMPTY_DIFF_REVIEW_COMMENTS,
  );
  const addComment = useDiffReviewStore((state) => state.addComment);
  const removeComment = useDiffReviewStore((state) => state.removeComment);
  const clearWorkspaceComments = useDiffReviewStore((state) => state.clearWorkspaceComments);

  const entries = target.mode === "apply" ? target.multiFiles : undefined;
  const multiFiles = entries && entries.length > 1 ? entries : null;
  const activeEntry = entries?.[activeFileIndex];
  const activePath = activeEntry?.path ?? target.path;
  const activeCode = activeEntry?.diff ?? target.proposedCode;
  const activeLanguage = activeEntry ? "diff" : target.language;

  const isApply = target.mode === "apply";
  // An unrelated filesystem event must not silently rebase a reviewed proposal.
  const diskRefresh = isApply ? 0 : refreshKey;
  const replaceFile = isApply && !isNewFile && activeCode !== undefined && !isUnifiedDiff(activeLanguage, activeCode);
  const hunks = useMemo(() => isApply && activeCode && isUnifiedDiff(activeLanguage, activeCode)
    ? parseUnifiedDiff(activeCode)?.hunks : undefined, [activeCode, activeLanguage, isApply]);
  const selected = selections.get(activePath);
  const skipped = selected?.size === 0;
  const hasSelection = multiFiles?.some(({ path }) => !completed.has(path) && selections.get(path)?.size !== 0);
  const filename = workspaceLabel(activePath);
  const viewLabel = inlineMode ? "Сравнение рядом" : "В одном столбце";

  const currentFileCommentCount = useMemo(
    () => workspaceComments.filter((item) => item.path === activePath).length,
    [workspaceComments, activePath],
  );
  const orderedComments = useMemo(() => {
    const inActive: DiffReviewComment[] = [];
    const inOthers: DiffReviewComment[] = [];
    for (const item of workspaceComments) {
      if (item.path === activePath) inActive.push(item);
      else inOthers.push(item);
    }
    return [...inActive, ...inOthers];
  }, [workspaceComments, activePath]);

  useEffect(() => {
    if (isApply) diffEditorRef.current?.updateOptions({ readOnly: saving || skipped || savedBanner });
  }, [isApply, saving, skipped, savedBanner, loaded]);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const update = () => setNarrow(container.clientWidth < 700);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    inlineModeRef.current = inlineMode;
    diffEditorRef.current?.updateOptions({ renderSideBySide: !inlineMode });
  }, [inlineMode]);

  useEffect(() => {
    setLineSelection(null);
    setCommentDraft(null);
    setCommentText("");
  }, [activePath, root, reloadTick]);

  useEffect(() => {
    if (!commentDraft) return;
    const frame = requestAnimationFrame(() => commentInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [commentDraft]);

  useEffect(() => () => {
    if (sentTimerRef.current !== null) clearTimeout(sentTimerRef.current);
  }, []);

  useEffect(() => {
    const container = host.current;
    if (!container || !root) return;
    let active = true;
    let diffEditor: editor.IStandaloneDiffEditor | undefined;
    let diffListener: { dispose(): void } | undefined;
    let originalModel: editor.ITextModel | undefined;
    let modifiedModel: editor.ITextModel | undefined;
    let selectionDisposable: IDisposable | undefined;

    setLoaded(false);
    setSummary(undefined);
    setError("");
    setWarning("");
    setManual(edits.has(activePath));
    const alreadyApplied = completed.has(activePath);
    setSavedBanner(alreadyApplied);
    setIsNewFile(false);

    const loadData = async (): Promise<{
      original: string;
      modified: string;
      rev: string | null;
      createNew?: boolean;
      note?: string;
    }> => {
      if (target.mode === "arena" && target.arenaId && target.arenaSlotId) {
        const res = await api("arena.slotDiff", {
          arenaId: target.arenaId,
          slotId: target.arenaSlotId,
          path: activePath,
        });
        return {
          original: res.original ?? "",
          modified: res.modified ?? "",
          rev: null,
        };
      }
      if (target.mode === "git") {
        const res = await api("git.diff", { path: activePath, staged: target.staged, workspacePath: root });
        return {
          original: res.original ?? "",
          modified: res.modified ?? "",
          rev: null,
        };
      }

      const file = await readPatchSource(api, root, activePath, !alreadyApplied && activeEntry?.isNewFile);
      const fileText = file?.text ?? "";
      const fileRevision = file?.revision ?? null;
      const createNew = file === null;
      if (alreadyApplied) return { original: fileText, modified: fileText, rev: fileRevision };

      const draft = edits.get(activePath);
      if (draft) {
        if (draft.rev !== fileRevision) throw new Error("Файл изменился. Перезагрузите патч, чтобы сбросить ручные правки.");
        return { original: fileText, modified: draft.text, rev: draft.rev, createNew };
      }
      const proposed = activeCode ?? fileText;
      if (isUnifiedDiff(activeLanguage, proposed)) {
        const applied = applyUnifiedDiff(fileText, proposed, selections.get(activePath));
        if (applied.ok) {
          return { original: fileText, modified: applied.text, rev: fileRevision, createNew };
        }
        return {
          original: fileText,
          modified: fileText,
          rev: fileRevision,
          createNew,
          note: `${applied.error} Перед применением можно вручную исправить текст справа.`,
        };
      }
      return { original: fileText, modified: proposed, rev: fileRevision, createNew };
    };

    void Promise.all([loadData(), import("./editorMonaco")]).then(([data, { monaco }]) => {
      if (!active) return;
      if (isApply) {
        if (!alreadyApplied && revisions.has(activePath) && revisions.get(activePath) !== data.rev) {
          throw new Error(`${activePath} изменился. Перезагрузите патч.`);
        }
        revisions.set(activePath, data.rev);
      }
      setRevision(data.rev);
      setIsNewFile(Boolean(data.createNew));
      if (data.note) setWarning(data.note);

      const baseUri = monaco.Uri.file(`${root}/${activePath}`);
      originalModel = monaco.editor.createModel(data.original, undefined, baseUri.with({ query: `diff-orig=${modelId}-${activeFileIndex}-${reloadTick}` }));
      modifiedModel = monaco.editor.createModel(data.modified, undefined, baseUri.with({ query: `diff-mod=${modelId}-${activeFileIndex}-${reloadTick}` }));

      diffEditor = monaco.editor.createDiffEditor(container, {
        theme: monacoThemeName(resolveColorScheme()),
        automaticLayout: true,
        renderSideBySide: !inlineModeRef.current,
        useInlineViewWhenSpaceIsLimited: false,
        lineNumbersMinChars: 3,
        scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
        originalEditable: false,
        readOnly: !isApply || alreadyApplied || selections.get(activePath)?.size === 0,
        // The standalone gutter menu schedules context lookups after a hidden
        // panel has been disposed. Keep the inline revert control and our hunk selector.
        renderGutterMenu: false,
        occurrencesHighlight: "off",
        originalAriaLabel: `Исходный файл ${activePath}`,
        modifiedAriaLabel: `Результат изменений ${activePath}`,
        minimap: { enabled: false },
        fontFamily: themeTokens()("mono"),
        fontSize: 12.5,
        lineHeight: 20,
        scrollBeyondLastLine: false,
        ignoreTrimWhitespace: false,
      });
      diffListener = diffEditor.onDidUpdateDiff(() => {
        const changes = diffEditor?.getLineChanges();
        if (active && changes) setSummary(diffSummary(changes));
      });
      diffEditor.setModel({ original: originalModel, modified: modifiedModel });
      diffEditor.revealFirstDiff();
      const modifiedEditor = diffEditor.getModifiedEditor();
      selectionDisposable = modifiedEditor.onDidChangeCursorSelection(() => {
        if (!active) return;
        const model = modifiedEditor.getModel();
        const sel = modifiedEditor.getSelection();
        if (!model || !sel) {
          setLineSelection(null);
          return;
        }
        const lineCount = Math.max(1, model.getLineCount());
        const startLine = Math.min(lineCount, Math.max(1, sel.startLineNumber));
        let endLine = Math.min(lineCount, Math.max(startLine, sel.endLineNumber));
        if (!sel.isEmpty() && sel.endColumn === 1 && endLine > startLine) {
          endLine -= 1;
        }
        const snippet = model.getValueInRange({
          startLineNumber: startLine,
          startColumn: 1,
          endLineNumber: endLine,
          endColumn: model.getLineMaxColumn(endLine),
        });
        setLineSelection({ startLine, endLine, snippet });
      });
      if (isApply) {
        modifiedModel.onDidChangeContent(() => {
          if (!modifiedModel || !active) return;
          edits.set(activePath, { text: modifiedModel.getValue(undefined, true), rev: data.rev });
          syncPatchDraft(store, session);
          setManual(true);
          setSavedBanner(false);
        });
      }
      diffEditorRef.current = diffEditor;
      setLoaded(true);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Не удалось открыть diff.");
    });

    return () => {
      active = false;
      selectionDisposable?.dispose();
      diffEditorRef.current = null;
      diffListener?.dispose();
      diffEditor?.setModel(null);
      diffEditor?.dispose();
      originalModel?.dispose();
      modifiedModel?.dispose();
    };
  }, [
    activeCode, activeEntry?.isNewFile, activeFileIndex, activeLanguage, activePath, api, isApply,
    modelId, reloadTick, diskRefresh, root, target.arenaId, target.arenaSlotId, target.mode, target.staged, session, store, version, completed, revisions, edits, selections,
  ]);

  async function applyChanges(all = false) {
    if (!root || !isApply || saving || confirmReload) return;
    if (!all && (!loaded || skipped || (!isNewFile && !revision))) return;
    const saved = await savePatch(store, session, async () => {
      if (all && multiFiles) return applySelectedFiles(api, root, multiFiles, {
        completed, selections, revisions, edits, drafts: activeDrafts,
      });
      const model = diffEditorRef.current?.getModifiedEditor().getModel();
      if (!model) throw new Error("Перезагрузите патч и повторите попытку.");
      checkEditorDraft(activeDrafts, root, activePath);
      await api("workspace.applyEdits", {
        workspacePath: root, edits: [{ path: activePath, text: model.getValue(undefined, true), revision }],
      });
      return [activePath];
    });
    if (saved) onApplied?.(activePath);
  }

  function reload() {
    edits.delete(activePath);
    syncPatchDraft(store, session);
    revisions.delete(activePath);
    session.status.setState({ error: "" });
    setConfirmReload(false);
    setReloadTick((value) => value + 1);
  }

  function openCommentForm() {
    if (!root || !loaded) return;
    if (
      commentDraft
      && commentDraft.path === activePath
      && (!lineSelection || (lineSelection.startLine === commentDraft.startLine && lineSelection.endLine === commentDraft.endLine))
    ) {
      setCommentDraft(null);
      return;
    }
    let nextSelection = lineSelection;
    if (!nextSelection) {
      const modifiedEditor = diffEditorRef.current?.getModifiedEditor();
      const model = modifiedEditor?.getModel();
      const sel = modifiedEditor?.getSelection();
      if (model) {
        const lineCount = Math.max(1, model.getLineCount());
        const startLine = Math.min(lineCount, Math.max(1, sel?.startLineNumber ?? 1));
        let endLine = Math.min(lineCount, Math.max(startLine, sel?.endLineNumber ?? startLine));
        if (sel && !sel.isEmpty() && sel.endColumn === 1 && endLine > startLine) {
          endLine -= 1;
        }
        nextSelection = {
          startLine,
          endLine,
          snippet: model.getValueInRange({
            startLineNumber: startLine,
            startColumn: 1,
            endLineNumber: endLine,
            endColumn: model.getLineMaxColumn(endLine),
          }),
        };
      } else {
        nextSelection = { startLine: 1, endLine: 1, snippet: "" };
      }
    }
    setCommentDraft({
      path: activePath,
      startLine: nextSelection.startLine,
      endLine: nextSelection.endLine,
      snippet: nextSelection.snippet,
    });
    setSentBanner(false);
  }

  function submitComment() {
    if (!root || !commentDraft) return;
    const added = addComment({
      workspacePath: root,
      path: commentDraft.path,
      startLine: commentDraft.startLine,
      endLine: commentDraft.endLine,
      snippet: commentDraft.snippet,
      comment: commentText,
    });
    if (!added) return;
    setCommentText("");
    setCommentDraft(null);
    setTrayExpanded(true);
    setSentBanner(false);
  }

  function jumpToComment(item: DiffReviewComment) {
    if (item.path === activePath) {
      const modifiedEditor = diffEditorRef.current?.getModifiedEditor();
      const model = modifiedEditor?.getModel();
      if (!modifiedEditor || !model) return;
      const lineCount = Math.max(1, model.getLineCount());
      const startLine = Math.min(lineCount, Math.max(1, item.startLine));
      const endLine = Math.min(lineCount, Math.max(startLine, item.endLine));
      modifiedEditor.revealLineInCenter(startLine);
      modifiedEditor.setSelection({
        startLineNumber: startLine,
        startColumn: 1,
        endLineNumber: endLine,
        endColumn: model.getLineMaxColumn(endLine),
      });
      modifiedEditor.focus();
      return;
    }
    if (multiFiles) {
      const idx = multiFiles.findIndex((entry) => entry.path === item.path);
      if (idx >= 0) {
        setConfirmReload(false);
        session.index = idx;
        setActiveFileIndex(idx);
        return;
      }
    }
    if (target.mode === "git") {
      openDiffInApp({ mode: "git", path: item.path, staged: target.staged });
    }
  }

  function sendCommentsToAgent() {
    if (!root || workspaceComments.length === 0 || store.getState().choosingProject) return;
    const formatted = formatDiffReviewPrompt(workspaceComments);
    if (!formatted) return;
    const existing = store.getState().attachments.find((item) => item.path === "@review-comments");
    const payload = existing ? `${existing.text}\n\n---\n\n${formatted}` : formatted;
    const count = workspaceComments.length;
    const defaultPrompt = count === 1
      ? "Проработай замечание к diff из вложения @review-comments и внеси исправления."
      : `Проработай ${formatReviewCountRu(count)} к diff из вложения @review-comments и внеси исправления.`;
    attachContextToComposer("@review-comments", payload, defaultPrompt);
    clearWorkspaceComments(root);
    setCommentDraft(null);
    setCommentText("");
    if (sentTimerRef.current !== null) clearTimeout(sentTimerRef.current);
    setSentBanner(true);
    sentTimerRef.current = setTimeout(() => {
      sentTimerRef.current = null;
      setSentBanner(false);
    }, 3200);
  }

  const badgeLabel = target.mode === "arena"
    ? `Арена · ${target.arenaLabel ?? target.arenaSlotId}`
    : isApply
      ? replaceFile ? "Весь файл" : "Предпросмотр"
      : target.staged
        ? "В индексе"
        : "Рабочая копия";

  const commentButtonLabel = lineSelection
    ? (lineSelection.startLine === lineSelection.endLine
      ? `Комментарий к стр. ${lineSelection.startLine}`
      : `Комментарий к стр. ${lineSelection.startLine}–${lineSelection.endLine}`)
    : "Комментарий к файлу";

  const previewSnippet = commentDraft ? formatSnippetPreview(commentDraft.snippet, 2) : "";

  return (
    <section className="tool-pane editor-pane diff-pane" aria-label="Просмотр diff">
      <header className="tool-heading diff-heading">
        <div className="editor-filename" title={activePath}>
          <GitDiff size={14} weight="duotone" />
          <HintTooltip label={activePath}><span>{filename}</span></HintTooltip>
          <Badge size="xs" variant="light" color={target.mode === "arena" ? "teal" : isApply ? "brand" : target.staged ? "teal" : "gray"} radius="sm" style={{ flexShrink: 0 }}>
            {badgeLabel}
          </Badge>
        </div>
        <Group gap={4} wrap="wrap" className="tool-actions">
          {summary && summary.count > 0 && (
            <HintTooltip label={`Добавлено строк: ${summary.added}. Удалено: ${summary.removed}. Фрагментов: ${summary.count}.`}>
              <span className="diff-summary">
                <span>+{summary.added}</span><span>−{summary.removed}</span>
              </span>
            </HintTooltip>
          )}
          {summary && summary.count > 1 && (
            <>
              <HintTooltip label="Предыдущий фрагмент">
                <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Предыдущий фрагмент"
                  onClick={() => diffEditorRef.current?.goToDiff("previous")}><CaretUp size={14} /></ActionIcon>
              </HintTooltip>
              <HintTooltip label="Следующий фрагмент">
                <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Следующий фрагмент"
                  onClick={() => diffEditorRef.current?.goToDiff("next")}><CaretDown size={14} /></ActionIcon>
              </HintTooltip>
            </>
          )}
          {root && !error && (
            <Button
              size="compact-xs"
              variant={commentDraft ? "light" : "subtle"}
              color={commentDraft ? "brand" : "gray"}
              disabled={!loaded}
              leftSection={<ChatCircleText size={13} weight="duotone" />}
              onClick={openCommentForm}
            >
              {commentButtonLabel}
            </Button>
          )}
          <HintTooltip label={viewLabel}>
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              aria-label={viewLabel}
              onClick={() => setInlineChoice(!inlineMode)}
            >
              {inlineMode ? <Columns size={14} /> : <Rows size={14} />}
            </ActionIcon>
          </HintTooltip>
          <HintTooltip label="Обновить diff">
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              aria-label="Обновить diff"
              disabled={saving}
              onClick={() => edits.has(activePath) ? setConfirmReload(true) : reload()}
            >
              <ArrowClockwise size={13} />
            </ActionIcon>
          </HintTooltip>
          {multiFiles && (
            <Button
              size="compact-xs"
              color="teal"
              variant="light"
              loading={saving}
              disabled={confirmReload || (!skipped && (!loaded || (!!warning && !manual))) || !hasSelection}
              leftSection={<FloppyDisk size={13} weight="duotone" />}
              onClick={() => void applyChanges(true)}
            >
              Применить выбранное
            </Button>
          )}
          {isApply && (
            <Button
              size="compact-xs"
              color={savedBanner ? "teal" : "ink"}
              variant="filled"
              loading={saving}
              disabled={confirmReload || !loaded || savedBanner || skipped || (!!warning && !manual) || (!revision && !isNewFile)}
              leftSection={savedBanner ? <Check size={12} weight="bold" /> : <FloppyDisk size={13} weight="duotone" />}
              onClick={() => void applyChanges()}
            >
              {savedBanner ? "Применено" : isNewFile ? "Создать файл" : replaceFile ? "Заменить файл" : "Применить к файлу"}
            </Button>
          )}
        </Group>
      </header>
      {multiFiles && (
        <Group gap={4} px={8} py={5} className="patch-files" wrap="wrap">
          {multiFiles.map((entry, idx) => (
            <Button
              key={entry.path}
              title={entry.path}
              disabled={saving}
              size="compact-xs"
              variant={idx === activeFileIndex ? "light" : "subtle"}
              color={idx === activeFileIndex ? "brand" : "gray"}
              onClick={() => { setConfirmReload(false); session.index = idx; setActiveFileIndex(idx); }}
            >
              {completed.has(entry.path) ? "✓ " : selections.get(entry.path)?.size === 0 ? "– " : ""}{entry.path}
            </Button>
          ))}
        </Group>
      )}
      {hunks && (hunks.length > 1 || multiFiles) && !completed.has(activePath) && (
        <div className="patch-fragments" aria-label="Выбор изменений">
          {multiFiles && (error || hunks.length > 1) && !manual && (
            <Button size="compact-xs" variant="subtle" color="gray" disabled={saving} onClick={() => {
              if (skipped) selections.delete(activePath);
              else selections.set(activePath, new Set());
              session.status.setState({ error: "" });
              setLoaded(false);
              setReloadTick((value) => value + 1);
            }}>{skipped ? "Включить файл" : "Исключить файл"}</Button>
          )}
          <span>{manual ? "Ручные правки · перезагрузите для выбора" : "Фрагменты"}</span>
          {hunks.map((hunk, index) => (
            <Checkbox
              key={index}
              size="xs"
              className="patch-fragment-check"
              title={hunk.lines.join("\n").slice(0, 700)}
              disabled={!loaded || saving || manual}
              checked={selected?.has(index) ?? true}
              label={
                <span className="patch-fragment-label">
                  <span>стр. {hunk.oldStart || 1}</span>
                  <b>+{hunk.lines.filter((line) => line.startsWith("+")).length}</b>
                  <i>−{hunk.lines.filter((line) => line.startsWith("-")).length}</i>
                </span>
              }
              onChange={(event) => {
                const next = new Set(selected ?? hunks.keys());
                if (event.currentTarget.checked) next.add(index);
                else next.delete(index);
                selections.set(activePath, next);
                session.status.setState({ error: "" });
                setLoaded(false);
                setReloadTick((value) => value + 1);
              }}
            />
          ))}
        </div>
      )}
      {confirmReload && <Alert color="yellow" variant="light" radius="md" role="alert">
        Сбросить ручные правки в файле {activePath}?
        <Group mt="xs" gap="xs">
          <Button size="compact-xs" variant="default" onClick={() => setConfirmReload(false)}>Отмена</Button>
          <Button size="compact-xs" color="red" disabled={saving} onClick={reload}>Сбросить правки</Button>
        </Group>
      </Alert>}
      {replaceFile && loaded && !savedBanner && (
        <p className="editor-note">При замене предложенный код станет полным содержимым файла {activePath}.</p>
      )}
      {saveError && <p className="editor-inline-error" role="alert">{saveError}</p>}
      {warning && <Alert color="yellow" variant="light" radius="md" py={5} px={10}>{warning}</Alert>}
      {error && <p className="editor-inline-error" role="alert">{error}</p>}
      {error && edits.has(activePath) && (
        <textarea
          aria-label="Несохранённая версия патча"
          className="patch-recovery"
          value={edits.get(activePath)!.text}
          readOnly
          spellCheck={false}
        />
      )}
      {commentDraft && (
        <div className="diff-review-form">
          <Group justify="space-between" gap={8} wrap="nowrap">
            <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
              <ChatCircleText size={13} weight="duotone" color="var(--uya-accent-text)" />
              <Text size="xs" ff="monospace" fw={600} c="var(--uya-text-primary)" truncate="end">
                {commentDraft.path}:{formatLineRange(commentDraft.startLine, commentDraft.endLine)}
              </Text>
            </Group>
            <ActionIcon
              size="xs"
              variant="subtle"
              color="gray"
              aria-label="Закрыть форму замечания"
              title="Закрыть (Esc)"
              onClick={() => setCommentDraft(null)}
            >
              <X size={12} />
            </ActionIcon>
          </Group>
          {previewSnippet && (
            <pre className="diff-review-snippet">{previewSnippet}</pre>
          )}
          <Textarea
            ref={commentInputRef}
            size="xs"
            autosize
            minRows={2}
            maxRows={5}
            aria-label="Текст замечания к diff"
            placeholder="Опишите, что нужно поправить в этом фрагменте…"
            value={commentText}
            onChange={(event) => setCommentText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                submitComment();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setCommentDraft(null);
              }
            }}
          />
          <Group justify="space-between" gap={8} wrap="wrap">
            <Text size="xs" c="dimmed">
              {isMac ? "⌘Enter" : "Ctrl+Enter"} — добавить · Esc — отмена
            </Text>
            <Group gap={6}>
              <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setCommentDraft(null)}>
                Закрыть
              </Button>
              <Button
                size="compact-xs"
                variant="filled"
                color="ink"
                disabled={!commentText.trim()}
                onClick={submitComment}
              >
                Добавить замечание
              </Button>
            </Group>
          </Group>
        </div>
      )}
      {!loaded && !error && (
        <div className="editor-note" role="status" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Loader size={12} />
          <span>Загрузка diff…</span>
        </div>
      )}
      <div ref={host} className={`editor-host${loaded ? " editor-host-ready" : ""}`} aria-hidden={!loaded} />
      {workspaceComments.length > 0 && (
        <div className="diff-review-tray" data-expanded={trayExpanded ? "true" : undefined}>
          <div className="diff-review-bar" data-expanded={trayExpanded ? "true" : undefined}>
            <UnstyledButton
              onClick={() => setTrayExpanded((open) => !open)}
              aria-expanded={trayExpanded}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}
            >
              {trayExpanded ? <CaretDown size={12} color="var(--uya-text-muted)" /> : <CaretUp size={12} color="var(--uya-text-muted)" />}
              <ChatCircleText size={13} weight="duotone" color="var(--uya-accent-text)" />
              <Text size="xs" fw={600} c="var(--uya-text-primary)">
                Замечания к diff: {workspaceComments.length}
              </Text>
              {currentFileCommentCount !== workspaceComments.length && (
                <Text size="xs" c="dimmed">
                  (в этом файле: {currentFileCommentCount})
                </Text>
              )}
            </UnstyledButton>
            <Group gap={4} wrap="nowrap">
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label="Очистить все замечания"
                title="Очистить все замечания"
                onClick={() => root && clearWorkspaceComments(root)}
              >
                <Trash size={12} />
              </ActionIcon>
              <Button
                size="compact-xs"
                variant="filled"
                color="ink"
                leftSection={<PaperPlaneTilt size={12} weight="duotone" />}
                onClick={sendCommentsToAgent}
              >
                Отправить {formatReviewCountRu(workspaceComments.length)} агенту
              </Button>
            </Group>
          </div>
          {trayExpanded && (
            <div className="diff-review-list">
              {orderedComments.map((item) => {
                const isCurrentFile = item.path === activePath;
                const lineRef = formatLineRange(item.startLine, item.endLine);
                const locationLabel = isCurrentFile ? lineRef : `${workspaceLabel(item.path)}:${lineRef}`;
                return (
                  <div
                    key={item.id}
                    className="diff-review-item"
                    data-other-file={!isCurrentFile ? "true" : undefined}
                  >
                    <UnstyledButton
                      onClick={() => jumpToComment(item)}
                      title={isCurrentFile ? `Перейти к ${lineRef}` : `Открыть ${item.path}:${lineRef}`}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: "flex",
                        alignItems: "baseline",
                        gap: 8,
                        textAlign: "start",
                      }}
                    >
                      <Badge
                        size="xs"
                        variant={isCurrentFile ? "light" : "outline"}
                        color={isCurrentFile ? "brand" : "gray"}
                        radius="xs"
                        ff="monospace"
                        style={{ flexShrink: 0 }}
                      >
                        {locationLabel}
                      </Badge>
                      <Text size="xs" c="var(--uya-text-primary)" lineClamp={2} style={{ minWidth: 0 }}>
                        {item.comment}
                      </Text>
                    </UnstyledButton>
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="gray"
                      aria-label="Удалить замечание"
                      title="Удалить замечание"
                      onClick={() => removeComment(item.id)}
                    >
                      <X size={11} />
                    </ActionIcon>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {sentBanner && workspaceComments.length === 0 && (
        <div className="diff-review-sent" role="status" aria-live="polite">
          <Check size={13} weight="bold" color="var(--uya-positive)" />
          <span>Замечания добавлены в чат</span>
        </div>
      )}
    </section>
  );
}
