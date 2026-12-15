import type {
  ApprovalPolicy, ConversationSummary, EditorSelection, EffortLevel, ExecutionMode, FileAttachment, MediaAttachment,
  OriginActor, Provider, RenderedPrompt, RoutingRule, RunInput, RunSummary, TextContext,
} from "@ide/protocol";
import type { SettingsControls } from "./SettingsDialog";
import { browserOnly, errorMessage } from "./bridge";
import { parseEffortArg, resolveSupportedEfforts } from "./components/EffortPicker";
import { buildJudgePrompt, extractRunReplyText } from "./components/JudgeModal";
import type { JudgePreset } from "./components/JudgeModal";
import type { ApplyPreviewRequest } from "./components/MarkdownView";
import { createCoreSession } from "./coreSession";
import { createDockLayout, newConversationId } from "./dockLayout";
import type { DiffTarget } from "./DiffEditorPanel";
import { hasPendingEditorSaves, hasUnsavedEditorDrafts, saveEditorDraft } from "./editorDrafts";
import { currentDocument, editorTabId, removeDocument, showDocument, type EditorTab } from "./editorTabs";
import {
  clipUtf8Text, convertNativePickedFiles, dedupeAttachmentName, importBrowserFiles,
  localizeNativeAttachmentError, MAX_FILE_ATTACHMENTS, MAX_MEDIA_ATTACHMENTS,
  MAX_TEXT_ATTACHMENT_BYTES, MAX_TEXT_ATTACHMENTS, MAX_TOTAL_MEDIA_BYTES, workspaceAttachmentPath,
} from "./fileAttachments";
import type { ComposerFileAttachment, ComposerMediaAttachment, ImportedAttachments } from "./fileAttachments";
import { isUnifiedDiff, parseMultiFileUnifiedDiff, parseUnifiedDiff } from "./patchApply";
import { parseSlashInvocation } from "./slashCommands";
import {
  agentApprovalKey, approvalScope, availableChatModes, buildWorkbenchSnapshot, canAcceptEdits, chatAccess, chatScope, isPlanning,
  keepSessionScope, parseAccessModeArg, runPolicy, selectedApproval, type ChatMode,
} from "./sessionControls";
import { resumeIdFor, terminalArgsFor } from "./nativeCli";
import { createFollowUps } from "./followUps";
import { createThreadFind } from "./threadFind";
import { nativeCatalog, nativeCommandList } from "./agentActivity";
import { readLatestTerminalOutput } from "./terminalBuffer";
import {
  COMPACT_TERMINAL_QUERY, NARROW_WINDOW, activeChatPane, conversationKey, createWorkbenchStore, hasBusyDestination,
  isPaneBusy, paneAlias, providerForPane, raceModelAvailable, resolveAccessMode, resolveLeadProvider, resolveModel,
  resolveRaceProviders, resolveTeamProviders, routingTargets, saveAgentPrefs, switchAgentDraft, utf8Bytes, workspaceLabel, workspacePermission,
} from "./workbenchStore";
import type { ChatPane, FollowUpDraft, RightPanelView, RunMediaPreview, SidebarView, UiLayoutMode, WorkMode } from "./workbenchStore";

export type SynapseModalTab = "matrix" | "capabilities" | "missions";

export interface ProjectConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  alternative?: { label: string; action: () => void };
  destructive?: boolean;
  onConfirm: () => void;
}

function unavailableProviderMessage(providers: readonly Provider[], providerId?: string | null) {
  if (providerId) {
    const name = providers.find((provider) => provider.id === providerId)?.name ?? providerId;
    return `Провайдер «${name}» недоступен для чата. Проверьте его в разделе «Подключения».`;
  }
  return "Нет доступных моделей. Откройте «Подключения», чтобы подключить CLI или локальную модель.";
}

