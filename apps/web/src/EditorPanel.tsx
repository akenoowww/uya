import { ActionIcon, Button, Loader } from "@mantine/core";
import { ArrowClockwise, Code, FileCode, FloppyDisk } from "@phosphor-icons/react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import type { EditorSelection, RpcCall } from "@ide/protocol";
import type { Draft, EditorDrafts } from "./editorDrafts";
import { saveEditorDraft } from "./editorDrafts";
import "./editor.css";
import { isMac } from "./shortcuts";
import { monacoThemeName, resolveColorScheme, themeTokens } from "./theme";
import { workspaceLabel } from "./workbenchStore";

interface EditorProps {
  root: string | null;
  path: string | null;
  api: RpcCall;
  drafts: EditorDrafts;
  active?: boolean;
  readOnly?: boolean;
  refreshKey?: number;
  revealLine?: number;
  revealNonce?: number;
  onDraftChange?(): void;
  onSelectionChange(selection: EditorSelection | null): void;
}

interface OpenEditorProps extends Omit<EditorProps, "root" | "path"> {
  root: string;
  path: string;
}

type SavedIndicatorPhase = "idle" | "visible" | "fading";

function OpenFileEditor({ root, path, api, drafts, active = true, readOnly = false, refreshKey = 0, revealLine, revealNonce, onSelectionChange, onDraftChange }: OpenEditorProps) {
  const modelId = useId();
  const host = useRef<HTMLDivElement>(null);
  const notifySelection = useRef(onSelectionChange);
  const notifyDraft = useRef(onDraftChange);
  const isActive = useRef(active);
  const isReadOnly = useRef(readOnly);
  const editorInstance = useRef<editor.IStandaloneCodeEditor | null>(null);
  const publishSelection = useRef<(() => void) | null>(null);
  const save = useRef<(() => void) | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedPhase, setSavedPhase] = useState<SavedIndicatorPhase>("idle");
  const [reloading, setReloading] = useState(false);
  const [diskChanged, setDiskChanged] = useState(false);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const draftKey = `${root}\0${path}`;
  const filename = workspaceLabel(path);

  function clearSavedTimers() {
    if (fadeTimerRef.current !== null) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }

  useLayoutEffect(() => { notifySelection.current = onSelectionChange; }, [onSelectionChange]);
  useLayoutEffect(() => { notifyDraft.current = onDraftChange; }, [onDraftChange]);
  useEffect(() => { notifyDraft.current?.(); }, [dirty, saving]);
  useLayoutEffect(() => {
    isActive.current = active;
    if (active) publishSelection.current?.();
  }, [active]);
  useLayoutEffect(() => {
    isReadOnly.current = readOnly;
    editorInstance.current?.updateOptions({ readOnly });
  }, [readOnly]);

  useEffect(() => {
    if (!loaded || !revealLine || revealLine < 1) return;
    const codeEditor = editorInstance.current;
    if (!codeEditor) return;
    codeEditor.revealLineInCenter(revealLine);
    codeEditor.setPosition({ lineNumber: revealLine, column: 1 });
    codeEditor.focus();
  }, [loaded, revealLine, revealNonce]);

  useEffect(() => {
    if (!loaded || refreshKey === 0) return;
    const draft = drafts.get(draftKey);
    if (!draft || draft.pendingSave) return;
    let current = true;
    void api("workspace.read", { path, workspacePath: root }).then((fresh) => {
      if (!current || fresh.revision === draft.baseline.revision) return;
      if (draft.text === draft.baseline.text) {
        draft.baseline = fresh;
        draft.text = fresh.text;
        const model = editorInstance.current?.getModel();
        if (model && model.getValue() !== fresh.text) {
          const view = editorInstance.current?.saveViewState();
          model.setValue(fresh.text);
          if (view) editorInstance.current?.restoreViewState(view);
        }
        setDiskChanged(false);
      } else {
        setDiskChanged(true);
      }
    }).catch(() => {});
    return () => { current = false; };
  }, [api, draftKey, drafts, loaded, path, refreshKey, root]);

  useEffect(() => {
    const container = host.current;
    if (!container) return;

    let current = true;
    let instance: editor.IStandaloneCodeEditor | undefined;
    let model: editor.ITextModel | undefined;
    let draft: Draft | undefined;
    const remembered = drafts.get(draftKey);
    const keepDraft = remembered && (remembered.pendingSave || remembered.baseline.text !== remembered.text);
    const file = keepDraft ? Promise.resolve(remembered.baseline) : api("workspace.read", { path, workspacePath: root });
    setLoaded(false);
    setError("");

    const showSavedFeedback = () => {
      if (!current) return;
      clearSavedTimers();
      setSavedPhase("visible");
      fadeTimerRef.current = setTimeout(() => {
        fadeTimerRef.current = null;
        if (current) setSavedPhase("fading");
      }, 1900);
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = null;
        if (current) setSavedPhase("idle");
      }, 2200);
    };

    void Promise.all([file, import("./editorMonaco")]).then(([file, { monaco }]) => {
      if (!current) return;
      const opened: Draft = keepDraft ? remembered : { baseline: file, text: file.text, view: remembered?.view ?? null };
      draft = opened;
      drafts.set(draftKey, opened);
      const resource = monaco.Uri.file(`${root}/${path}`);
      const resourceId = monaco.editor.getModel(resource) ? resource.with({ query: `editor=${modelId}` }) : resource;
      const textModel = monaco.editor.createModel(opened.text, undefined, resourceId);
      model = textModel;
      const codeEditor = monaco.editor.create(container, {
        model: textModel,
        theme: monacoThemeName(resolveColorScheme()),
        ariaLabel: `Редактирование ${path}`,
        readOnly: isReadOnly.current,
        automaticLayout: true,
        minimap: { enabled: false },
        fontFamily: themeTokens()("mono"),
        fontSize: 13,
        lineHeight: 21,
        padding: { top: 12, bottom: 10 },
        folding: true,
        // Monaco can reject an in-flight occurrence highlight when a docked editor closes.
        occurrencesHighlight: "off",
        scrollBeyondLastLine: false,
        links: false,
      });
      instance = codeEditor;
      editorInstance.current = codeEditor;
      if (opened.view) codeEditor.restoreViewState(opened.view);

      const reportSelection = () => {
        if (!isActive.current) return;
        const selection = codeEditor.getSelection();
        if (!selection || selection.isEmpty() || opened.baseline.text !== opened.text) {
          notifySelection.current(null);
          return;
        }
        notifySelection.current({ path, text: textModel.getValueInRange(selection), revision: opened.baseline.revision });
      };
      publishSelection.current = reportSelection;

      codeEditor.onDidChangeModelContent(() => {
        opened.text = textModel.getValue(undefined, true);
        const isDirty = opened.text !== opened.baseline.text;
        setDirty(isDirty);
        if (isDirty) {
          clearSavedTimers();
          setSavedPhase("idle");
        }
        reportSelection();
      });
      codeEditor.onDidChangeCursorSelection(reportSelection);

      const reflectChanges = () => {
        if (!current) return;
        setSaving(Boolean(opened.pendingSave));
        setDirty(opened.baseline.text !== opened.text);
        setError(opened.saveError ?? "");
        reportSelection();
      };

      const saveFile = () => {
        if (isReadOnly.current || opened.pendingSave || opened.text === opened.baseline.text) return;
        void saveEditorDraft(api, root, path, opened).then(() => {
          if (current) {
            if (!opened.saveError) {
              setDiskChanged(false);
              showSavedFeedback();
            }
            reflectChanges();
          } else {
            notifyDraft.current?.();
          }
        });
        reflectChanges();
      };

      save.current = saveFile;
      codeEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveFile);
      setLoaded(true);
      reflectChanges();
      if (opened.pendingSave) void opened.pendingSave.then(reflectChanges);
    }).catch((reason: unknown) => {
      if (current) setError(reason instanceof Error ? reason.message : "Не удалось открыть файл.");
    });

    return () => {
      current = false;
      clearSavedTimers();
      save.current = null;
      editorInstance.current = null;
      publishSelection.current = null;
      if (draft && instance) draft.view = instance.saveViewState();
      instance?.dispose();
      model?.dispose();
    };
  }, [api, draftKey, drafts, generation, modelId, path, root]);

  function reload() {
    clearSavedTimers();
    setSavedPhase("idle");
    setReloading(false);
    setDiskChanged(false);
    if (isReadOnly.current) return;
    if (isActive.current) notifySelection.current(null);
    drafts.delete(draftKey);
    setGeneration((value) => value + 1);
  }

  return (
    <section className="tool-pane editor-pane" aria-label="Редактор кода">
      <header className="tool-heading">
        <div className="editor-filename" title={path}>
          <FileCode size={14} weight="duotone" />
          <span>{filename}</span>
          {dirty && <span className="editor-dirty" aria-label="Есть несохранённые изменения" />}
        </div>
        <div className="tool-actions" style={{ alignItems: "center" }}>
          {savedPhase !== "idle" && (
            <span
              role="status"
              aria-live="polite"
              className={`editor-saved-badge${savedPhase === "fading" ? " is-fading" : ""}`}
              data-fading={savedPhase === "fading" ? "true" : undefined}
            >
              Сохранено ✓
            </span>
          )}
          <ActionIcon
            size="sm"
            onClick={() => dirty ? setReloading(true) : reload()}
            disabled={readOnly || saving}
            aria-label="Перезагрузить с диска"
            title="Перезагрузить с диска"
          >
            <ArrowClockwise size={13} />
          </ActionIcon>
          <ActionIcon
            size="sm"
            color={dirty ? "brand" : "gray"}
            variant={dirty ? "light" : "subtle"}
            loading={saving}
            onClick={() => save.current?.()}
            disabled={readOnly || !loaded || !dirty || saving}
            aria-label="Сохранить файл"
            title={`Сохранить файл (${isMac ? "⌘S" : "Ctrl+S"})`}
          >
            <FloppyDisk size={14} weight="duotone" />
          </ActionIcon>
        </div>
      </header>
      {diskChanged && !reloading && (
        <div className="editor-notice" role="status">
          <span>Файл изменился на диске, пока у вас есть несохранённые правки.</span>
          <Button size="compact-xs" variant="subtle" color="brand" onClick={reload} disabled={readOnly || saving}>
            Перезагрузить с диска
          </Button>
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setDiskChanged(false)}>
            Оставить локальную версию
          </Button>
        </div>
      )}
      {reloading && (
        <div className="editor-notice" role="status">
          <span>Сбросить локальные правки и перезагрузить файл?</span>
          <Button size="compact-xs" variant="subtle" color="red" onClick={reload} disabled={readOnly || saving}>
            Сбросить и перезагрузить
          </Button>
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setReloading(false)}>
            Продолжить правку
          </Button>
        </div>
      )}
      {error && <p className="editor-inline-error" role="alert">{error}</p>}
      {!loaded && !error && (
        <div className="editor-note" role="status" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Loader size={12} />
          <span>Загрузка файла…</span>
        </div>
      )}
      <div ref={host} className={`editor-host${loaded ? " editor-host-ready" : ""}`} aria-hidden={!loaded} />
    </section>
  );
}

export function EditorPanel({ root, path, ...props }: EditorProps) {
  if (!root || !path) {
    return (
      <section className="tool-pane editor-pane" aria-label="Редактор кода">
        <header className="tool-heading"><h2>Редактор кода</h2></header>
        <div className="editor-empty">
          <Code size={25} weight="duotone" aria-hidden="true" />
          <p>Выберите файл в проводнике</p>
        </div>
      </section>
    );
  }

  return <OpenFileEditor key={`${root}\0${path}`} root={root} path={path} {...props} />;
}
