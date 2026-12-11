import { ActionIcon, Alert, Badge, Button, Group } from "@mantine/core";
import { ArrowClockwise, Check, Columns, FloppyDisk, GitDiff, Rows } from "@phosphor-icons/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import type { RpcCall } from "@ide/protocol";
import { applyUnifiedDiff, isUnifiedDiff, parseUnifiedDiff, readPatchSource } from "./patchApply";
import type { MultiFilePatchEntry } from "./patchApply";
import { monacoThemeName, resolveColorScheme, themeTokens } from "./theme";
import "./editor.css";

export interface DiffTarget {
  mode: "git" | "apply" | "arena";
  path: string;
  staged?: boolean;
  proposedCode?: string;
  language?: string;
  multiFiles?: MultiFilePatchEntry[];
  arenaId?: string;
  arenaSlotId?: string;
  arenaLabel?: string;
}

interface Props {
  root: string | null;
  api: RpcCall;
  target: DiffTarget;
  refreshKey?: number;
  onApplied?: (path: string) => void;
}

export function DiffEditorPanel({ root, api, target, refreshKey = 0, onApplied }: Props) {
  const modelId = useId();
  const host = useRef<HTMLDivElement>(null);
  const diffEditorRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [inlineMode, setInlineMode] = useState(false);
  const inlineModeRef = useRef(inlineMode);
  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [revision, setRevision] = useState<string | null>(null);
  const [isNewFile, setIsNewFile] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const appliedPaths = useRef(new Set<string>());
  const selectedByPath = useRef(new Map<string, Set<number>>());
  const edits = useRef(new Map<string, { text: string; rev: string | null }>());
  const [manual, setManual] = useState(false);

  const entries = target.mode === "apply" ? target.multiFiles : undefined;
  const multiFiles = entries && entries.length > 1 ? entries : null;
  const activeEntry = entries?.[activeFileIndex];
  const activePath = activeEntry?.path ?? target.path;
  const activeCode = activeEntry?.diff ?? target.proposedCode;
  const activeLanguage = activeEntry ? "diff" : target.language;

  const isApply = target.mode === "apply";
  const hunks = useMemo(() => isApply && activeCode && isUnifiedDiff(activeLanguage, activeCode)
    ? parseUnifiedDiff(activeCode)?.hunks : undefined, [activeCode, activeLanguage, isApply]);
  const selected = selectedByPath.current.get(activePath);
  const skipped = selected?.size === 0;
  const hasSelection = multiFiles?.some(({ path }) => !appliedPaths.current.has(path) && selectedByPath.current.get(path)?.size !== 0);
  const filename = activePath.split("/").at(-1) ?? activePath;

  useEffect(() => {
    appliedPaths.current = new Set();
    selectedByPath.current.clear();
    edits.current.clear();
    setActiveFileIndex(0);
  }, [root, target.path, target.proposedCode]);

  useEffect(() => {
    inlineModeRef.current = inlineMode;
    diffEditorRef.current?.updateOptions({ renderSideBySide: !inlineMode });
  }, [inlineMode]);

  useEffect(() => {
    const container = host.current;
    if (!container || !root) return;
    let active = true;
    let diffEditor: editor.IStandaloneDiffEditor | undefined;
    let originalModel: editor.ITextModel | undefined;
    let modifiedModel: editor.ITextModel | undefined;

    setLoaded(false);
    setError("");
    setWarning("");
    const alreadyApplied = appliedPaths.current.has(activePath);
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

      const draft = edits.current.get(activePath);
      if (draft) {
        if (draft.rev !== fileRevision) throw new Error("Файл изменился. Перезагрузите патч, чтобы сбросить ручные правки.");
        return { original: fileText, modified: draft.text, rev: draft.rev, createNew };
      }
      const proposed = activeCode ?? fileText;
      if (isUnifiedDiff(activeLanguage, proposed)) {
        const applied = applyUnifiedDiff(fileText, proposed, selectedByPath.current.get(activePath));
        if (applied.ok) {
          return { original: fileText, modified: applied.text, rev: fileRevision, createNew };
        }
        return {
          original: fileText,
          modified: fileText,
          rev: fileRevision,
          createNew,
          note: `${applied.error} You can edit the right side manually before applying.`,
        };
      }
      return { original: fileText, modified: proposed, rev: fileRevision, createNew };
    };

    void Promise.all([loadData(), import("./editorMonaco")]).then(([data, { monaco }]) => {
      if (!active) return;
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
        originalEditable: false,
        readOnly: !isApply || selectedByPath.current.get(activePath)?.size === 0,
        minimap: { enabled: false },
        fontFamily: themeTokens()("mono"),
        fontSize: 12.5,
        lineHeight: 20,
        scrollBeyondLastLine: false,
        ignoreTrimWhitespace: false,
      });
      diffEditor.setModel({ original: originalModel, modified: modifiedModel });
      if (isApply) {
        setManual(edits.current.has(activePath));
        modifiedModel.onDidChangeContent(() => {
          if (!modifiedModel || !active) return;
          edits.current.set(activePath, { text: modifiedModel.getValue(), rev: data.rev });
          setManual(true);
          setSavedBanner(false);
        });
      }
      diffEditorRef.current = diffEditor;
      setLoaded(true);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not open diff view.");
    });

    return () => {
      active = false;
      diffEditorRef.current = null;
      diffEditor?.dispose();
      originalModel?.dispose();
      modifiedModel?.dispose();
    };
  }, [
    activeCode, activeEntry?.isNewFile, activeFileIndex, activeLanguage, activePath, api, isApply,
    modelId, reloadTick, refreshKey, root, target.arenaId, target.arenaSlotId, target.mode, target.staged,
  ]);

  async function applyChanges() {
    if (!root || !isApply || saving || skipped) return;
    if (!isNewFile && !revision) return;
    const modifiedText = diffEditorRef.current?.getModifiedEditor().getValue();
    if (modifiedText === undefined) return;
    const applied = appliedPaths.current;
    setSaving(true);
    setError("");
    try {
      if (isNewFile) {
        await api("workspace.create", { path: activePath, kind: "file", text: modifiedText, workspacePath: root });
        const created = await api("workspace.read", { path: activePath, workspacePath: root });
        setIsNewFile(false);
        setRevision(created.revision);
        diffEditorRef.current?.getOriginalEditor().setValue(created.text);
      } else {
        const saved = await api("workspace.write", {
          path: activePath,
          workspacePath: root,
          text: modifiedText,
          revision: revision!,
        });
        setRevision(saved.revision);
        diffEditorRef.current?.getOriginalEditor().setValue(saved.text);
      }
      applied.add(activePath);
      edits.current.delete(activePath);
      setSavedBanner(true);
      onApplied?.(activePath);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Could not apply changes.");
    } finally {
      setSaving(false);
    }
  }

  async function applyAllFiles() {
    if (!root || !multiFiles || saving) return;
    const completed = appliedPaths.current;
    setSaving(true);
    setError("");
    try {
      const planned: Array<{ path: string; createNew: boolean; text: string; revision?: string }> = [];
      for (const entry of multiFiles) {
        const selection = selectedByPath.current.get(entry.path);
        if (completed.has(entry.path) || selection?.size === 0) continue;
        const file = await readPatchSource(api, root, entry.path, entry.isNewFile);
        if (entry.path === activePath && (file?.revision ?? null) !== revision) {
          throw new Error(`${entry.path} changed. Reload the diff before applying.`);
        }
        const draft = edits.current.get(entry.path);
        if (draft && draft.rev !== (file?.revision ?? null)) throw new Error(entry.path + " изменился. Перезагрузите патч.");
        const applied = applyUnifiedDiff(file?.text ?? "", entry.diff, selection);
        if (!applied.ok) throw new Error(`${entry.path}: ${applied.error}`);
        const edited = draft?.text;
        planned.push({ path: entry.path, createNew: !file, text: edited ?? applied.text, revision: file?.revision });
      }
      for (const item of planned) {
        if (item.createNew) {
          await api("workspace.create", { path: item.path, kind: "file", text: item.text, workspacePath: root });
        } else {
          await api("workspace.write", { path: item.path, text: item.text, revision: item.revision!, workspacePath: root });
        }
        completed.add(item.path);
        edits.current.delete(item.path);
      }
      setSavedBanner(true);
      setReloadTick((value) => value + 1);
      onApplied?.(activePath);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Could not apply multi-file patch.");
    } finally {
      setSaving(false);
    }
  }

  const badgeLabel = target.mode === "arena"
    ? `Arena · ${target.arenaLabel ?? target.arenaSlotId}`
    : isApply
      ? "Apply Preview"
      : target.staged
        ? "Staged Diff"
        : "Working Diff";

  return (
    <section className="tool-pane editor-pane" aria-label="Diff viewer">
      <header className="tool-heading">
        <div className="editor-filename" title={activePath}>
          <GitDiff size={14} weight="duotone" />
          <span>{filename}</span>
          <Badge size="xs" variant="light" color={target.mode === "arena" ? "teal" : isApply ? "brand" : target.staged ? "teal" : "gray"} radius="sm">
            {badgeLabel}
          </Badge>
        </div>
        <Group gap={4} wrap="nowrap" className="tool-actions">
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            aria-label={inlineMode ? "Side-by-side diff" : "Inline diff"}
            title={inlineMode ? "Side-by-side diff" : "Inline diff"}
            onClick={() => setInlineMode((current) => !current)}
          >
            {inlineMode ? <Columns size={14} /> : <Rows size={14} />}
          </ActionIcon>
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            aria-label="Reload diff"
            title="Reload diff"
            disabled={saving}
            onClick={() => {
              edits.current.delete(activePath);
              setReloadTick((value) => value + 1);
            }}
          >
            <ArrowClockwise size={13} />
          </ActionIcon>
          {multiFiles && (
            <Button
              size="compact-xs"
              color="teal"
              variant="light"
              loading={saving}
              disabled={!loaded || !!warning || !hasSelection}
              leftSection={<FloppyDisk size={13} weight="duotone" />}
              onClick={() => void applyAllFiles()}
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
              disabled={!loaded || savedBanner || skipped || (!!warning && !manual) || (!revision && !isNewFile)}
              leftSection={savedBanner ? <Check size={12} weight="bold" /> : <FloppyDisk size={13} weight="duotone" />}
              onClick={() => void applyChanges()}
            >
              {savedBanner ? "Applied" : isNewFile ? "Create file" : "Apply to file"}
            </Button>
          )}
        </Group>
      </header>
      {multiFiles && (
        <Group gap={4} px={8} py={5} style={{ borderBottom: "1px solid var(--uya-border-subtle)", background: "var(--uya-bg-elevated)" }} wrap="wrap">
          {multiFiles.map((entry, idx) => (
            <Button
              key={entry.path}
              disabled={saving}
              size="compact-xs"
              variant={idx === activeFileIndex ? "light" : "subtle"}
              color={idx === activeFileIndex ? "brand" : "gray"}
              onClick={() => setActiveFileIndex(idx)}
            >
              {appliedPaths.current.has(entry.path) ? "✓ " : selectedByPath.current.get(entry.path)?.size === 0 ? "– " : ""}{entry.path}
            </Button>
          ))}
        </Group>
      )}
      {hunks && (hunks.length > 1 || multiFiles) && !appliedPaths.current.has(activePath) && (
        <div className="patch-fragments" aria-label="Выбор изменений">
          <span>{manual ? "Ручные правки · перезагрузите для выбора" : "Фрагменты"}</span>
          {hunks.map((hunk, index) => <label key={index} title={hunk.lines.join("\n").slice(0, 700)}>
            <input type="checkbox" disabled={!loaded || saving || manual} checked={selected?.has(index) ?? true}
              onChange={(event) => {
                const next = new Set(selected ?? hunks.keys());
                if (event.currentTarget.checked) next.add(index);
                else next.delete(index);
                selectedByPath.current.set(activePath, next);
                setLoaded(false);
                setReloadTick((value) => value + 1);
              }} />
            <span>стр. {hunk.oldStart || 1}</span>
            <b>+{hunk.lines.filter((line) => line.startsWith("+")).length}</b>
            <i>−{hunk.lines.filter((line) => line.startsWith("-")).length}</i>
          </label>)}
        </div>
      )}
      {warning && <Alert color="yellow" variant="light" py={5} px={10} radius={0}>{warning}</Alert>}
      {error && <p className="editor-inline-error" role="alert">{error}</p>}
      {!loaded && !error && <p className="editor-note" role="status">Loading diff…</p>}
      <div ref={host} className={`editor-host${loaded ? " editor-host-ready" : ""}`} aria-hidden={!loaded} />
    </section>
  );
}