export function createWorkbench() {
  const store = createWorkbenchStore();
  const threadFind = createThreadFind();
  keepSessionScope(store);
  const dock = createDockLayout(store);
  const core = createCoreSession(store);
  const followUps = createFollowUps(store, (draft) => sendAgentMessage(undefined, undefined, draft));
  const settings: { current: SettingsControls | null } = { current: null };
  const projectConfirm: { current: ((request: ProjectConfirmRequest) => void) | null } = { current: null };
  const judgeDialog: { current: (() => void) | null } = { current: null };
  const synapseDialog: { current: ((tab?: SynapseModalTab) => void) | null } = { current: null };
  const teamDialog: { current: ((target: "team" | "race") => void) | null } = { current: null };
  const filePickerFallback: { current: (() => void) | null } = { current: null };

  function persistPrefs() {
    const s = store.getState();
    saveAgentPrefs({
      uiMode: s.uiMode,
      workMode: s.workMode,
      leadProviderId: s.leadProviderId,
      leadModel: s.leadModel,
      leadEffort: s.leadEffort,
      teamProviderIds: s.teamProviderIds,
      raceProviderIds: s.raceProviderIds,
      raceModels: s.raceModels,
      permissionMode: s.accessPreferences.legacyDefault,
      workspacePermissions: s.accessPreferences.byWorkspace,
      rightPanelOpen: s.rightPanelPreference,
    });
  }

  function openFileInApp(path: string, line?: number) {
    const state = store.getState();
    if (!state.workspace || state.choosingProject) return;
    if (state.uiMode === "classic") {
      dock.openFile(path, line);
      return;
    }
    store.setState((current) => showDocument({ kind: "file", path }, current, line));
  }

  function openDiffInApp(target: DiffTarget) {
    const state = store.getState();
    if (!state.workspace || state.choosingProject) return;
    if (state.uiMode === "classic") {
      dock.openDiff(target);
      return;
    }
    store.setState((current) => showDocument({ kind: "diff", target }, current));
  }

  function closeEditorTab(tab?: EditorTab) {
    const state = store.getState();
    const root = state.workspace?.path;
    const target = tab ?? currentDocument(state);
    if (!root || !target || state.uiMode !== "agent" || state.choosingProject) return;
    const matches = (entry: EditorTab) => editorTabId(entry) === editorTabId(target);
    if (!state.editorTabs.some(matches)) return;
    if (target.kind === "diff") {
      store.setState(removeDocument(state, target));
      return;
    }
    const key = root + "\0" + target.path;
    const draft = state.editorDrafts.get(key);
    const original = draft?.text;
    const current = () => {
      const next = store.getState();
      return !next.choosingProject && next.workspace?.path === root && next.editorDrafts === state.editorDrafts
        && next.editorDrafts.get(key) === draft && next.editorTabs.some(matches);
    };
    const finish = () => {
      if (!current() || draft?.pendingSave || draft?.text !== original) return;
      state.editorDrafts.delete(key);
      store.setState((now) => removeDocument(now, target));
    };
    if (draft?.pendingSave) {
      void draft.pendingSave.then(() => { if (current() && draft.text === draft.baseline.text) finish(); });
      return;
    }
    if (!draft || draft.text === draft.baseline.text) return finish();
    projectConfirm.current?.({
      title: "Сохранить изменения?",
      description: "В файле «" + target.path + "» есть несохранённые правки.",
      confirmLabel: "Сохранить",
      alternative: { label: "Не сохранять", action: finish },
      onConfirm: () => {
        if (!current() || !state.bridge || draft.text !== original) return;
        void saveEditorDraft(state.bridge.rpc, root, target.path, draft).then(() => {
          if (!current()) return;
          if (draft.saveError) core.reportError(draft.saveError);
          else if (draft.text === draft.baseline.text) finish();
        });
      },
    });
  }

  core.setUiCommandHandler((command) => {
    switch (command.action) {
      case "open_file":
        if (command.path) openFileInApp(command.path, command.line);
        break;
      case "open_diff":
        if (command.path) openDiffInApp({ mode: "git", path: command.path, staged: false });
        break;
      case "focus_split": {
        if (!command.paneId) break;
        const state = store.getState();
        const found = state.dock.chatPanes.find((pane, index) => {
          const provider = providerForPane(state.providers, pane.config, index);
          return pane.id === command.paneId
            || paneAlias(provider, pane.config, index) === command.paneId
            || provider?.id === command.paneId;
        });
        if (found) dock.activate(found.id);
        break;
      }
    }
  });

  function pushPromptHistory(paneId: string, prompt: string) {
    store.setState((state) => {
      const prev = state.panePromptHistory[paneId] ?? [];
      const next = prev.at(-1) === prompt ? prev : [...prev, prompt].slice(-25);
      return { panePromptHistory: { ...state.panePromptHistory, [paneId]: next } };
    });
  }

  function setPaneDraft(paneId: string, text: string) {
    store.setState((state) => ({
      paneDrafts: { ...state.paneDrafts, [paneId]: text },
    }));
  }

  function getActiveChatPane(): ChatPane | undefined {
    return activeChatPane(store.getState().dock);
  }

  function openThreadFind(paneId?: string) {
    const pane = paneId ?? (store.getState().uiMode === "agent" ? "agent" : getActiveChatPane()?.id);
    return pane ? threadFind.open(pane) : false;
  }

  function activeRunIdForPane(paneId: string): string | undefined {
    const state = store.getState();
    const pane = state.dock.chatPanes.find((entry) => entry.id === paneId);
    if (!pane) return undefined;
    const key = conversationKey(state.workspace?.path ?? null, pane.config.conversationId);
    const runIds = state.paneRuns[key] ?? [];
    for (let i = runIds.length - 1; i >= 0; i -= 1) {
      const detail = state.details[runIds[i]];
      if (detail?.run.status === "running") return detail.run.id;
    }
    return undefined;
  }

  async function measureContextFile(path: string) {
    const { bridge, workspace } = store.getState();
    if (!bridge || !workspace) return;
    try {
      const file = await bridge.rpc("workspace.read", { path, workspacePath: workspace.path });
      store.setState((state) => ({
        contextSizes: { ...state.contextSizes, [path]: utf8Bytes(file.text) },
      }));
    } catch {
      // Size estimation is best-effort; backend enforces the authoritative limit.
    }
  }

  function toggleContext(path: string) {
    const adding = !store.getState().contextPaths.includes(path);
    store.setState((state) => ({
      contextPaths: adding ? [...state.contextPaths, path] : state.contextPaths.filter((item) => item !== path),
    }));
    if (adding) void measureContextFile(path);
  }

  function attachFile(path: string) {
    if (!store.getState().contextPaths.includes(path)) {
      toggleContext(path);
    }
  }

  function pushAgentPromptHistory(prompt: string) {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    store.setState((state) => {
      const prev = state.agentPromptHistory;
      const next = prev.at(-1) === trimmed ? prev : [...prev, trimmed].slice(-30);
      return { agentPromptHistory: next };
    });
  }

  function captureAttachmentScope() {
    const state = store.getState();
    const activePane = activeChatPane(state.dock);
    const conversationScope = state.uiMode === "classic"
      ? (activePane ? `${activePane.id}:${activePane.config.conversationId ?? ""}` : "classic:none")
      : state.activeConversationId;
    return {
      root: state.workspace?.path ?? null,
      uiMode: state.uiMode,
      conversationScope,
    };
  }

  function applyImportedAttachments(
    imported: ImportedAttachments,
    expected: { root: string | null; uiMode: UiLayoutMode; conversationScope: string },
  ) {
    const currentScope = captureAttachmentScope();
    if (
      currentScope.root !== expected.root
      || currentScope.uiMode !== expected.uiMode
      || currentScope.conversationScope !== expected.conversationScope
    ) {
      return;
    }

    const current = store.getState();
    const errors = [...imported.errors];
    if (browserOnly) {
      if (imported.mediaAttachments.length) errors.push("Для фото и PDF используйте настольное приложение Uya.");
      const blocks = imported.textAttachments.map(({ path, text }) => {
        let longest = 2;
        for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
        const fence = "`".repeat(longest + 1);
        return [path, fence, text, fence].join("\n");
      });
      const combined = [current.composer, ...blocks].filter(Boolean).join("\n\n");
      if (utf8Bytes(combined) > 256 * 1024) errors.push("Разделите файлы на несколько черновиков. Лимит импорта — 256 КБ.");
      else if (blocks.length) insertInComposer(blocks.join("\n\n"));
      core.reportError(errors.join(" · "));
      return;
    }
    const nextContextPaths = [...current.contextPaths];
    const newlyAddedContext: string[] = [];
    for (const path of imported.contextPaths) {
      if (!nextContextPaths.includes(path)) {
        if (nextContextPaths.length >= 20) {
          errors.push(`${path}: достигнут лимит 20 файлов проекта в контексте.`);
          continue;
        }
        nextContextPaths.push(path);
        newlyAddedContext.push(path);
      }
    }

    const nextTextAttachments = [...current.attachments];
    const usedTextPaths = new Set(nextTextAttachments.map((entry) => entry.path));
    for (const item of imported.textAttachments) {
      const isSpecialVirtual = item.path.startsWith("@git") || item.path.startsWith("@terminal");
      if (isSpecialVirtual) {
        const existingIdx = nextTextAttachments.findIndex((entry) => entry.path === item.path);
        if (existingIdx >= 0) {
          nextTextAttachments[existingIdx] = item;
          continue;
        }
      }
      if (nextTextAttachments.length >= MAX_TEXT_ATTACHMENTS) {
        errors.push(`${item.path}: достигнут лимит ${MAX_TEXT_ATTACHMENTS} текстовых вложений.`);
        continue;
      }
      const uniquePath = isSpecialVirtual ? item.path : dedupeAttachmentName(item.path, usedTextPaths);
      usedTextPaths.add(uniquePath);
      nextTextAttachments.push({ path: uniquePath, text: item.text });
    }

    const nextMediaAttachments = [...current.mediaAttachments];
    let totalMediaBytes = nextMediaAttachments.reduce((sum, item) => sum + item.bytes, 0);
    for (const item of imported.mediaAttachments) {
      if (nextMediaAttachments.length >= MAX_MEDIA_ATTACHMENTS) {
        errors.push(`${item.name}: можно прикрепить максимум ${MAX_MEDIA_ATTACHMENTS} медиафайлов.`);
        continue;
      }
      if (totalMediaBytes + item.bytes > MAX_TOTAL_MEDIA_BYTES) {
        errors.push(`${item.name}: превышен общий лимит медиавложений 20 МБ.`);
        continue;
      }
      nextMediaAttachments.push(item);
      totalMediaBytes += item.bytes;
    }

    const nextFileAttachments = [...current.fileAttachments];
    for (const item of imported.fileAttachments) {
      if (nextFileAttachments.some((existing) => existing.path === item.path && existing.name === item.name)) {
        continue;
      }
      if (nextFileAttachments.length >= MAX_FILE_ATTACHMENTS) {
        errors.push(`${item.name}: можно прикрепить максимум ${MAX_FILE_ATTACHMENTS} файлов.`);
        continue;
      }
      nextFileAttachments.push(item);
    }

    store.setState({
      contextPaths: nextContextPaths,
      attachments: nextTextAttachments,
      mediaAttachments: nextMediaAttachments,
      fileAttachments: nextFileAttachments,
      error: errors.length ? errors.join(" · ") : "",
    });
    for (const path of newlyAddedContext) {
      void measureContextFile(path);
    }
  }

  async function attachNativeFiles() {
    const state = store.getState();
    const scope = captureAttachmentScope();
    if (!state.bridge) {
      filePickerFallback.current?.();
      return;
    }
    try {
      const picked = await state.bridge.pickAttachments(scope.root);
      if (!picked.length) return;
      applyImportedAttachments(convertNativePickedFiles(picked), scope);
    } catch (reason) {
      // Fall back to HTML file input if running outside Tauri or picker unavailable.
      if (filePickerFallback.current) {
        filePickerFallback.current();
      } else {
        core.reportError(localizeNativeAttachmentError(errorMessage(reason)));
      }
    }
  }

  async function attachBrowserFiles(files: readonly File[], options?: { fromClipboard?: boolean }) {
    if (!files.length) return;
    const state = store.getState();
    const scope = captureAttachmentScope();
    const existingMediaBytes = state.mediaAttachments.reduce((sum, item) => sum + item.bytes, 0);
    const imported = await importBrowserFiles(files, {
      ...options,
      existingMediaCount: state.mediaAttachments.length,
      existingMediaBytes,
    });
    applyImportedAttachments(imported, scope);
  }

  async function attachDroppedPaths(paths: readonly string[]) {
    if (!paths.length) return;
    const state = store.getState();
    const { bridge } = state;
    if (!bridge) return;
    const scope = captureAttachmentScope();
    try {
      const read = await bridge.readDroppedAttachments([...paths], scope.root);
      if (!read.length) return;
      applyImportedAttachments(convertNativePickedFiles(read), scope);
    } catch (reason) {
      core.reportError(localizeNativeAttachmentError(errorMessage(reason)));
    }
  }

  function removeMediaAttachment(id: string) {
    store.setState((state) => ({
      mediaAttachments: state.mediaAttachments.filter((item) => item.id !== id),
    }));
  }

  function removeFileAttachment(id: string) {
    store.setState((state) => ({
      fileAttachments: state.fileAttachments.filter((item) => item.id !== id),
    }));
  }

  function clearComposerAttachments() {
    store.setState({
      contextPaths: [],
      attachments: [],
      mediaAttachments: [],
      fileAttachments: [],
      selection: null,
    });
  }

  function validateProviderMedia(provider: Provider, media: readonly ComposerMediaAttachment[]): string | null {
    if (!media.length) return null;
    const hasImages = media.some((item) => item.mimeType.startsWith("image/"));
    const hasDocs = media.some((item) => item.mimeType === "application/pdf");
    if (hasImages && !provider.supportsImageInput) {
      return `«${provider.name}» не поддерживает изображения. Выберите Codex, Claude Code, Antigravity, Gemini или vision-модель.`;
    }
    if (hasDocs && !provider.supportsDocumentInput) {
      return `«${provider.name}» не поддерживает PDF-документы. Выберите Claude Code, Gemini или OpenCode.`;
    }
    return null;
  }

  function toProtocolFiles(files: readonly ComposerFileAttachment[]): FileAttachment[] | undefined {
    if (!files.length) return undefined;
    return files.map(({ name, path, bytes, mimeType }) => ({
      name,
      path,
      bytes,
      ...(mimeType ? { mimeType } : {}),
    }));
  }

  function toProtocolMedia(media: readonly ComposerMediaAttachment[]): MediaAttachment[] | undefined {
    if (!media.length) return undefined;
    return media.map(({ name, mimeType, base64, bytes, kind }) => ({
      name,
      mimeType,
      base64,
      bytes,
      ...(kind ? { kind } : {}),
    }));
  }

  const MAX_PREVIEW_RUNS = 16;
  const MAX_PREVIEW_TOTAL_CHARS = 24 * 1024 * 1024;

  function recordRunMediaPreviews(runId: string, media: readonly ComposerMediaAttachment[]) {
    const previews: RunMediaPreview[] = media
      .filter((item): item is ComposerMediaAttachment & { previewUrl: string } => Boolean(item.previewUrl))
      .map(({ name, mimeType, previewUrl }) => ({ name, mimeType, previewUrl }));
    if (!previews.length) return;
    store.setState((state) => {
      const entries = Object.entries(state.runMediaPreviews).filter(([id]) => id !== runId);
      entries.push([runId, previews]);
      let totalChars = entries.reduce(
        (sum, [, list]) => sum + list.reduce((inner, item) => inner + item.previewUrl.length, 0),
        0,
      );
      while (entries.length > MAX_PREVIEW_RUNS || (entries.length > 1 && totalChars > MAX_PREVIEW_TOTAL_CHARS)) {
        const evicted = entries.shift();
        if (evicted) {
          totalChars -= evicted[1].reduce((inner, item) => inner + item.previewUrl.length, 0);
        }
      }
      return { runMediaPreviews: Object.fromEntries(entries) };
    });
  }

  function consumeSentAttachments(snapshot: {
    contextPaths: readonly string[];
    attachments: readonly TextContext[];
    mediaAttachments: readonly ComposerMediaAttachment[];
    fileAttachments: readonly ComposerFileAttachment[];
    selection: EditorSelection | null;
  }) {
    const sentContextSet = new Set(snapshot.contextPaths);
    const sentAttachmentKeys = new Set(snapshot.attachments.map((item) => `${item.path}\0${item.text}`));
    const sentMediaIds = new Set(snapshot.mediaAttachments.map((item) => item.id));
    const sentFileIds = new Set(snapshot.fileAttachments.map((item) => item.id));
    store.setState((current) => ({
      contextPaths: current.contextPaths.filter((path) => !sentContextSet.has(path)),
      attachments: current.attachments.filter((item) => !sentAttachmentKeys.has(`${item.path}\0${item.text}`)),
      mediaAttachments: current.mediaAttachments.filter((item) => !sentMediaIds.has(item.id)),
      fileAttachments: current.fileAttachments.filter((item) => !sentFileIds.has(item.id)),
      selection: current.selection === snapshot.selection ? null : current.selection,
    }));
  }

  async function attachGitDiff(staged = false) {
    const { bridge, workspace, activeConversationId } = store.getState();
    if (!bridge || !workspace) {
      core.reportError("Сначала откройте папку Git-проекта.");
      return;
    }
    const expectedRoot = workspace.path;
    const expectedConv = activeConversationId;
    core.reportError("");
    try {
      const result = await bridge.rpc("git.diff", { staged, workspacePath: expectedRoot });
      const latest = store.getState();
      if (latest.workspace?.path !== expectedRoot || latest.activeConversationId !== expectedConv) return;
      if (!result.diff.trim()) {
        core.reportError(staged ? "Нет подготовленных (staged) правок Git." : "В рабочем дереве нет несохранённых правок Git.");
        return;
      }
      const label = staged ? "@git-staged" : "@git-diff";
      const clipped = clipUtf8Text(result.diff, MAX_TEXT_ATTACHMENT_BYTES);
      store.setState((state) => ({
        attachments: [
          ...state.attachments.filter((item) => item.path !== label),
          { path: label, text: clipped.text },
        ],
        ...(clipped.truncated ? { error: `Diff обрезан до 128 КБ для вложения ${label}.` } : {}),
      }));
    } catch (reason) {
      core.reportError(errorMessage(reason));
    }
  }

  function attachTerminal() {
    const snapshot = readLatestTerminalOutput(80, store.getState().workspace?.path ?? null);
    if (!snapshot) {
      core.reportError("Вывод терминала пока пуст.");
      return;
    }
    core.reportError("");
    const label = `@terminal (${snapshot.title})`;
    const clipped = clipUtf8Text(snapshot.text, MAX_TEXT_ATTACHMENT_BYTES);
    store.setState((state) => ({
      attachments: [
        ...state.attachments.filter((item) => !item.path.startsWith("@terminal")),
        { path: label, text: clipped.text },
      ],
    }));
  }

  function removeAttachment(path: string) {
    store.setState((state) => ({
      attachments: state.attachments.filter((item) => item.path !== path),
    }));
  }

  async function openExternalUrl(url: string) {
    const { bridge } = store.getState();
    if (!bridge) return;
    try {
      await bridge.openExternalUrl(url);
    } catch (reason) {
      core.reportError(errorMessage(reason));
    }
  }

  function previewDiffFromCode(request: ApplyPreviewRequest) {
    const state = store.getState();
    if (!state.workspace) {
      core.reportError("Чтобы сравнить или применить изменения, откройте папку проекта.");
      return;
    }
    const diff = isUnifiedDiff(request.language, request.code);
    const files = request.multiFiles ?? (diff ? parseMultiFileUnifiedDiff(request.code) : undefined);
    if (diff && !files?.length && !parseUnifiedDiff(request.code)) {
      core.reportError("Не удалось разобрать патч целиком. Поддерживаются создание и изменение текстовых файлов без удаления и переименования.");
      return;
    }
    const targetPath = files?.[0]?.path ?? request.suggestedPath ?? state.inspectorFilePath ?? state.dock.filePath;
    if (!targetPath) {
      core.reportError("Откройте файл в редакторе или укажите путь для сравнения.");
      return;
    }
    openDiffInApp({
      mode: "apply",
      path: targetPath,
      proposedCode: request.code,
      language: request.language,
      multiFiles: files,
    });
  }

  function startNewConversation(paneId: string) {
    const pane = store.getState().dock.chatPanes.find((entry) => entry.id === paneId);
    if (pane?.config.conversationId) {
      void core.closeConversationSession(pane.config.conversationId);
    }
    dock.newConversation(paneId);
  }

  function openSearch(query?: string) {
    const trimmed = query?.trim();
    store.setState((state) => ({
      sidebar: "search",
      ...(state.uiMode === "agent" ? { terminalOpen: false, rightPanelOpen: true, rightPanelView: "search" as RightPanelView } : {}),
      searchQuerySeed: trimmed ? { query: trimmed, nonce: Date.now() } : state.searchQuerySeed,
    }));
  }

  function showTerminalSession(provider?: Provider, session?: { args?: string[]; title: string; fresh?: boolean }) {
    const state = store.getState();
    const cwd = state.workspace?.path ?? null;
    const id = JSON.stringify(session
      ? [cwd, provider?.id, session.args ?? [], session.fresh ? crypto.randomUUID() : null]
      : [cwd, provider?.id ?? null]);
    const existing = state.terminalSessions.some((session) => session.id === id);
    store.setState({
      terminalSessions: existing ? state.terminalSessions : [...state.terminalSessions, {
        id, cwd, title: session?.title ?? provider?.name ?? "Оболочка",
        ...(provider ? { program: provider.command, args: (session?.args ?? provider.terminalArgs)?.slice() } : {}),
      }],
      activeTerminalSessionId: id,
      terminalOpen: true,
    });
  }

  function openProviderTerminal(id: string): boolean {
    const state = store.getState();
    const provider = state.providers.find((entry) => entry.id === id);
    if (!state.bridge || state.choosingProject || !provider?.available || !provider.terminal || !provider.command) return false;
    showTerminalSession(provider);
    return true;
  }

  function openNativeCli(providerId?: string, action: "open" | "new" | "resume" = "open") {
    const state = store.getState();
    const lead = resolveLeadProvider(state.providers, state.leadProviderId);
    const pane = state.uiMode !== "agent" ? getActiveChatPane() : undefined;
    const active = pane ? providerForPane(state.providers, pane.config, state.dock.chatPanes.indexOf(pane)) : lead;
    const provider = providerId
      ? state.providers.find((p) => [p.id, p.name, p.command].some((value) => value?.toLowerCase() === providerId.toLowerCase()))
      : active;
    if (!state.bridge || state.choosingProject || !provider?.terminal || !provider.available || !provider.command) {
      core.reportError("CLI недоступен. Проверьте установку в разделе «Подключения».");
      return false;
    }
    const selected = active?.id === provider.id;
    const model = selected ? (pane ? pane.config.model : state.leadModel) : undefined;
    const requestedEffort = selected ? (pane ? pane.config.effort : state.leadEffort) : undefined;
    const effort = requestedEffort && resolveSupportedEfforts(provider, model ?? provider.defaultModel).includes(requestedEffort)
      ? requestedEffort : undefined;
    const agent = selected && !pane ? state.cliAgent : undefined;
    const conversation = pane?.config.conversationId ?? state.activeConversationId;
    const key = conversationKey(state.workspace?.path ?? null, conversation);
    const details = (state.paneRuns[key] ?? []).map((id) => state.details[id]).filter(Boolean);
    const resume = action === "resume" ? resumeIdFor(provider, details) : undefined;
    if (action === "resume" && !resume) {
      core.reportError("В этом чате пока нет завершённой сессии CLI для продолжения.");
      return false;
    }
    const args = terminalArgsFor(provider, model, effort, agent, resume);
    const title = [provider.name, resume ? "сеанс" : agent || model].filter(Boolean).join(" · ");
    showTerminalSession(provider, { args, title, fresh: action === "new" });
    return true;
  }

  function openWorkspaceTerminal() {
    const state = store.getState();
    if (!state.bridge || state.choosingProject) return;
    showTerminalSession();
  }

  function addWorkspaceTerminalSession() {
    const state = store.getState();
    if (!state.bridge || state.choosingProject) return;
    const cwd = state.workspace?.path ?? null;
    const primaryId = JSON.stringify([cwd, null]);
    if (!state.terminalSessions.some((session) => session.id === primaryId)) {
      showTerminalSession();
      return;
    }
    const existingCount = state.terminalSessions.filter((session) => session.cwd === cwd && !session.program).length;
    const baseName = cwd ? workspaceLabel(cwd) : "Оболочка";
    const id = `${primaryId}#${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    store.setState({
      terminalSessions: [...state.terminalSessions, {
        id,
        cwd,
        title: `${baseName} ${existingCount + 1}`,
      }],
      activeTerminalSessionId: id,
      terminalOpen: true,
    });
  }

  function terminalFoldsSidebar() {
    return store.getState().terminalOpen && globalThis.matchMedia?.(COMPACT_TERMINAL_QUERY).matches;
  }

  function toggleTerminalDrawer() {
    const state = store.getState();
    if (state.terminalOpen) {
      store.setState({ terminalOpen: false });
    } else if (state.terminalSessions.some((session) =>
      session.id === state.activeTerminalSessionId && session.cwd === (state.workspace?.path ?? null))) {
      store.setState({ terminalOpen: true });
    } else {
      openWorkspaceTerminal();
    }
  }

  function closeTerminalSession(id: string) {
    store.setState((state) => {
      const root = state.workspace?.path ?? null;
      const closed = state.terminalSessions.find((session) => session.id === id);
      const terminalSessions = state.terminalSessions.filter((session) => session.id !== id);
      const patch = {
        terminalSessions,
        ...(closed && !closed.program && closed.cwd === root ? { pendingTerminalCommand: null } : {}),
      };
      if (state.activeTerminalSessionId !== id) return patch;
      const next = terminalSessions.findLast((session) => session.cwd === root);
      return { ...patch, activeTerminalSessionId: next?.id ?? null, terminalOpen: Boolean(next) };
    });
  }

  function runInTerminal(command: string) {
    const trimmed = command.trim();
    const state = store.getState();
    if (!trimmed || !state.bridge || state.choosingProject) return;
    openWorkspaceTerminal();
    store.setState({ pendingTerminalCommand: { command: trimmed, nonce: Date.now() } });
  }

  function sendVerifyFailureToAgent() {
    const state = store.getState();
    const verify = state.activeVerify;
    if (!verify) return;
    const label = `@verify (${verify.command})`;
    const header = `Command: ${verify.command}\nStatus: ${verify.status} (exit ${verify.exitCode ?? "?"})\n\n`;
    store.setState((current) => ({
      attachments: [
        ...current.attachments.filter((item) => !item.path.startsWith("@verify")),
        { path: label, text: header + verify.output },
      ],
    }));
    if (state.uiMode === "agent") {
      store.setState((current) => ({
        composer: current.composer.trim() ? current.composer : `Исправь падающую проверку в ${label}.`,
      }));
      requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
      return;
    }
    const target = getActiveChatPane();
    if (target) {
      dock.activate(target.id);
      if (!(state.paneDrafts[target.id] ?? "").trim()) {
        setPaneDraft(target.id, `Исправь падающую проверку в ${label}.`);
      }
      requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>(`textarea[data-pane-input="${CSS.escape(target.id)}"]`)?.focus();
      });
    }
  }

  async function generateCommitMessage(staged: boolean): Promise<string | null> {
    const state = store.getState();
    const { bridge, workspace, providers } = state;
    if (!bridge || !workspace) {
      core.reportError("Сначала откройте проект с репозиторием Git.");
      return null;
    }
    const provider = providers.find((item) => item.available && item.structured);
    if (!provider) {
      core.reportError("No structured provider available to generate a commit message.");
      return null;
    }
    core.reportError("");
    try {
      const diffResult = await bridge.rpc("git.diff", { staged, workspacePath: workspace.path });
      if (!diffResult.diff.trim()) {
        core.reportError(staged ? "No staged changes to summarize." : "No working tree changes to summarize.");
        return null;
      }
      const started = await bridge.rpc("runs.start", {
        workspacePath: workspace.path,
        providerId: provider.id,
        accessMode: "isolated",
        mode: "manual",
        prompt: [
          "Write a concise Conventional Commit message summarizing the attached Git diff.",
          "Return ONLY the commit message (single subject line <= 72 chars; optional brief bullet body only if multiple distinct changes).",
          "No markdown fences, quotes, or commentary.",
        ].join(" "),
        attachments: [{ path: staged ? "@git-staged" : "@git-diff", text: diffResult.diff.slice(0, 60_000) }],
      });
      const deadline = Date.now() + 20_000;
      let detail = await bridge.rpc("runs.get", { id: started.id });
      while (detail.run.status === "running" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        detail = await bridge.rpc("runs.get", { id: started.id });
      }
      if (detail.run.status === "running") {
        void bridge.rpc("runs.cancel", { id: started.id }).catch(() => {});
        core.reportError("Timed out generating commit message.");
        return null;
      }
      if (detail.run.status !== "succeeded") {
        core.reportError(detail.run.error || "Не удалось составить сообщение коммита.");
        return null;
      }
      const cleaned = extractRunReplyText(detail)
        .replace(/^```[^\n]*\n?/, "")
        .replace(/\n?```$/, "")
        .trim();
      return cleaned || null;
    } catch (reason) {
      core.reportError(errorMessage(reason));
      return null;
    }
  }

  function executeSlashCommand(input: string, paneId?: string): boolean {
    const parsed = parseSlashInvocation(input);
    if (!parsed) return false;
    const { command, arg } = parsed;
    const state = store.getState();
    const target = (paneId ? state.dock.chatPanes.find((pane) => pane.id === paneId) : undefined)
      ?? getActiveChatPane();

    core.reportError("");
    const isAgent = state.uiMode === "agent";
    const lead = resolveLeadProvider(state.providers, state.leadProviderId);
    if (command.agentLayout && !isAgent) return false;

    switch (command.name) {
      case "mode":
      case "permissions": {
        if (!isAgent && !target) return true;
        const id = isAgent ? undefined : target?.id;
        const value = arg.toLowerCase();
        if (!value) {
          const selector = id ? `[data-mode-trigger="${CSS.escape(id)}"]` : "[data-agent-perm-trigger]";
          document.querySelector<HTMLButtonElement>(selector)?.click();
        } else if (command.name === "permissions" && value === "ask") {
          // The legacy revoke command must never give a read-only chat write access.
          setApprovalPolicy("ask", id);
        } else {
          const mode = parseAccessModeArg(value);
          if (mode) setChatMode(mode, id);
          else core.reportError("Выберите isolated, plan, read-only, agent, edits, auto, all или default.");
        }
        return true;
      }
      case "plan": {
        if (!isAgent && !target) return true;
        const id = isAgent ? undefined : target?.id;
        if (!arg || ["on", "off"].includes(arg.toLowerCase())) {
          setPlanMode(arg ? arg.toLowerCase() === "on" : !isPlanning(state, id), id);
        } else {
          setPlanMode(true, id);
          // Keep the task editable before sending a plan request.
          queueMicrotask(() => {
            const current = store.getState();
            if (!isPlanning(current, id) || chatScope(current, id) !== chatScope(state, id)) return;
            if (id) setPaneDraft(id, [current.paneDrafts[id], arg].filter(Boolean).join("\n\n"));
            else insertInComposer(arg);
          });
        }
        return true;
      }
      case "cli":
        if (arg === "resume" || arg === "new") openNativeCli(undefined, arg);
        else openNativeCli(arg || undefined);
        return true;
      case "agent":
        if (!arg) store.setState({ agentPanel: "agents" });
        else if (arg === "default") setCliAgent();
        else if (lead && ["antigravity", "claude"].includes(lead.id) && state.workMode !== "race") setCliAgent(arg);
        else core.reportError("В чате можно выбрать агента Claude Code или Antigravity. Для других CLI используйте /cli.");
        return true;
      case "commands":
      case "skills":
      case "context":
      case "compact":
      case "resume":
        store.setState({ agentPanel: command.name === "resume" ? "sessions" : command.name });
        return true;
      case "fork":
        void forkAgentThread();
        return true;
      case "task":
      case "activity":
      case "memory":
        if (!state.workspace) core.reportError("Сначала откройте папку проекта.");
        else if (command.name === "task" && arg) createTaskFromText(arg);
        else store.setState({ studioPage: command.name === "task" ? "tasks" : command.name });
        return true;
      case "new":
        if (isAgent) {
          if (state.composer.trim() === input.trim()) store.setState({ composer: "" });
          startNewThread();
        } else if (target) startNewConversation(target.id);
        return true;
      case "attach":
        void attachNativeFiles();
        return true;
      case "team":
        if (arg.toLowerCase() === "config" || arg.toLowerCase() === "settings") {
          teamDialog.current?.("team");
        } else {
          setWorkMode("team");
        }
        return true;
      case "single":
        setWorkMode("single");
        return true;
      case "model": {
        if (isAgent) {
          if (!arg) {
            const trigger = document.querySelector<HTMLButtonElement>("[data-agent-model-trigger]");
            if (trigger) trigger.click();
            else if (!lead) settings.current?.showProviders();
            return true;
          }
          if (!lead) {
            core.reportError(unavailableProviderMessage(state.providers, state.leadProviderId));
            return true;
          }
          if (arg.toLowerCase() === "default" || arg.toLowerCase() === "auto") {
            if (lead.kind === "cli") setLeadProvider(lead.id, undefined, state.leadEffort);
            return true;
          }
          if (lead.kind === "runtime" && lead.models?.length && !lead.models.includes(arg)) {
            const matched = lead.models.find((item) => item.toLowerCase().includes(arg.toLowerCase()));
            if (!matched) {
              core.reportError(`Локальная модель «${arg}» не найдена в ${lead.name}.`);
              return true;
            }
            setLeadProvider(lead.id, matched, state.leadEffort);
            return true;
          }
          const matched = lead.models?.find((item) => item.toLowerCase() === arg.toLowerCase()) ?? arg;
          setLeadProvider(lead.id, matched, state.leadEffort);
          return true;
        }
        if (!target) return true;
        const index = state.dock.chatPanes.findIndex((pane) => pane.id === target.id);
        const provider = providerForPane(state.providers, target.config, index);
        if (!arg) {
          const trigger = document.querySelector<HTMLButtonElement>(`[data-model-trigger="${CSS.escape(target.id)}"]`);
          trigger?.click();
          return true;
        }
        if (arg.toLowerCase() === "default" || arg.toLowerCase() === "auto") {
          if (provider?.kind === "cli") dock.configure(target.id, { model: undefined });
          return true;
        }
        if (provider?.kind === "runtime" && provider.models?.length && !provider.models.includes(arg)) {
          const matched = provider.models.find((item) => item.toLowerCase().includes(arg.toLowerCase()));
          if (!matched) {
            core.reportError(`Local model "${arg}" not found in ${provider.name}.`);
            return true;
          }
          dock.configure(target.id, { model: matched });
          return true;
        }
        const matched = provider?.models?.find((item) => item.toLowerCase() === arg.toLowerCase()) ?? arg;
        dock.configure(target.id, { model: matched });
        return true;
      }
      case "effort": {
        if (isAgent) {
          if (!arg) {
            const trigger = document.querySelector<HTMLInputElement>("[data-agent-effort-trigger]");
            if (trigger) {
              trigger.focus();
              trigger.click();
            } else if (!lead) {
              settings.current?.showProviders();
            }
            return true;
          }
          if (!lead) {
            core.reportError(unavailableProviderMessage(state.providers, state.leadProviderId));
            return true;
          }
          const activeModel = resolveModel(lead, lead.id === state.leadProviderId ? state.leadModel : undefined);
          const supported = resolveSupportedEfforts(lead, activeModel ?? lead.defaultModel ?? lead.models?.[0]);
          const parsedEffort = parseEffortArg(arg);
          if (!parsedEffort) {
            core.reportError(`Неизвестный уровень «${arg}». Используйте auto, minimal, low, medium, high, xhigh или max.`);
            return true;
          }
          if (parsedEffort === "auto") {
            setLeadProvider(lead.id, lead.id === state.leadProviderId ? state.leadModel : undefined, undefined);
            return true;
          }
          if (!supported.length) {
            core.reportError(`${lead.name} не поддерживает настройку глубины рассуждений.`);
            return true;
          }
          if (!supported.includes(parsedEffort)) {
            core.reportError(`${lead.name} поддерживает уровни: ${supported.join(", ")}.`);
            return true;
          }
          setLeadProvider(lead.id, lead.id === state.leadProviderId ? state.leadModel : undefined, parsedEffort);
          return true;
        }
        if (!target) return true;
        const index = state.dock.chatPanes.findIndex((pane) => pane.id === target.id);
        const provider = providerForPane(state.providers, target.config, index);
        const model = resolveModel(provider, target.config.model);
        const supported = resolveSupportedEfforts(provider, model);
        if (!arg) {
          const trigger = document.querySelector<HTMLButtonElement>(`[data-effort-trigger="${CSS.escape(target.id)}"]`);
          trigger?.click();
          return true;
        }
        const parsedEffort = parseEffortArg(arg);
        if (!parsedEffort) {
          core.reportError(`Unknown effort level "${arg}". Use auto, minimal, low, medium, high, xhigh, or max.`);
          return true;
        }
        if (parsedEffort === "auto") {
          dock.configure(target.id, { effort: undefined });
          return true;
        }
        if (!supported.length) {
          core.reportError(`${provider?.name ?? "This provider"} does not support reasoning effort.`);
          return true;
        }
        if (!supported.includes(parsedEffort)) {
          core.reportError(`${provider?.name ?? "This provider"} supports: ${supported.join(", ")}.`);
          return true;
        }
        dock.configure(target.id, { effort: parsedEffort });
        return true;
      }
      case "provider": {
        if (!arg) {
          settings.current?.showProviders();
          return true;
        }
        const query = arg.toLowerCase();
        const found = state.providers.find((provider) =>
          provider.available && (provider.id.toLowerCase() === query || provider.name.toLowerCase().includes(query)));
        if (!found) {
          core.reportError(`Не найден доступный провайдер «${arg}».`);
          return true;
        }
        if (isAgent) {
          if (!found.structured) {
            core.reportError(`${found.name} доступен только в интерактивном терминале.`);
            return true;
          }
          setLeadProvider(found.id, undefined, undefined);
          return true;
        }
        if (!target) return true;
        dock.configure(target.id, { providerId: found.id, model: undefined, effort: undefined, mode: found.structured ? "structured" : "terminal" });
        return true;
      }
      case "arena": {
        const lower = arg.trim().toLowerCase();
        if (lower === "discard") {
          if (state.activeArena) confirmDiscardArena(state.activeArena.id);
          else core.reportError("Нет активной арены для сброса.");
          return true;
        }
        if (isAgent) {
          const nextMode: WorkMode = lower === "off" ? "team" : lower === "on" ? "race" : (state.workMode === "race" ? "team" : "race");
          setWorkMode(nextMode);
          return true;
        }
        if (!state.workspace || !state.gitBranch) {
          core.reportError("Для сравнения в отдельных рабочих деревьях откройте репозиторий Git.");
          return true;
        }
        const nextEnabled = lower === "on" ? true : lower === "off" ? false : !state.arenaEnabled;
        store.setState({ arenaEnabled: nextEnabled, ...(nextEnabled ? { broadcast: true, broadcastCollapsed: false } : {}) });
        return true;
      }
      case "search":
        openSearch(arg);
        return true;
      case "verify": {
        const cmd = arg.trim() || state.verifyPresets[0]?.command;
        if (!cmd) {
          core.reportError("Команды проверки не обнаружены. Введите /verify <команда>.");
          return true;
        }
        void core.startVerify(cmd);
        return true;
      }
      case "undo": {
        const candidate = state.checkpoints.find((cp) => !cp.restoredAt) ?? state.checkpoints[0];
        if (!candidate) {
          core.reportError("Нет сохранённых чекпоинтов для отката.");
          return true;
        }
        void core.restoreCheckpoint(candidate.id);
        return true;
      }
      case "terminal":
        toggleTerminalDrawer();
        return true;
      case "split":
        if (isAgent) {
          toggleRightPanel();
        } else {
          dock.newSplit();
        }
        return true;
      case "broadcast":
        if (isAgent) {
          setWorkMode(state.workMode === "race" ? "team" : "race");
        } else {
          store.setState((current) => ({ broadcast: !current.broadcast, broadcastCollapsed: false }));
        }
        return true;
      case "judge":
        judgeDialog.current?.();
        return true;
      case "synapse":
      case "matrix":
        synapseDialog.current?.("matrix");
        return true;
      case "capabilities":
        synapseDialog.current?.("capabilities");
        return true;
      case "mission":
        synapseDialog.current?.("missions");
        return true;
      case "git":
        if (state.uiMode === "agent") {
          store.setState((current) => ({
            terminalOpen: false,
            rightPanelOpen: current.terminalOpen || !current.rightPanelOpen || current.rightPanelView !== "git",
            rightPanelView: "git" as RightPanelView,
          }));
        } else {
          store.setState((current) => ({ sidebar: current.sidebar === "git" ? null : "git" }));
        }
        return true;
      case "prompts":
        openPromptLibrary();
        return true;
      case "providers":
        settings.current?.showProviders();
        return true;
      case "rules":
        settings.current?.showRules();
        return true;
      case "shortcuts":
        settings.current?.showShortcuts();
        return true;
      default:
        return false;
    }
  }

  async function openFolderPath(path: string, isRecent: boolean) {
    const state = store.getState();
    const bridge = state.bridge;
    if (!bridge) return;
    const preparedPath = isRecent ? await bridge.prepareRecentFolder(path) : path;
    const project = await bridge.rpc("workspace.open", { path: preparedPath });
    try {
      await bridge.activateFolder(preparedPath);
    } catch (reason) {
      try {
        if (state.workspace) await bridge.rpc("workspace.open", { path: state.workspace.path });
        else await bridge.rpc("workspace.close", { path: project.path });
      } catch {
        throw new Error("Не удалось восстановить предыдущий проект. Откройте папку заново.");
      }
      throw reason;
    }
    const changed = project.path !== state.workspace?.path;
    if (changed) dock.closeEditors();
    const recentWorkspaces = await bridge.listRecentFolders().catch(() => state.recentWorkspaces);
    store.setState((current) => ({
      workspace: project,
      ...workspacePermission(current.accessPreferences, project.path),
      recentWorkspaces,
      sidebar: "explorer",
      refreshKey: current.refreshKey + 1,
      ...(changed
        ? {
            ...switchAgentDraft(current, project.path, newConversationId()),
            taskSeed: null,
            gitBranch: null,
            gitChangeCount: 0,
            gitChanges: [],
            projectRules: [],
            verifyPresets: [],
            checkpoints: [],
            terminalOpen: false,
            activeTerminalSessionId: null,
            pendingTerminalCommand: null,
            selection: null,
            template: null,
            contextPaths: [],
            contextSizes: {},
            attachments: [],
            mediaAttachments: [],
            fileAttachments: [],
            editorDrafts: new Map(),
            activeVerify: null,
            activeArena: null,
            arenaEnabled: false,
            raceRunIds: [],
            raceReviewId: null,
            lastBroadcastGroupId: null,
            lastBroadcastRunIds: [],
            searchQuerySeed: null,
            rightPanelView: "overview" as RightPanelView,
            openSubagentTabs: [],
            activeSubagentTabId: null,
            inspectorFilePath: null,
            editorTabs: [],
            inspectorDiffTarget: null,
          }
        : {}),
    }));
    void core.refreshWorkspaceMetadata(project.path);
  }

  async function pickProject(discardConfirmed = false, recentPath?: string, afterSwitch?: () => void) {
    const state = store.getState();
    const bridge = state.bridge;
    if (!bridge || state.choosingProject || state.submitting || state.submittingPanes.length > 0) return;
    if (hasPendingEditorSaves(state.editorDrafts)) {
      core.reportError("Дождитесь завершения сохранения перед сменой проекта.");
      return;
    }
    if (!discardConfirmed && hasUnsavedEditorDrafts(state.editorDrafts)) {
      projectConfirm.current?.({
        title: "Открыть другой проект?",
        description: "В текущем проекте есть несохранённые правки в редакторе. При переключении они будут потеряны.",
        confirmLabel: recentPath ? "Открыть проект" : "Выбрать папку",
        onConfirm: () => { void pickProject(true, recentPath, afterSwitch); },
      });
      return;
    }
    store.setState({ choosingProject: true, error: "" });
    try {
      if (recentPath) {
        await openFolderPath(recentPath, true);
        afterSwitch?.();
      } else {
        const path = await bridge.chooseFolder();
        if (!path) return;
        await openFolderPath(path, false);
        afterSwitch?.();
      }
    } catch (reason) {
      core.reportError(errorMessage(reason));
    } finally {
      store.setState({ choosingProject: false });
    }
  }

  async function closeProject(discardConfirmed = false, afterClose?: () => void) {
    const state = store.getState();
    const bridge = state.bridge;
    if (!bridge || state.choosingProject || state.submitting || state.submittingPanes.length > 0) return;
    if (hasPendingEditorSaves(state.editorDrafts)) {
      core.reportError("Дождитесь завершения сохранения перед закрытием проекта.");
      return;
    }
    if (!state.workspace) {
      if (afterClose) afterClose();
      else startNewThread();
      return;
    }
    if (!discardConfirmed && hasUnsavedEditorDrafts(state.editorDrafts)) {
      projectConfirm.current?.({
        title: "Перейти в режим «Без проекта»?",
        description: "В текущем проекте есть несохранённые правки в редакторе. При закрытии папки они будут потеряны.",
        confirmLabel: "Закрыть проект",
        onConfirm: () => { void closeProject(true, afterClose); },
      });
      return;
    }
    store.setState({ choosingProject: true, error: "" });
    try {
      const path = state.workspace.path;
      await bridge.deactivateFolder(path);
      if (state.activeConversationId) {
        await core.closeConversationSession(state.activeConversationId);
      }
      const closeCoreWorkspace = () => bridge.rpc("workspace.close", { path });
      try {
        await closeCoreWorkspace();
      } catch {
        // The close may have succeeded before its response was lost.
        await closeCoreWorkspace().catch((reason) => {
          throw new Error(`${errorMessage(reason)} Повторите закрытие или откройте папку заново.`);
        });
      }
      dock.closeEditors();
      store.setState((current) => ({
        workspace: null,
        ...workspacePermission(current.accessPreferences, null),
        terminalOpen: false,
        activeTerminalSessionId: null,
        pendingTerminalCommand: null,
        refreshKey: current.refreshKey + 1,
        selection: null,
        contextPaths: [],
        contextSizes: {},
        attachments: [],
        mediaAttachments: [],
        fileAttachments: [],
        editorDrafts: new Map(),
        activeVerify: null,
        activeArena: null,
        arenaEnabled: false,
        raceRunIds: [],
        raceReviewId: null,
        lastBroadcastGroupId: null,
        lastBroadcastRunIds: [],
        searchQuerySeed: null,
        ...switchAgentDraft(current, null, newConversationId()),
        template: null,
        taskSeed: null,
        rightPanelView: "overview" as RightPanelView,
        openSubagentTabs: [],
        activeSubagentTabId: null,
        inspectorFilePath: null,
        editorTabs: [],
        inspectorDiffTarget: null,
        highlightedCallId: null,
        ...(current.workMode === "race" ? { workMode: "team" as WorkMode } : {}),
      }));
      void core.refreshWorkspaceMetadata(null);
      afterClose?.();
      requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
    } catch (reason) {
      core.reportError(errorMessage(reason));
    } finally {
      store.setState({ choosingProject: false });
    }
  }

  async function openHistory(id: string) {
    if (!store.getState().bridge) return;
    core.reportError("");
    try {
      await core.readRun(id);
      dock.openTool("history", "Run history", id);
    } catch (reason) {
      core.reportError(errorMessage(reason));
    }
  }

  async function resumeConversation(summary: ConversationSummary) {
    const state = store.getState();
    if (!state.bridge) return;
    const activeRoot = state.workspace?.path ?? null;
    if ((summary.workspacePath ?? null) !== activeRoot) {
      core.reportError(summary.workspacePath
        ? "Для продолжения чата откройте его проект."
        : "Чтобы продолжить этот чат без проекта, закройте текущую папку.");
      return;
    }
    dock.openConversationSplit(summary.id, {
      providerId: summary.providerId,
      model: summary.model,
      effort: summary.effort,
      mode: "structured",
    });
  }

  async function forkConversationToSplit(
    conversationId: string,
    workspacePath: string | null,
    options?: { upToRunId?: string; providerId?: string; model?: string; effort?: EffortLevel },
  ) {
    const { bridge, workspace } = store.getState();
    if (!bridge) return;
    const activeRoot = workspace?.path ?? null;
    if ((workspacePath ?? null) !== activeRoot) {
      core.reportError(workspacePath
        ? "Чтобы создать ветку чата, откройте его проект."
        : "Чтобы создать ветку чата без проекта, закройте текущую папку.");
      return;
    }
    core.reportError("");
    try {
      const forked = await bridge.rpc("runs.fork", {
        conversationId,
        upToRunId: options?.upToRunId,
        workspacePath: activeRoot,
      });
      for (const detail of forked.runs) {
        core.recordDetail(detail);
      }
      const key = conversationKey(activeRoot, forked.conversationId);
      store.setState((state) => ({
        paneRuns: { ...state.paneRuns, [key]: forked.runs.map(({ run }) => run.id) },
      }));
      dock.openConversationSplit(forked.conversationId, {
        providerId: options?.providerId ?? forked.runs.at(-1)?.run.providerId,
        model: options?.model ?? forked.runs.at(-1)?.run.model,
        effort: options?.effort ?? forked.runs.at(-1)?.run.effort,
        mode: "structured",
      });
      void core.refreshHistory();
    } catch (reason) {
      core.reportError(errorMessage(reason));
    }
  }

  function applyPrompt(prompt: RenderedPrompt) {
    const state = store.getState();
    if (state.uiMode === "agent") {
      insertInComposer(prompt.text, prompt);
      return;
    }
    const target = getActiveChatPane();
    if (target && (prompt.providerId || prompt.effort)) {
      dock.configure(target.id, {
        ...(prompt.providerId ? { providerId: prompt.providerId, model: undefined, mode: "structured" } : {}),
        ...(prompt.effort ? { effort: prompt.effort } : {}),
      });
      dock.activate(target.id);
      if (prompt.providerId && !state.providers.some((provider) => provider.id === prompt.providerId && provider.available && provider.structured)) {
        core.reportError("The template’s provider is unavailable. Choose a provider before sending.");
      }
    }
    if (prompt.mode && prompt.mode !== "manual") {
      store.setState({
        composer: prompt.text,
        template: prompt,
        routing: prompt.mode,
        broadcast: false,
        broadcastCollapsed: false,
      });
      document.getElementById("prompt-input")?.focus();
      return;
    }
    if (target) {
      store.setState((current) => ({
        template: prompt,
        paneDrafts: { ...current.paneDrafts, [target.id]: prompt.text },
      }));
      dock.activate(target.id);
      requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>(`textarea[data-pane-input="${CSS.escape(target.id)}"]`)?.focus();
      });
    } else {
      store.setState({ composer: prompt.text, template: prompt, broadcastCollapsed: false });
      document.getElementById("prompt-input")?.focus();
    }
  }

  async function sendToPane(paneId: string, promptOverride?: string, originActor?: OriginActor) {
    const state = store.getState();
    const {
      bridge, choosingProject, contextPaths, attachments, mediaAttachments, fileAttachments, selection, template,
      includeProjectRules, projectRules, synapseEnabled,
    } = state;
    const rawDraft = promptOverride ?? state.paneDrafts[paneId] ?? "";
    const prompt = rawDraft.trim();
    const hasAttached = promptOverride === undefined && (
      contextPaths.length > 0
      || attachments.length > 0
      || mediaAttachments.length > 0
      || fileAttachments.length > 0
      || Boolean(selection)
    );
    if (!prompt && !hasAttached) return;

    if (prompt && executeSlashCommand(prompt, paneId)) {
      if (promptOverride === undefined) setPaneDraft(paneId, "");
      return;
    }

    const index = state.dock.chatPanes.findIndex((entry) => entry.id === paneId);
    const pane = state.dock.chatPanes[index];
    const provider = pane ? providerForPane(state.providers, pane.config, index) : undefined;
    if (!bridge || choosingProject || !pane || !provider?.structured || pane.config.mode === "terminal" || isPaneBusy(state, pane)) {
      return;
    }

    const mediaToSend = promptOverride === undefined ? mediaAttachments : [];
    const mediaError = validateProviderMedia(provider, mediaToSend);
    if (mediaError) {
      core.reportError(mediaError);
      return;
    }

    const sentSnapshot = {
      contextPaths: promptOverride === undefined ? [...contextPaths] : [],
      attachments: promptOverride === undefined ? [...attachments] : [],
      mediaAttachments: [...mediaToSend],
      fileAttachments: promptOverride === undefined ? [...fileAttachments] : [],
      selection: promptOverride === undefined ? selection : null,
    };

    store.setState((current) => ({
      error: "",
      submittingPanes: current.submittingPanes.includes(paneId)
        ? current.submittingPanes
        : [...current.submittingPanes, paneId],
    }));
    const root = state.workspace?.path ?? null;
    try {
      const model = resolveModel(provider, pane.config.model);
      const supported = resolveSupportedEfforts(provider, model);
      const effort = pane.config.effort && supported.includes(pane.config.effort) ? pane.config.effort : undefined;
      const planMode = isPlanning(state, pane.id);
      const requested = originActor && !planMode ? pane.config.accessMode : chatAccess(state, pane.id);
      const accessMode = resolveAccessMode(provider, requested, Boolean(root));
      const request: RunInput = {
        conversationId: pane.config.conversationId,
        workspacePath: root,
        providerId: provider.id,
        model,
        effort,
        accessMode,
        ...(planMode && { planMode }),
        ...(!originActor && runPolicy(state, accessMode, pane.id)),
        synapseEnabled,
        ...(synapseEnabled && !originActor && { orchestratorMode: "team" as const }),
        workbenchSnapshot: buildWorkbenchSnapshot(state),
        ...(originActor ? { originActor } : {}),
        includeWorkspaceMap: root && state.includeWorkspaceMap ? true : undefined,
        activeFilePath: root ? state.dock.filePath : undefined,
        createCheckpoint: root && accessMode === "agent" ? true : undefined,
        includeProjectRules: projectRules.length > 0 ? includeProjectRules : undefined,
        prompt,
        contextPaths: sentSnapshot.contextPaths,
        attachments: sentSnapshot.attachments.length ? sentSnapshot.attachments : undefined,
        mediaAttachments: toProtocolMedia(sentSnapshot.mediaAttachments),
        fileAttachments: toProtocolFiles(sentSnapshot.fileAttachments),
        selection: sentSnapshot.selection ?? undefined,
        mode: "manual",
        promptVersion: template?.text.trim() === prompt ? template.revision : undefined,
      };
      const run = await bridge.rpc("runs.start", request);
      recordRunMediaPreviews(run.id, sentSnapshot.mediaAttachments);
      core.addRun(bridge, root, pane.config.conversationId, run);
      if (prompt) pushPromptHistory(paneId, prompt);
      if (promptOverride === undefined) {
        consumeSentAttachments(sentSnapshot);
        store.setState((current) => ({
          paneDrafts: (current.paneDrafts[paneId] ?? "").trim() === prompt
            ? { ...current.paneDrafts, [paneId]: "" }
            : current.paneDrafts,
          template: current.template === template ? null : current.template,
        }));
      }
    } catch (reason) {
      core.reportError(`${provider.name}: ${errorMessage(reason)}`);
    } finally {
      store.setState((current) => ({
        submittingPanes: current.submittingPanes.filter((id) => id !== paneId),
      }));
    }
  }

  async function sendPrompt() {
    const state = store.getState();
    const {
      bridge, choosingProject, submitting, composer, contextPaths, attachments, mediaAttachments,
      fileAttachments, selection, tags, fallbackIds, template, routing, broadcast, broadcastTargets,
      includeProjectRules, projectRules, includeWorkspaceMap, arenaEnabled, gitBranch,
    } = state;
    const prompt = composer.trim();
    const hasAttached = contextPaths.length > 0
      || attachments.length > 0
      || mediaAttachments.length > 0
      || fileAttachments.length > 0
      || Boolean(selection);
    if (!prompt && !hasAttached) return;

    if (prompt && executeSlashCommand(prompt)) {
      store.setState({ composer: "" });
      return;
    }

    const { useBroadcast, destinations } = routingTargets(state.providers, state.dock, broadcast, broadcastTargets);
    if (!bridge || choosingProject || submitting || !destinations.length || hasBusyDestination(state, destinations)) return;

    if (mediaAttachments.length) {
      const incompat = destinations
        .map(({ provider }) => validateProviderMedia(provider, mediaAttachments))
        .filter((msg): msg is string => Boolean(msg));
      if (incompat.length === destinations.length) {
        core.reportError(incompat[0]);
        return;
      }
    }

    const sentSnapshot = {
      contextPaths: [...contextPaths],
      attachments: [...attachments],
      mediaAttachments: [...mediaAttachments],
      fileAttachments: [...fileAttachments],
      selection,
    };
    const destIds = destinations.map((pane) => pane.id);
    const broadcastGroupId = useBroadcast && destinations.length > 1 ? crypto.randomUUID() : undefined;
    const root = state.workspace?.path ?? null;
    const useArena = Boolean(useBroadcast && arenaEnabled && root && gitBranch && destinations.length >= 2);
    store.setState((current) => ({
      submitting: true,
      error: "",
      submittingPanes: [...new Set([...current.submittingPanes, ...destIds])],
    }));
    if (!useBroadcast) dock.activate(destinations[0].id);
    const startedRunIds: string[] = [];
    try {
      let activeArenaId: string | undefined;
      let slotByPane = new Map<string, string>();
      if (useArena && root) {
        try {
          const arena = await bridge.rpc("arena.create", {
            workspacePath: root,
            prompt: prompt || "Analyze attached files",
            includeDirty: true,
            slots: destinations.map(({ id, config, provider }) => {
              const model = resolveModel(provider, config.model);
              const supported = resolveSupportedEfforts(provider, model);
              const effort = config.effort && supported.includes(config.effort) ? config.effort : undefined;
              return { paneId: id, providerId: provider.id, providerName: provider.name, model, effort };
            }),
          });
          activeArenaId = arena.id;
          slotByPane = new Map(arena.slots.map((slot) => [slot.paneId, slot.id]));
          store.setState({ activeArena: arena, raceReviewId: null, raceRunIds: [], lastBroadcastRunIds: [], lastBroadcastGroupId: null });
        } catch (reason) {
          core.reportError(`Worktree Arena: ${errorMessage(reason)}`);
          return;
        }
      }

      const outcomes = await Promise.allSettled(destinations.map(async ({ id, config, provider }) => {
        const mediaError = validateProviderMedia(provider, sentSnapshot.mediaAttachments);
        if (mediaError) throw new Error(mediaError);
        const model = resolveModel(provider, config.model);
        const supported = resolveSupportedEfforts(provider, model);
        const effort = config.effort && supported.includes(config.effort) ? config.effort : undefined;
        const arenaSlotId = slotByPane.get(id);
        const accessMode = resolveAccessMode(provider, chatAccess(state, id), Boolean(root));
        const request: RunInput = {
          conversationId: config.conversationId,
          workspacePath: root,
          providerId: provider.id,
          model,
          effort,
          accessMode,
          ...(isPlanning(state, id) && { planMode: true }),
          ...runPolicy(state, accessMode, id),
          synapseEnabled: state.synapseEnabled,
          ...(state.synapseEnabled && { orchestratorMode: "team" as const }),
          workbenchSnapshot: buildWorkbenchSnapshot(state),
          includeWorkspaceMap: root && includeWorkspaceMap ? true : undefined,
          activeFilePath: root ? state.dock.filePath : undefined,
          createCheckpoint: !activeArenaId && root && accessMode === "agent" ? true : undefined,
          arenaId: activeArenaId,
          arenaSlotId,
          broadcastGroupId,
          includeProjectRules: projectRules.length > 0 ? includeProjectRules : undefined,
          prompt,
          contextPaths: sentSnapshot.contextPaths,
          attachments: sentSnapshot.attachments.length ? sentSnapshot.attachments : undefined,
          mediaAttachments: toProtocolMedia(sentSnapshot.mediaAttachments),
          fileAttachments: toProtocolFiles(sentSnapshot.fileAttachments),
          selection: sentSnapshot.selection ?? undefined,
          mode: useBroadcast ? "manual" : routing,
          tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
          fallbackIds: fallbackIds.filter((entry) => entry !== provider.id),
          promptVersion: template?.text.trim() === prompt ? template.revision : undefined,
        };
        const run = await bridge.rpc("runs.start", request);
        recordRunMediaPreviews(run.id, sentSnapshot.mediaAttachments);
        startedRunIds.push(run.id);
        core.addRun(bridge, root, config.conversationId, run);
        if (prompt) pushPromptHistory(id, prompt);
      }));
      const failures = outcomes.flatMap((result, index) => result.status === "rejected"
        ? [`${destinations[index].provider.name}: ${errorMessage(result.reason)}`] : []);
      if (failures.length < outcomes.length) {
        consumeSentAttachments(sentSnapshot);
        store.setState((current) => ({
          composer: current.composer.trim() === prompt ? "" : current.composer,
          template: current.template === template ? null : current.template,
          ...(broadcastGroupId && startedRunIds.length >= 2
            ? { lastBroadcastGroupId: broadcastGroupId, lastBroadcastRunIds: startedRunIds }
            : {}),
        }));
      }
      if (activeArenaId) void core.refreshActiveArena(activeArenaId);
      if (failures.length) core.reportError(failures.join(" · "));
    } finally {
      store.setState((current) => ({
        submitting: false,
        submittingPanes: current.submittingPanes.filter((id) => !destIds.includes(id)),
      }));
    }
  }

  async function runJudge(options: {
    providerId: string;
    model?: string;
    effort?: EffortLevel;
    preset: JudgePreset;
    useArenaPatches?: boolean;
  }) {
    const state = store.getState();
    const { bridge } = state;
    if (!bridge || state.submitting || state.choosingProject) return;
    const comparing = state.uiMode === "agent" && state.workMode === "race";
    if (comparing && state.raceReviewId && state.details[state.raceReviewId]?.run.status === "running") return;
    let judgePrompt = "";
    if (options.useArenaPatches && state.activeArena) {
      const arena = state.activeArena;
      const changedSlots = arena.slots.filter((slot) => slot.filesChanged > 0);
      if (changedSlots.length < 2) {
        core.reportError("Для оценки нужны изменения хотя бы в двух вариантах.");
        return;
      }
      const entries = await Promise.all(changedSlots.map(async (slot) => {
        let diff = "";
        try {
          const res = await bridge.rpc("arena.slotDiff", { arenaId: arena.id, slotId: slot.id });
          diff = res.diff;
        } catch {
          diff = "";
        }
        const detail = slot.runId ? state.details[slot.runId] : undefined;
        const verifySummary = slot.verify && slot.verify.status !== "idle"
          ? `\`${slot.verify.command}\` → ${slot.verify.status}${slot.verify.exitCode !== undefined && slot.verify.exitCode !== null ? ` (exit ${slot.verify.exitCode})` : ""}`
          : undefined;
        return {
          label: `${slot.providerName}${slot.model ? ` (${slot.model})` : ""} · ${slot.filesChanged} files (+${slot.additions}/-${slot.deletions})`,
          text: detail ? extractRunReplyText(detail) : "",
          diff,
          verifySummary,
        };
      }));
      if (entries.some((entry) => !entry.diff.trim())) {
        core.reportError("Не удалось прочитать все изменения. Проверьте ветки и повторите оценку.");
        return;
      }
      judgePrompt = buildJudgePrompt(options.preset, arena.prompt, entries);
    } else {
      const candidates = state.lastBroadcastRunIds
        .map((id) => state.details[id])
        .filter((detail): detail is NonNullable<typeof detail> => Boolean(detail && detail.run.status === "succeeded"));
      if (candidates.length < 2) {
        core.reportError("Для оценки нужны как минимум два готовых ответа.");
        return;
      }
      judgePrompt = buildJudgePrompt(
        options.preset,
        candidates[0].run.prompt,
        candidates.map((detail) => ({
          label: `${detail.run.providerName ?? detail.run.providerId}${detail.run.model ? ` (${detail.run.model})` : ""}`,
          text: extractRunReplyText(detail),
        })),
      );
    }

    const current = store.getState();
    if (current.bridge !== bridge || current.workspace !== state.workspace || current.submitting ||
        current.choosingProject || current.activeArena?.id !== state.activeArena?.id ||
        current.lastBroadcastGroupId !== state.lastBroadcastGroupId || current.workMode !== state.workMode ||
        current.activeConversationId !== state.activeConversationId || current.uiMode !== state.uiMode) return;
    const { providers } = current;
    const judgeProvider = resolveLeadProvider(providers, options.providerId);
    if (!judgeProvider) {
      core.reportError(unavailableProviderMessage(providers, options.providerId));
      return;
    }
    const preferredMode = resolveAccessMode(judgeProvider, "read-only", Boolean(state.workspace));
    if (comparing) {
      if (!raceModelAvailable(judgeProvider, options.model)) {
        core.reportError("Выбранная модель для оценки недоступна. Укажите другую модель.");
        return;
      }
      // Review has its own conversation. Never send an unrelated chat,
      // its draft or its attached files to the reviewer.
      const workspacePath = state.workspace?.path ?? null;
      const conversationId = newConversationId();
      store.setState({ submitting: true, error: "" });
      try {
        const run = await bridge.rpc("runs.start", {
          prompt: judgePrompt, conversationId, workspacePath, providerId: judgeProvider.id,
          model: resolveModel(judgeProvider, options.model), effort: options.effort,
          accessMode: preferredMode, orchestratorMode: "direct", mode: "manual",
          synapseEnabled: false, includeWorkspaceMap: false, includeProjectRules: false,
        });
        core.addRun(bridge, workspacePath, conversationId, run);
        const latest = store.getState();
        if (latest.bridge === bridge && latest.workspace === state.workspace &&
            latest.lastBroadcastGroupId === state.lastBroadcastGroupId && latest.activeArena?.id === state.activeArena?.id) {
          store.setState({ raceReviewId: run.id });
        }
      } catch (reason) {
        core.reportError(errorMessage(reason));
      } finally {
        store.setState({ submitting: false });
      }
      return;
    }
    if (state.uiMode === "agent") {
      await sendAgentMessage(judgePrompt, {
        forceMode: "single",
        providerIdOverride: options.providerId,
        modelOverride: options.model,
        effortOverride: options.effort,
        accessModeOverride: preferredMode,
      });
      return;
    }
    const newPaneId = dock.newSplit({
      providerId: options.providerId,
      model: options.model,
      effort: options.effort,
      accessMode: preferredMode,
      mode: "structured",
    });
    if (!newPaneId) return;
    await sendToPane(newPaneId, judgePrompt);
  }

  function startNewThread() {
    const state = store.getState();
    if (state.submitting || state.choosingProject) return;
    if (state.activeConversationId) {
      void core.closeConversationSession(state.activeConversationId);
    }
    store.setState((current) => ({
      ...switchAgentDraft(current, current.workspace?.path ?? null, newConversationId()),
      raceRunIds: [],
      raceReviewId: null,
      contextPaths: [],
      contextSizes: {},
      attachments: [],
      mediaAttachments: [],
      fileAttachments: [],
      selection: null,
      template: null,
      error: "",
      highlightedCallId: null,
      openSubagentTabs: [],
      activeSubagentTabId: null,
      ...(current.workMode === "race" ? { workMode: "team" as WorkMode } : {}),
      ...(current.rightPanelView === "subagent" ? { rightPanelView: "subagents" as RightPanelView } : {}),
    }));
    globalThis.requestAnimationFrame?.(() => document.getElementById("prompt-input")?.focus());
  }

  async function startNewThreadInProject(workspacePath: string | null) {
    const state = store.getState();
    if (workspacePath === null) {
      await closeProject(false, () => startNewThread());
      return;
    }
    if (state.workspace?.path !== workspacePath) {
      await pickProject(false, workspacePath, () => {
        store.setState((current) => ({
          raceRunIds: [],
          raceReviewId: null,
          composer: "",
          contextPaths: [],
          contextSizes: {},
          attachments: [],
          mediaAttachments: [],
          fileAttachments: [],
          selection: null,
          template: null,
          error: "",
          highlightedCallId: null,
          openSubagentTabs: [],
          activeSubagentTabId: null,
          ...(current.workMode === "race" ? { workMode: "team" as WorkMode } : {}),
        }));
        requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
      });
      return;
    }
    startNewThread();
  }

  type ThreadTarget = Pick<ConversationSummary, "id" | "workspacePath">;
  function activateThreadSummary(summary: ThreadTarget) {
    const state = store.getState();
    if ((state.workspace?.path ?? null) !== summary.workspacePath) return;
    if (state.activeConversationId === summary.id && state.workMode !== "race") return;
    store.setState((current) => ({
      ...switchAgentDraft(current, summary.workspacePath, summary.id),
      workMode: state.workMode === "race" ? "team" : state.workMode,
      raceRunIds: [],
      raceReviewId: null,
      contextPaths: [],
      contextSizes: {},
      attachments: [],
      mediaAttachments: [],
      fileAttachments: [],
      selection: null,
      template: null,
      error: "",
      highlightedCallId: null,
      openSubagentTabs: [],
      activeSubagentTabId: null,
      ...(current.rightPanelView === "subagent" ? { rightPanelView: "subagents" as RightPanelView } : {}),
    }));
    // WorkbenchConnection hydrates this conversation once the new id is active.
    globalThis.requestAnimationFrame?.(() => document.getElementById("prompt-input")?.focus());
  }

  function continueComparison(run: RunSummary) {
    const state = store.getState();
    if (!run.conversationId || run.arenaId || (!state.raceRunIds.includes(run.id) && state.raceReviewId !== run.id) ||
        state.submitting || state.choosingProject || !state.bridge) return;
    activateThreadSummary({ id: run.conversationId, workspacePath: state.workspace?.path ?? null });
    setWorkMode("single");
    setLeadProvider(run.providerId, run.model, run.effort);
  }

  async function openThread(summary: ThreadTarget) {
    const state = store.getState();
    if (state.submitting || state.choosingProject) return;
    if (!state.bridge && !state.agentDrafts[conversationKey(summary.workspacePath, summary.id)]) return;
    const currentRoot = state.workspace?.path ?? null;
    const targetRoot = summary.workspacePath ?? null;
    if (targetRoot !== currentRoot) {
      if (targetRoot) {
        await pickProject(false, targetRoot, () => activateThreadSummary(summary));
      } else {
        await closeProject(false, () => activateThreadSummary(summary));
      }
      return;
    }
    activateThreadSummary(summary);
  }

  function discardDraft(target: ThreadTarget) {
    const key = conversationKey(target.workspacePath, target.id);
    const draft = store.getState().agentDrafts[key];
    if (!draft) return;
    projectConfirm.current?.({
      title: "Удалить черновик?",
      description: draft.text.trim().slice(0, 180),
      confirmLabel: "Удалить",
      destructive: true,
      onConfirm: () => store.setState((current) => {
        if (current.agentDrafts[key] !== draft) return current;
        const agentDrafts = { ...current.agentDrafts };
        delete agentDrafts[key];
        return { agentDrafts };
      }),
    });
  }

  function confirmDeleteConversation(summary: ConversationSummary) {
    projectConfirm.current?.({
      title: "Удалить чат?",
      description: `«${summary.title}» и все сообщения этого чата будут удалены без возможности восстановления.`,
      confirmLabel: "Удалить чат",
      destructive: true,
      onConfirm: () => { void core.deleteConversation(summary.id, summary.workspacePath); },
    });
  }

  function confirmDiscardArena(arenaId: string) {
    const { activeArena, workspace, bridge } = store.getState();
    if (!bridge || !workspace || activeArena?.id !== arenaId || activeArena.workspacePath !== workspace.path) return;
    projectConfirm.current?.({
      title: "Сбросить сравнение?",
      description: "Изолированные рабочие папки будут удалены вместе с несохранёнными изменениями.",
      confirmLabel: "Сбросить",
      destructive: true,
      onConfirm: () => {
        const current = store.getState();
        if (current.workspace === workspace && current.bridge === bridge) void core.discardArena(arenaId);
      },
    });
  }

  async function renameConversation(id: string, workspacePath: string | null, title: string): Promise<boolean> {
    const { bridge } = store.getState();
    const cleaned = title.trim().slice(0, 120);
    if (!bridge || !cleaned) return false;
    core.reportError("");
    try {
      const updated = await bridge.rpc("runs.renameConversation", { id, workspacePath, title: cleaned });
      core.invalidateHistoryRequests();
      store.setState((state) => ({
        conversations: state.conversations.map((item) => (
          item.id === id && item.workspacePath === workspacePath ? { ...item, title: updated.title } : item
        )),
        allConversations: state.allConversations.map((item) => (
          item.id === id && item.workspacePath === workspacePath ? { ...item, title: updated.title } : item
        )),
      }));
      return true;
    } catch (reason) {
      core.reportError(errorMessage(reason));
      return false;
    }
  }

  async function forkAgentThread(upToRunId?: string) {
    const state = store.getState();
    const { bridge, workspace, activeConversationId } = state;
    if (!bridge) return;
    const activeRoot = workspace?.path ?? null;
    core.reportError("");
    try {
      const forked = await bridge.rpc("runs.fork", {
        conversationId: activeConversationId,
        upToRunId,
        workspacePath: activeRoot,
      });
      const latest = store.getState();
      if (latest.bridge !== bridge || (latest.workspace?.path ?? null) !== activeRoot ||
          latest.activeConversationId !== activeConversationId) {
        void core.refreshHistory();
        return;
      }
      for (const detail of forked.runs) {
        core.recordDetail(detail);
      }
      const key = conversationKey(activeRoot, forked.conversationId);
      store.setState((current) => ({
        paneRuns: { ...current.paneRuns, [key]: forked.runs.map(({ run }) => run.id) },
        ...switchAgentDraft(current, activeRoot, forked.conversationId),
        workMode: current.workMode === "race" ? "team" : current.workMode,
        raceRunIds: [],
        raceReviewId: null,
        contextPaths: [],
        contextSizes: {},
        attachments: [],
        mediaAttachments: [],
        fileAttachments: [],
        selection: null,
        template: null,
        openSubagentTabs: [],
        activeSubagentTabId: null,
      }));
      void core.refreshHistory();
      requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
    } catch (reason) {
      core.reportError(errorMessage(reason));
    }
  }

  function prepareImplementation(run: RunSummary, text: string) {
    const state = store.getState();
    if (!run.planMode || run.status !== "succeeded" || run.conversationId !== state.activeConversationId
      || !text.trim() || state.submitting || state.choosingProject) return;
    const clipped = clipUtf8Text(text.trim(), MAX_TEXT_ATTACHMENT_BYTES);
    if (clipped.truncated) {
      core.reportError("План слишком длинный для вложения. Выделите нужную часть и добавьте её в запрос.");
      return;
    }
    const attached = state.attachments.some((entry) => entry.text === clipped.text);
    if (!attached && state.attachments.length >= MAX_TEXT_ATTACHMENTS) {
      core.reportError("Уберите одно текстовое вложение, чтобы прикрепить план.");
      return;
    }
    const path = dedupeAttachmentName("План реализации.md", new Set(state.attachments.map((item) => item.path)));
    store.setState({
      planMode: false, error: "",
      attachments: attached ? state.attachments : [...state.attachments, { path, text: clipped.text }],
    });
    insertInComposer("Реализуй приложенный план и проверь результат.");
  }

  function editPromptInComposer(promptText: string) {
    const draft = store.getState().composer;
    if (draft.trim() && draft !== promptText) {
      projectConfirm.current?.({
        title: "Заменить текст черновика?",
        description: "В поле ввода уже есть текст. При замене текущие вложения останутся на месте.",
        confirmLabel: "Заменить текст",
        onConfirm: () => { if (store.getState().composer === draft) replaceComposer(promptText); },
      });
      return;
    }
    replaceComposer(promptText);
  }

  function insertInComposer(text: string, prompt?: RenderedPrompt) {
    const { composer: draft, template } = store.getState();
    if (!text.trim()) return;
    if (draft.trim() === text.trim() || draft.trimEnd().endsWith("\n\n" + text.trimEnd())) {
      replaceComposer(draft, template);
      return;
    }
    const prefix = draft.trim() ? draft + "\n\n" : "";
    replaceComposer(prefix + text, prefix ? null : prompt ?? null);
  }

  function replaceComposer(text: string, template: RenderedPrompt | null = null) {
    store.setState({ composer: text, template, promptLibraryOpen: false });
    if (typeof requestAnimationFrame !== "function") return;
    requestAnimationFrame(() => {
      const el = document.getElementById("prompt-input") as HTMLTextAreaElement | null;
      if (!el || el.value !== text) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  function createTaskFromText(text: string) {
    const { workspace, bridge, choosingProject } = store.getState();
    if (!workspace || !bridge || choosingProject || !text.trim()) return;
    store.setState({ studioPage: "tasks", taskSeed: { workspacePath: workspace.path, text: text.trim() } });
  }

  async function retryAgentRun(run: RunSummary, replacementModel?: string) {
    const promptText = run.prompt?.trim() ?? "";
    const attachments = run.attachments ?? [];
    if (!promptText && !attachments.length) return;
    const { providers } = store.getState();
    const provider = resolveLeadProvider(providers, run.providerId);
    if (!provider) {
      core.reportError(unavailableProviderMessage(providers, run.providerId));
      return;
    }
    if (replacementModel && !provider.models?.includes(replacementModel)) {
      core.reportError("Список моделей изменился. Выберите доступную модель.");
      return;
    }
    const workspaceFiles = attachments.map(workspaceAttachmentPath)
      .filter((path): path is string => path !== undefined);
    const hasNonRestorableAttachments = workspaceFiles.length !== attachments.length;
    if (hasNonRestorableAttachments) {
      store.setState((current) => ({
        composer: promptText || current.composer,
        contextPaths: [...new Set([...current.contextPaths, ...workspaceFiles])],
      }));
      core.reportError("Чтобы повторить запрос, прикрепите заново изображения, PDF, внешние файлы и выделенный текст из исходного сообщения.");
      requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
      return;
    }
    // A retry must respect both the original request and a later switch to a more restrictive mode.
    const currentAccess = chatAccess(store.getState());
    const previousAccess = run.accessMode ?? currentAccess;
    const retryAccess = previousAccess === "isolated" || currentAccess === "isolated" ? "isolated"
      : previousAccess === "read-only" || currentAccess === "read-only" || run.planMode ? "read-only" : "agent";
    await sendAgentMessage(promptText, {
      forceMode: run.broadcastGroupId ? "single" : undefined,
      skipDraftContext: true,
      contextPathsOverride: workspaceFiles,
      providerIdOverride: run.providerId,
      modelOverride: replacementModel ?? run.model,
      effortOverride: run.effort,
      accessModeOverride: retryAccess,
      planModeOverride: run.planMode || store.getState().planMode,
    });
  }

  async function sendAgentMessage(
    promptOverride?: string,
    overrides?: {
      forceMode?: WorkMode;
      providerIdOverride?: string;
      modelOverride?: string;
      effortOverride?: EffortLevel;
      accessModeOverride?: ExecutionMode;
      planModeOverride?: boolean;
      skipDraftContext?: boolean;
      contextPathsOverride?: readonly string[];
    },
    queued?: FollowUpDraft,
  ): Promise<string | undefined> {
    const state = queued ? { ...store.getState(), ...queued } : store.getState();
    const {
      bridge, choosingProject, submitting, composer, contextPaths, attachments, mediaAttachments,
      fileAttachments, selection, template, includeProjectRules, projectRules, includeWorkspaceMap,
      gitBranch, workMode, activeConversationId, leadProviderId, leadModel, leadEffort,
      teamProviderIds, raceProviderIds, raceModels, synapseEnabled,
    } = state;
    const rawPrompt = promptOverride ?? composer;
    const prompt = rawPrompt.trim();
    const useDraftContext = !overrides?.skipDraftContext && promptOverride === undefined;
    const activeContextPaths = overrides?.contextPathsOverride
      ? [...overrides.contextPathsOverride]
      : useDraftContext ? [...contextPaths] : [];
    const activeAttachments = useDraftContext ? [...attachments] : [];
    const activeMedia = useDraftContext ? [...mediaAttachments] : [];
    const activeFiles = useDraftContext ? [...fileAttachments] : [];
    const activeSelection = useDraftContext ? selection : null;
    const hasAttached = activeContextPaths.length > 0
      || activeAttachments.length > 0
      || activeMedia.length > 0
      || activeFiles.length > 0
      || Boolean(activeSelection);
    if (!prompt && !hasAttached) return;

    if (!queued && !overrides?.providerIdOverride && prompt && executeSlashCommand(prompt)) {
      const current = store.getState();
      if (promptOverride === undefined && current.activeConversationId === activeConversationId && current.composer === composer) {
        store.setState({ composer: "" });
      }
      return;
    }

    if (!bridge || choosingProject || submitting) return;
    const requestedMode = overrides?.forceMode ?? workMode;
    const effectiveMode = requestedMode === "race" && overrides?.providerIdOverride ? "single" : requestedMode;
    const root = state.workspace?.path ?? null;
    const planMode = overrides ? overrides.planModeOverride : state.planMode;
    const effectiveRequestedPermission = overrides?.accessModeOverride ?? chatAccess(state);
    const sentSnapshot = {
      contextPaths: activeContextPaths,
      attachments: activeAttachments,
      mediaAttachments: activeMedia,
      fileAttachments: activeFiles,
      selection: activeSelection,
    };

    if (effectiveMode === "race") {
      if ([...state.raceRunIds, state.raceReviewId].some((id) => id && state.details[id]?.run.status === "running")) {
        core.reportError("Дождитесь завершения сравнения или нажмите «Стоп».");
        return;
      }
      const allContenders = resolveRaceProviders(state.providers, raceProviderIds);
      if (raceProviderIds.length > allContenders.length || allContenders.some((p) => !raceModelAvailable(p, raceModels[p.id]))) {
        core.reportError("Часть моделей недоступна. Уточните состав сравнения перед отправкой.");
        return;
      }
      if (allContenders.length < 2) {
        core.reportError("Подключите минимум 2 модели в «Команде моделей», чтобы запускать сравнение.");
        return;
      }
      const mediaError = allContenders.map((provider) => validateProviderMedia(provider, activeMedia)).find(Boolean);
      if (mediaError) {
        core.reportError(`${mediaError} Измените состав сравнения или уберите вложение.`);
        return;
      }
      const contenders = allContenders;
      store.setState({ submitting: true, error: "" });
      const broadcastGroupId = crypto.randomUUID();
      const startedByProvider = new Map<string, string>();
      try {
        let activeArenaId: string | undefined;
        let slotByProvider = new Map<string, string>();
        if (root && gitBranch) {
          try {
            const arena = await bridge.rpc("arena.create", {
              workspacePath: root,
              prompt: prompt || "Analyze attached files",
              includeDirty: true,
              slots: contenders.map((provider, idx) => ({
                paneId: `race-${idx + 1}`,
                providerId: provider.id,
                providerName: provider.name,
                model: resolveModel(provider, raceModels[provider.id]),
              })),
            });
            activeArenaId = arena.id;
            slotByProvider = new Map(arena.slots.map((slot) => [slot.providerId, slot.id]));
            store.setState({ activeArena: arena, raceReviewId: null, raceRunIds: [], lastBroadcastRunIds: [], lastBroadcastGroupId: null });
          } catch (reason) {
            core.reportError(`Arena: ${errorMessage(reason)}`);
            return;
          }
        }

        const outcomes = await Promise.allSettled(contenders.map(async (provider) => {
          const model = resolveModel(provider, raceModels[provider.id]);
          const arenaSlotId = slotByProvider.get(provider.id);
          const accessMode: ExecutionMode = resolveAccessMode(provider, effectiveRequestedPermission, Boolean(root));
          const request: RunInput = {
            conversationId: activeArenaId ? undefined : newConversationId(),
            workspacePath: root,
            providerId: provider.id,
            model,
            accessMode,
            ...(!overrides && runPolicy(state, accessMode)),
            ...(planMode && { planMode }),
            synapseEnabled: false,
            includeWorkspaceMap: root && includeWorkspaceMap ? true : undefined,
            activeFilePath: root ? (state.inspectorFilePath ?? state.dock.filePath) : undefined,
            arenaId: activeArenaId,
            arenaSlotId,
            broadcastGroupId,
            includeProjectRules: projectRules.length > 0 ? includeProjectRules : undefined,
            prompt,
            contextPaths: activeContextPaths,
            attachments: activeAttachments.length ? activeAttachments : undefined,
            mediaAttachments: toProtocolMedia(activeMedia),
            fileAttachments: toProtocolFiles(activeFiles),
            selection: activeSelection ?? undefined,
            mode: "manual",
            promptVersion: template?.text.trim() === prompt ? template.revision : undefined,
          };
          const run = await bridge.rpc("runs.start", request);
          recordRunMediaPreviews(run.id, activeMedia);
          startedByProvider.set(provider.id, run.id);
          core.addRun(bridge, root, run.conversationId, run);
        }));
        const startedRunIds = contenders.flatMap((provider) => startedByProvider.get(provider.id) ?? []);
        const failures = outcomes.flatMap((result, index) => result.status === "rejected"
          ? [`${contenders[index].name}: ${errorMessage(result.reason)}`] : []);
        if (startedRunIds.length > 0) {
          if (useDraftContext) consumeSentAttachments(sentSnapshot);
          if (prompt) pushAgentPromptHistory(prompt);
          store.setState((current) => ({
            ...(promptOverride === undefined && current.composer.trim() === prompt ? { composer: "" } : {}),
            template: current.template === template ? null : current.template,
            raceRunIds: startedRunIds,
            raceReviewId: null,
            lastBroadcastGroupId: broadcastGroupId,
            lastBroadcastRunIds: startedRunIds,
          }));
        }
        if (activeArenaId) void core.refreshActiveArena(activeArenaId);
        if (failures.length) core.reportError(failures.join(" · "));
      } finally {
        store.setState({ submitting: false });
      }
      return;
    }

    const requestedProviderId = overrides?.providerIdOverride ?? leadProviderId;
    const lead = resolveLeadProvider(state.providers, requestedProviderId);
    if (!lead) {
      core.reportError(unavailableProviderMessage(state.providers, requestedProviderId));
      return;
    }

    const mediaError = validateProviderMedia(lead, activeMedia);
    if (mediaError) {
      core.reportError(mediaError);
      return;
    }

    const convKey = conversationKey(root, activeConversationId);
    const activeRunIds = state.paneRuns[convKey] ?? [];
    if (activeRunIds.some((id) => state.details[id]?.run.status === "running")) {
      core.reportError("Дождитесь завершения текущего ответа или нажмите «Стоп».");
      return;
    }

    const usesLeadSettings = !overrides?.providerIdOverride && lead.id === leadProviderId;
    const model = resolveModel(lead, overrides?.modelOverride ?? (usesLeadSettings ? leadModel : undefined));
    const effortLookupModel = model ?? lead.defaultModel ?? lead.models?.[0];
    const supported = resolveSupportedEfforts(lead, effortLookupModel);
    const desiredEffort = overrides?.effortOverride ?? (usesLeadSettings ? leadEffort : undefined);
    const effort = desiredEffort && (supported.length === 0 || supported.includes(desiredEffort)) ? desiredEffort : undefined;
    const accessMode = resolveAccessMode(lead, effectiveRequestedPermission, Boolean(root));
    const isTeamMode = effectiveMode === "team";
    const commandName = /^\/([a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95})(?:\s|$)/.exec(prompt)?.[1];
    const nativeCommand = commandName && !overrides && root && accessMode !== "isolated"
      && nativeCommandList(nativeCatalog(activeRunIds.map((id) => state.details[id]).filter(Boolean), lead.id, root, state.cliCatalog))
        .some((command) => command.name === commandName) ? commandName : undefined;
    const controls = overrides ? (planMode ? { planMode } : {}) : {
      ...runPolicy(state, accessMode),
      ...(planMode && { planMode }),
      ...(state.cliAgent && accessMode !== "isolated" && { cliAgent: state.cliAgent }),
    };
    const activeTeam = resolveTeamProviders(state.providers, teamProviderIds);
    const activeTeamIds = activeTeam.map((entry) => entry.id);

    const optimisticId = `pending-${crypto.randomUUID()}`;
    const optimisticRun: RunSummary = {
      id: optimisticId,
      conversationId: activeConversationId,
      providerId: lead.id,
      providerName: lead.name,
      model,
      effort,
      accessMode,
      ...controls,
      prompt,
      status: "running",
      startedAt: Date.now(),
    };
    const clearedComposer = !queued && promptOverride === undefined;
    const previousTemplate = template;
    store.setState((current) => ({
      submitting: true,
      error: "",
      ...(clearedComposer && current.composer.trim() === prompt ? { composer: "" } : {}),
      template: !queued && current.template === previousTemplate ? null : current.template,
      details: { ...current.details, [optimisticId]: { run: optimisticRun, events: [] } },
      paneRuns: {
        ...current.paneRuns,
        [convKey]: [...(current.paneRuns[convKey] ?? []), optimisticId],
      },
    }));
    if (activeMedia.length > 0) recordRunMediaPreviews(optimisticId, activeMedia);
    try {
      const request: RunInput = {
        conversationId: activeConversationId,
        workspacePath: root,
        providerId: lead.id,
        nativeCommand,
        model,
        effort,
        accessMode,
        ...controls,
        synapseEnabled: isTeamMode ? synapseEnabled : false,
        orchestratorMode: isTeamMode ? "team" : "direct",
        teamProviderIds: isTeamMode ? activeTeamIds : undefined,
        ...(isTeamMode ? {
          workbenchSnapshot: {
            ...buildWorkbenchSnapshot(state),
            activeFilePath: root ? (state.inspectorFilePath ?? state.dock.filePath) : undefined,
            splits: activeTeam.map((provider, idx) => ({
              paneId: `team-${idx + 1}`,
              alias: provider.id,
              role: provider.id === lead.id ? "lead" : "specialist",
              providerId: provider.id,
              providerName: provider.name,
              model: provider.id === lead.id ? model : provider.defaultModel,
              accessMode: resolveAccessMode(provider, effectiveRequestedPermission, Boolean(root)),
              busy: false,
            })),
          },
        } : {}),
        includeWorkspaceMap: root && includeWorkspaceMap ? true : undefined,
        activeFilePath: root ? (state.inspectorFilePath ?? state.dock.filePath) : undefined,
        createCheckpoint: root && accessMode === "agent" ? true : undefined,
        includeProjectRules: projectRules.length > 0 ? includeProjectRules : undefined,
        prompt,
        contextPaths: activeContextPaths,
        attachments: activeAttachments.length ? activeAttachments : undefined,
        mediaAttachments: toProtocolMedia(activeMedia),
        fileAttachments: toProtocolFiles(activeFiles),
        selection: activeSelection ?? undefined,
        mode: "manual",
        promptVersion: template?.text.trim() === prompt ? template.revision : undefined,
      };
      const run = await bridge.rpc("runs.start", request);
      recordRunMediaPreviews(run.id, activeMedia);
      core.addRun(bridge, root, activeConversationId, run, optimisticId);
      if (prompt) pushAgentPromptHistory(prompt);
      if (useDraftContext && !queued) consumeSentAttachments(sentSnapshot);
      return run.id;
    } catch (reason) {
      store.setState((current) => {
        const nextDetails = { ...current.details };
        delete nextDetails[optimisticId];
        const nextPreviews = { ...current.runMediaPreviews };
        delete nextPreviews[optimisticId];
        return {
          details: nextDetails,
          runMediaPreviews: nextPreviews,
          paneRuns: {
            ...current.paneRuns,
            [convKey]: (current.paneRuns[convKey] ?? []).filter((id) => id !== optimisticId),
          },
          ...(clearedComposer && current.composer === "" ? { composer: rawPrompt } : {}),
          ...(!queued && current.template === null && previousTemplate ? { template: previousTemplate } : {}),
        };
      });
      core.reportError(`${lead.name}: ${errorMessage(reason)}`);
    } finally {
      store.setState({ submitting: false });
    }
  }

  function cancelActiveAgentRuns() {
    const state = store.getState();
    const root = state.workspace?.path ?? null;
    const convIds = state.paneRuns[conversationKey(root, state.activeConversationId)] ?? [];
    const candidateIds = state.workMode === "race"
      ? [...state.raceRunIds, ...(state.raceReviewId ? [state.raceReviewId] : [])] : convIds;
    for (const id of candidateIds) {
      if (!id.startsWith("pending-") && state.details[id]?.run.status === "running") {
        void core.cancelRun(id);
      }
    }
  }

  function setWorkMode(workMode: WorkMode) {
    store.setState({ workMode });
    persistPrefs();
  }

  function setUiMode(uiMode: UiLayoutMode) {
    store.setState({ uiMode, terminalOpen: false, pendingTerminalCommand: null });
    persistPrefs();
  }

  function openPromptLibrary() {
    if (store.getState().uiMode === "agent") store.setState({ promptLibraryOpen: true });
    else dock.openTool("prompts", "Библиотека промптов");
  }

  function toggleRightPanel(view?: RightPanelView) {
    const state = store.getState();
    if (view) {
      store.setState({ terminalOpen: false, rightPanelOpen: state.terminalOpen || !state.rightPanelOpen || state.rightPanelView !== view, rightPanelView: view });
      return;
    }
    const nextOpen = state.terminalOpen || !state.rightPanelOpen;
    store.setState({ terminalOpen: false, rightPanelOpen: nextOpen, rightPanelPreference: nextOpen });
    persistPrefs();
  }

  function closeRightSidePane() {
    store.setState({ terminalOpen: false, rightPanelOpen: false, rightPanelPreference: false });
    persistPrefs();
  }

  // Share one metadata probe across autocomplete and the CLI pickers. Never cache
  // results for a different workspace, provider, connection or isolated session.
  const catalogRequests = new Map<string, Promise<void>>();
  function catalogSource() {
    const state = store.getState();
    const { bridge, workspace } = state;
    const provider = resolveLeadProvider(state.providers, state.leadProviderId);
    if (!bridge || !workspace || !provider?.command || provider.kind !== "cli" || state.workMode === "race" ||
      !["codex", "claude", "antigravity"].includes(provider.id) ||
      resolveAccessMode(provider, chatAccess(state), true) === "isolated") return;
    return { bridge, workspacePath: workspace.path, providerId: provider.id };
  }
  function refreshCliCatalog(): Promise<void> {
    const source = catalogSource();
    if (!source) return Promise.resolve();
    const { bridge, workspacePath, providerId } = source;
    const key = JSON.stringify([workspacePath, providerId]);
    const pending = catalogRequests.get(key);
    if (pending) return pending;
    const request = bridge.rpc("providers.catalog", { providerId, workspacePath })
      .then((value) => {
        const current = catalogSource();
        if (current?.bridge !== bridge || current.workspacePath !== workspacePath || current.providerId !== providerId) return;
        if (Array.isArray(value?.commands)) store.setState({ cliCatalog: { workspace: workspacePath, providerId, value } });
      }).finally(() => catalogRequests.delete(key));
    catalogRequests.set(key, request);
    return request;
  }

  function setLeadProvider(providerId: string, model?: string, effort?: EffortLevel) {
    store.setState((current) => {
      const nextTeam = current.teamProviderIds.length && !current.teamProviderIds.includes(providerId)
        ? [...current.teamProviderIds, providerId]
        : current.teamProviderIds;
      return {
        leadProviderId: providerId,
        leadModel: model,
        leadEffort: effort,
        teamProviderIds: nextTeam,
      };
    });
    persistPrefs();
  }

  function toggleTeamProvider(providerId: string) {
    store.setState((current) => {
      const allAvailableIds = current.providers
        .filter((entry) => entry.available && entry.structured)
        .map((entry) => entry.id);
      if (!allAvailableIds.includes(providerId)) return current;
      const base = current.teamProviderIds.some((id) => allAvailableIds.includes(id))
        ? current.teamProviderIds : allAvailableIds;
      const exists = base.includes(providerId);
      if (exists && base.length <= 1) return current;
      const next = exists ? base.filter((id) => id !== providerId) : [...base, providerId];
      const lead = resolveLeadProvider(current.providers, current.leadProviderId);
      if (lead?.id !== providerId || !exists) {
        return { teamProviderIds: next };
      }
      const nextLead = next.find((id) => allAvailableIds.includes(id));
      if (!nextLead) return current;
      return { teamProviderIds: next, leadProviderId: nextLead, leadModel: undefined, leadEffort: undefined };
    });
    persistPrefs();
  }

  function setRaceProviders(providerIds: string[], models: Record<string, string> = {}) {
    const providers = store.getState().providers;
    const selected = [...new Set(providerIds)].filter((id) =>
      providers.some((entry) => entry.id === id && entry.available && entry.structured));
    if (selected.length < 2 || selected.length > 4) return;
    const entries = selected.flatMap((id) => models[id] ? [[id, models[id]] as const] : []);
    if (entries.some(([id, model]) => !raceModelAvailable(providers.find((p) => p.id === id)!, model))) return;
    store.setState({ raceProviderIds: selected, raceModels: Object.fromEntries(entries) });
    persistPrefs();
  }

  function setChatMode(mode: ChatMode | "default" | "saved", paneId = agentApprovalKey) {
    const state = store.getState();
    if (paneId !== agentApprovalKey && !chatScope(state, paneId)) return;
    if (mode === "plan") return setPlanMode(true, paneId);
    if (mode === "saved") {
      if (isPlanning(state, paneId)) return setPlanMode(false, paneId);
      return setApprovalPolicy("ask", paneId);
    }
    if (mode === "accept-edits" || mode === "auto" || mode === "allow-all") {
      return setApprovalPolicy(mode, paneId);
    }
    if (mode !== "default" && !availableChatModes(state, paneId).includes(mode)) {
      core.reportError("Выбранная модель не поддерживает этот режим.");
      return;
    }
    const accessMode = mode === "default" ? undefined : mode;
    if (paneId === agentApprovalKey) return setPermissionMode(accessMode);
    // Clear temporary choices even when the underlying saved access is unchanged.
    setChatMode("saved", paneId);
    dock.configure(paneId, { accessMode });
  }

  function setApprovalPolicy(policy: ApprovalPolicy, paneId = agentApprovalKey) {
    const state = store.getState();
    const scope = approvalScope(state, paneId);
    if (!scope && policy !== "ask") {
      core.reportError(state.workspace ? "Модель не поддерживает автоматические разрешения."
        : "Для автоматических разрешений откройте папку проекта.");
      return;
    }
    if (policy === "accept-edits" && !canAcceptEdits(state, paneId)) {
      core.reportError("Принимать правки автоматически можно в Antigravity и Claude Code.");
      return;
    }
    if (selectedApproval(state, paneId) === policy) return;
    const apply = () => store.setState((current) => {
      if (approvalScope(current, paneId) !== scope || isPlanning(current, paneId) !== isPlanning(state, paneId)
        || current.approvals[paneId] !== state.approvals[paneId]) return current;
      const approvals = { ...current.approvals };
      if (!scope || policy === "ask") {
        delete approvals[paneId];
        return { approvals };
      }
      // Commit the complete mode only after confirmation. Keep project and dock preferences untouched.
      approvals[paneId] = { scope, policy };
      if (paneId === agentApprovalKey) return { approvals, planMode: false };
      const panePlans = { ...current.panePlans };
      delete panePlans[paneId];
      return { approvals, panePlans };
    });
    if (policy === "ask") return apply();
    const all = policy === "allow-all";
    const target = paneId === agentApprovalKey && state.workMode === "race"
      ? "для выбранных участников сравнения" : "в этом чате";
    const project = workspaceLabel(state.workspace!.path);
    const note = `Режим действует только ${target} со следующего сообщения.`;
    if (policy === "accept-edits") {
      projectConfirm.current?.({
        title: "Принимать правки автоматически?",
        description: `CLI сможет менять файлы проекта «${project}» без подтверждения, в том числе создавать папки, копировать и перемещать файлы. Остальные запросы вы увидите в чате. ${note}`,
        confirmLabel: "Принимать правки", onConfirm: apply,
      });
      return;
    }
    projectConfirm.current?.({
      title: all ? "Разрешить все действия?" : "Доверить решения агенту?",
      description: all
        ? `Uya будет одобрять разовые запросы в проекте «${project}», включая запуск команд и изменение файлов. Возможна потеря данных. ${note} Ограничения CLI и системы сохраняются.`
        : `Агент сможет менять файлы проекта «${project}» и запускать команды. Для проверки риска Uya может передать модели текст задачи и команды. Это расходует токены. При сомнениях Uya спросит вас. ${note}`,
      confirmLabel: all ? "Разрешить всё" : "Доверить агенту",
      destructive: all,
      onConfirm: apply,
    });
  }

  function setPlanMode(planMode: boolean, paneId = agentApprovalKey) {
    if (paneId === agentApprovalKey) return store.setState({ planMode });
    store.setState((state) => {
      const scope = chatScope(state, paneId);
      if (!scope || isPlanning(state, paneId) === planMode) return state;
      const panePlans = { ...state.panePlans };
      if (planMode) panePlans[paneId] = scope;
      else delete panePlans[paneId];
      return { panePlans };
    });
  }

  function setCliAgent(name?: string) {
    const agent = name?.trim();
    if (agent && !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(agent)) {
      core.reportError("Проверьте имя агента CLI. Допустимы буквы латиницы, цифры, точка, дефис, двоеточие и подчёркивание.");
      return false;
    }
    store.setState({ cliAgent: agent || undefined });
    return true;
  }

  function setPermissionMode(permissionMode: ExecutionMode | undefined) {
    store.setState((state) => {
      const root = state.workspace?.path ?? null;
      const key = root ?? "";
      const byWorkspace = { ...state.accessPreferences.byWorkspace };
      if (permissionMode) byWorkspace[key] = permissionMode;
      else if (state.accessPreferences.legacyDefault) byWorkspace[key] = "auto";
      else delete byWorkspace[key];
      const accessPreferences = { ...state.accessPreferences, byWorkspace };
      const approvals = { ...state.approvals };
      delete approvals[agentApprovalKey];
      return { planMode: false, approvals, accessPreferences, ...workspacePermission(accessPreferences, root) };
    });
    persistPrefs();
  }

  function openSubagentTab(tab: {
    id: string;
    aliasIds?: readonly string[];
    title: string;
    providerId?: string;
    childRunIds?: readonly string[];
  }) {
    store.setState((current) => {
      const matchIds = new Set([tab.id, ...(tab.aliasIds ?? []), ...(tab.childRunIds ?? [])]);
      const matched = current.openSubagentTabs.some((item) => matchIds.has(item.id));
      let replaced = false;
      const openSubagentTabs = matched
        ? current.openSubagentTabs.flatMap((item) => {
            if (!matchIds.has(item.id)) return [item];
            if (replaced) return [];
            replaced = true;
            return [{ id: tab.id, title: tab.title, providerId: tab.providerId ?? item.providerId }];
          })
        : [...current.openSubagentTabs, { id: tab.id, title: tab.title, providerId: tab.providerId }].slice(-8);
      return {
        terminalOpen: false,
        rightPanelOpen: true,
        rightPanelView: "subagent" as RightPanelView,
        openSubagentTabs,
        activeSubagentTabId: tab.id,
      };
    });
    for (const runId of tab.childRunIds ?? []) {
      void core.readRun(runId).catch(() => {});
    }
  }

  function closeSubagentTab(tabId: string) {
    store.setState((current) => {
      const next = current.openSubagentTabs.filter((item) => item.id !== tabId);
      const closingActive = current.activeSubagentTabId === tabId;
      if (!closingActive || next.length > 0 || current.rightPanelView !== "subagent") {
        return {
          openSubagentTabs: next,
          activeSubagentTabId: closingActive ? (next.at(-1)?.id ?? null) : current.activeSubagentTabId,
        };
      }
      const fallbackTerminal = current.terminalSessions.find((session) => session.id === current.activeTerminalSessionId)
        ?? current.terminalSessions.at(-1);
      if (fallbackTerminal) {
        return {
          openSubagentTabs: next,
          activeSubagentTabId: null,
          activeTerminalSessionId: fallbackTerminal.id,
          terminalOpen: true,
          rightPanelView: "overview" as RightPanelView,
        };
      }
      return {
        openSubagentTabs: next,
        activeSubagentTabId: null,
        rightPanelView: "overview" as RightPanelView,
      };
    });
  }

  function focusDialogueCall(callId: string) {
    store.setState({ highlightedCallId: callId });
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-synapse-call-id="${CSS.escape(callId)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    setTimeout(() => {
      if (store.getState().highlightedCallId === callId) {
        store.setState({ highlightedCallId: null });
      }
    }, 1800);
  }

  async function forwardReplyToSplit(
    targetPaneId: string | "new",
    sourceAlias: string,
    sourceProviderId: string,
    replyText: string,
  ) {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    let destinationId = targetPaneId;
    if (targetPaneId === "new") {
      const state = store.getState();
      const alternate = state.providers.find((entry) => entry.available && entry.structured && entry.id !== sourceProviderId)
        ?? state.providers.find((entry) => entry.available && entry.structured);
      const created = dock.newSplit(alternate ? { providerId: alternate.id, mode: "structured" } : undefined);
      if (!created) return;
      destinationId = created;
    } else {
      dock.activate(destinationId);
    }
    const forwardedPrompt = [
      `Review or build upon this output from @${sourceAlias}:`,
      "---",
      trimmed.slice(0, 64_000),
    ].join("\n\n");
    await sendToPane(destinationId, forwardedPrompt, {
      alias: sourceAlias,
      providerId: sourceProviderId,
      kind: "forward",
    });
  }

  function sidebarAsDrawer(state: ReturnType<typeof store.getState>) {
    return globalThis.matchMedia?.(NARROW_WINDOW).matches
      || ((state.terminalOpen || state.rightPanelOpen) && globalThis.matchMedia?.(COMPACT_TERMINAL_QUERY).matches);
  }

  return {
    store, core, dock, settings, projectConfirm, judgeDialog, synapseDialog, teamDialog, filePickerFallback,
    openStudio: (page?: import("./studio/navigation").StudioPage) => store.setState((state) => ({
      studioPage: page ?? (state.workspace ? "tasks" : "diagnostics"),
    })),
    closeStudio: () => store.setState({ studioPage: null, taskSeed: null }),
    pickProject, closeProject, openHistory, openPromptLibrary, resumeConversation, forkConversationToSplit,
    renameConversation, forkAgentThread, editPromptInComposer, retryAgentRun, insertInComposer, prepareImplementation,
    discardDraft, confirmDeleteConversation, confirmDiscardArena, createTaskFromText, continueComparison,
    applyPrompt, sendPrompt, sendToPane, sendAgentMessage, followUps, startNewThread, startNewThreadInProject, openThread, cancelActiveAgentRuns,
    forwardReplyToSplit, runJudge, setPaneDraft, executeSlashCommand,
    startNewConversation, openSearch, runInTerminal, sendVerifyFailureToAgent, generateCommitMessage,
    openFileInApp, openDiffInApp, closeEditorTab,
    setWorkMode, setUiMode, setLeadProvider, toggleTeamProvider, setRaceProviders, setPermissionMode,
    setChatMode, setApprovalPolicy, setPlanMode, setCliAgent,
    focusDialogueCall, openSubagentTab, closeSubagentTab, threadFind, openThreadFind,
    openChatSearch: () => store.setState((state) => ({
      ...(sidebarAsDrawer(state) ? { mobileSidebarOpen: true } : { leftSidebarOpen: true }),
      chatSearchRequested: true,
    })),
    toggleLeftSidebar: () => store.setState((state) => sidebarAsDrawer(state)
      ? { mobileSidebarOpen: !state.mobileSidebarOpen } : { leftSidebarOpen: !state.leftSidebarOpen }),
    toggleRightPanel,
    closeRightSidePane,
    setRightPanelView: (rightPanelView: RightPanelView) => store.setState({ terminalOpen: false, rightPanelOpen: true, rightPanelView }),
    toggleRightPanelWide: () => store.setState((state) => ({ rightPanelWide: !state.rightPanelWide })),
    openWorkspaceTerminal, addWorkspaceTerminalSession, openProviderTerminal, openNativeCli, refreshCliCatalog, toggleTerminalDrawer, closeTerminalSession,
    openTeamModal: () => teamDialog.current?.("team"),
    openRaceModal: () => teamDialog.current?.("race"),
    activeRunIdForPane, activeChatPane: getActiveChatPane,
    toggleContext, attachFile, attachGitDiff, attachTerminal, removeAttachment,
    attachNativeFiles, attachBrowserFiles, attachDroppedPaths, removeMediaAttachment, removeFileAttachment, clearComposerAttachments,
    openExternalUrl, previewDiffFromCode,
    readEditorDrafts: () => store.getState().editorDrafts,
    openSettings: () => settings.current?.showGeneral(),
    openProviders: () => settings.current?.showProviders(),
    openRules: () => settings.current?.showRules(),
    openShortcuts: () => settings.current?.showShortcuts(),
    openUsage: () => settings.current?.showUsage(),
    openSynapse: (tab?: SynapseModalTab) => synapseDialog.current?.(tab),
    setRules: (rules: RoutingRule[]) => store.setState({ rules }),
    retryConnection: () => store.setState((state) => ({ connectionAttempt: state.connectionAttempt + 1 })),
    toggleBroadcast: () => store.setState((state) => {
      if (state.broadcastCollapsed) return { broadcastCollapsed: false, broadcast: true };
      return { broadcast: !state.broadcast };
    }),
    toggleBroadcastCollapsed: () => store.setState((state) => ({ broadcastCollapsed: !state.broadcastCollapsed })),
    toggleProjectRules: () => store.setState((state) => ({ includeProjectRules: !state.includeProjectRules })),
    toggleWorkspaceMap: () => store.setState((state) => ({ includeWorkspaceMap: !state.includeWorkspaceMap })),
    toggleArena: () => store.setState((state) => ({
      arenaEnabled: !state.arenaEnabled,
      ...(!state.arenaEnabled ? { broadcast: true, broadcastCollapsed: false } : {}),
    })),
    toggleBroadcastTarget: (paneId: string) => store.setState((state) => {
      const current = state.broadcastTargets;
      if (!current.length) {
        return { broadcastTargets: [paneId], broadcast: true };
      }
      const next = current.includes(paneId)
        ? current.filter((id) => id !== paneId)
        : [...current, paneId];
      return { broadcastTargets: next, broadcast: true };
    }),
    selectAllBroadcastTargets: () => store.setState({ broadcastTargets: [], broadcast: true }),
    toggleSidebar: (sidebar: Exclude<SidebarView, null>) => store.setState((state) => terminalFoldsSidebar()
      ? { sidebar, terminalOpen: false } : { sidebar: state.sidebar === sidebar ? null : sidebar }),
    selectCode(editorId: string, selection: EditorSelection | null) {
      const state = store.getState();
      if (state.dock.editorId === editorId || (state.uiMode === "agent" && editorId === "inspector-editor")) {
        store.setState({ selection });
      }
    },
  };
}

export type Workbench = ReturnType<typeof createWorkbench>;

if (import.meta.hot) {
  import.meta.hot.accept(() => {
    window.location.reload();
  });
}
