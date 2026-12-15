import { HintTooltip } from "./Tooltip";
import { pendingApprovalsFor, pendingInputsFor } from "../approvals";
import { activeSpecialists, nativeCatalog, nativeCommandList } from "../agentActivity";
import { attachmentCount } from "../followUps";
import { SessionTools } from "./SessionTools";
import { useEffect, useMemo, useRef, useState } from "react";
import { MemoryIndicator } from "../studio/MemoryIndicator";
import { VoiceInput } from "../studio/VoiceInput";
import type { ClipboardEvent, DragEvent } from "react";
import {
  ActionIcon, Alert, Button, Code, Group, Menu, Text, UnstyledButton,
} from "@mantine/core";
import {
  ArrowUp, At, BookOpen, CaretDown, ChatCircle, Check, GitDiff, GitFork, Kanban, Paperclip,
  ListPlus, PencilSimple, PlugsConnected, Plus, Scroll, ShieldCheck, Stop, TerminalWindow, TreeStructure,
  UploadSimple, UsersThree, X,
} from "@phosphor-icons/react";
import type { EffortLevel } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { useSteering } from "../hooks/useSteering";
import { browserOnly } from "../bridge";
import { formatShortcut } from "../shortcuts";
import { BrowserDraftBar } from "./BrowserDraft";
import { ProviderIcon } from "./ProviderIcon";
import { PermissionMenu } from "./AccessModePicker";
import { chatAccess } from "../sessionControls";
import { AttachmentStrip } from "./AttachmentStrip";
import { ComposerModelPicker } from "./ComposerModelPicker";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { useComposerInput } from "../hooks/useComposerInput";
import { parseSlashInvocation } from "../slashCommands";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, estimateContextBudget, resolveAccessMode, resolveLeadProvider, resolveModel,
  raceModelAvailable, resolveRaceProviders,
} from "../workbenchStore";
import type { WorkMode } from "../workbenchStore";

function formatElapsedClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

const WORK_MODES = [
  { id: "team", label: "Команда", Icon: UsersThree, description: "Ведущая модель может привлекать участников" },
  { id: "single", label: "Одна модель", Icon: ChatCircle, description: "Прямой диалог с выбранной моделью" },
  { id: "race", label: "Сравнить", Icon: GitFork, description: "Параллельные ответы на одну задачу" },
] as const satisfies ReadonlyArray<{ id: WorkMode; label: string; Icon: typeof UsersThree; description: string }>;

export function UnifiedComposer() {
  const {
    store, core, followUps, filePickerFallback, openProviders, refreshCliCatalog, sendAgentMessage, cancelActiveAgentRuns,
    retryConnection, toggleContext, attachFile, attachGitDiff, attachTerminal, removeAttachment,
    attachNativeFiles, attachBrowserFiles, attachDroppedPaths, removeMediaAttachment, removeFileAttachment,
    toggleProjectRules, toggleWorkspaceMap, setWorkMode,
    setLeadProvider, openTeamModal, openRaceModal, openFileInApp, createTaskFromText, openPromptLibrary, startNewThread,
  } = useWorkbench();

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const {
    bridge, workspace, providers, providersReady, composer, workMode, activeConversationId,
    leadProviderId, leadModel, leadEffort, raceProviderIds, raceModels, permissionMode,
    contextPaths, contextSizes, attachments, mediaAttachments,
    fileAttachments, selection, projectRules, includeProjectRules, includeWorkspaceMap, template,
    choosing, submitting, connectionError, error, details, paneRuns, raceRunIds, raceReviewId, agentPromptHistory,
  } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    workspace: state.workspace,
    providersReady: state.providersReady,
    providers: state.providers,
    composer: state.composer,
    workMode: state.workMode,
    activeConversationId: state.activeConversationId,
    leadProviderId: state.leadProviderId,
    leadModel: state.leadModel,
    leadEffort: state.leadEffort,
    raceProviderIds: state.raceProviderIds,
    raceModels: state.raceModels,
    permissionMode: chatAccess(state),
    contextPaths: state.contextPaths,
    contextSizes: state.contextSizes,
    attachments: state.attachments,
    mediaAttachments: state.mediaAttachments,
    fileAttachments: state.fileAttachments,
    selection: state.selection,
    projectRules: state.projectRules,
    includeProjectRules: state.includeProjectRules,
    includeWorkspaceMap: state.includeWorkspaceMap,
    template: state.template,
    choosing: state.choosingProject,
    submitting: state.submitting,
    connectionError: state.connectionError,
    error: state.error,
    details: state.details,
    paneRuns: state.paneRuns,
    raceRunIds: state.raceRunIds,
    raceReviewId: state.raceReviewId,
    agentPromptHistory: state.agentPromptHistory,
  })));

  useEffect(() => {
    filePickerFallback.current = () => fileInputRef.current?.click();
    return () => {
      filePickerFallback.current = null;
    };
  }, [filePickerFallback]);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void bridge.watchFileDrop((event) => {
      if (event.kind === "enter" || event.kind === "over") {
        setDragActive(true);
        return;
      }
      setDragActive(false);
      if (event.kind === "drop" && event.paths && event.paths.length > 0) {
        void attachDroppedPaths(event.paths);
      }
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    }).catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [bridge, attachDroppedPaths]);

  const lead = useMemo(() => resolveLeadProvider(providers, leadProviderId), [providers, leadProviderId]);
  const raceContenders = useMemo(() => resolveRaceProviders(providers, raceProviderIds), [providers, raceProviderIds]);
  const availableStructured = useMemo(() => providers.filter((p) => p.available && p.structured), [providers]);
  const unavailableLeadId = workMode !== "race" && providersReady && !lead ? leadProviderId : null;
  const unavailableLeadName = unavailableLeadId
    ? (providers.find((provider) => provider.id === unavailableLeadId)?.name ?? unavailableLeadId)
    : undefined;

  const root = workspace?.path ?? null;
  const queue = useWorkbenchState((state) => state.workMode !== "race"
    ? state.followUps[conversationKey(state.workspace?.path ?? null, state.activeConversationId)] : undefined);
  const activeConvRuns = useMemo(() => {
    const ids = paneRuns[conversationKey(root, activeConversationId)] ?? [];
    return ids.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
  }, [paneRuns, root, activeConversationId, details]);

  const activeRaceRuns = useMemo(
    () => (raceReviewId ? [...raceRunIds, raceReviewId] : raceRunIds)
      .map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d)),
    [raceRunIds, raceReviewId, details],
  );

  const runningRun = useMemo(() => {
    if (workMode === "race") return activeRaceRuns.find((d) => d.run.status === "running");
    return [...activeConvRuns].reverse().find((d) => d.run.status === "running");
  }, [workMode, activeRaceRuns, activeConvRuns]);

  const isRunning = Boolean(runningRun) || submitting;

  useEffect(() => {
    if (!runningRun) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runningRun?.run.id]);

  const specialists = useMemo(() => activeSpecialists(runningRun), [runningRun]);
  const waiting = useMemo(() => {
    const participants = workMode === "race" ? activeRaceRuns : [...activeConvRuns,
      ...specialists.flatMap((call) => call.childRunId ? [details[call.childRunId]] : [])];
    return participants.flatMap((item) => [...pendingApprovalsFor(item), ...pendingInputsFor(item)])[0];
  }, [activeRaceRuns, activeConvRuns, workMode, specialists, details]);

  const dockedStatus = useMemo(() => {
    if (!runningRun) return null;
    if (waiting) return { title: "questions" in waiting ? "Агент ждёт ответа" : "Нужно подтверждение", detail: "", startedAt: waiting.createdAt };
    if (workMode === "race") {
      const running = activeRaceRuns.filter(({ run }) => run.status === "running");
      return {
        title: "Сравнение ответов",
        detail: running.map(({ run }) => run.providerName ?? run.providerId).join(" · "),
        startedAt: Math.min(...activeRaceRuns.map(({ run }) => run.startedAt)),
      };
    }

    const leadName = runningRun.run.providerName ?? runningRun.run.providerId;
    const active = specialists.filter((item) => !item.queued);
    const queued = specialists.length - active.length;
    return {
      title: specialists.length ? `${leadName} · Субагенты в работе: ${active.length}` : `${leadName} работает`,
      detail: queued ? `В очереди: ${queued}` : active.map((item) => item.title || item.providerName || item.target).join(" · "),
      startedAt: runningRun.run.startedAt,
    };
  }, [runningRun, workMode, activeRaceRuns, waiting, specialists]);

  const cachedCatalog = useWorkbenchState((state) => state.cliCatalog);
  const catalog = useMemo(() => workMode !== "race" && lead && root && resolveAccessMode(lead, permissionMode, true) !== "isolated"
    ? nativeCatalog(activeConvRuns, lead.id, root, cachedCatalog) : undefined,
  [activeConvRuns, workMode, lead, root, permissionMode, cachedCatalog]);
  const nativeCommands = useMemo(() => nativeCommandList(catalog), [catalog]);
  const input = useComposerInput({
    id: "unified", inputRef, value: composer, root, rpc: bridge?.rpc,
    onChange: (next) => store.setState({ composer: next }),
    onRunCommand: (text) => { void sendAgentMessage(text); },
    onAttachFile: attachFile, onAttachGitDiff: attachGitDiff, onAttachTerminal: attachTerminal,
    agentLayout: true, nativeCommands, history: agentPromptHistory, plainEnter: browserOnly,
  });
  const discoverCommands = input.editing && /^\/\S*$/.test(composer) && !catalog && !isRunning && workMode !== "race"
    && !!root && !!lead && ["codex", "claude"].includes(lead.id) && resolveAccessMode(lead, permissionMode, true) !== "isolated";
  useEffect(() => {
    if (!discoverCommands) return;
    const timer = window.setTimeout(() => {
      // Discovery sends no draft. Explicit /commands exposes any provider errors.
      void refreshCliCatalog().catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [discoverCommands, root, lead?.id, refreshCliCatalog]);

  const budget = useMemo(
    () => estimateContextBudget({ contextPaths, contextSizes, attachments, selection, projectRules, includeProjectRules }),
    [attachments, contextPaths, contextSizes, includeProjectRules, projectRules, selection],
  );

  const hasSendableAttachments = contextPaths.length > 0
    || attachments.length > 0
    || mediaAttachments.length > 0
    || fileAttachments.length > 0
    || Boolean(selection);
  const trimmedComposer = composer.trim();
  const isSlashDraft = Boolean(parseSlashInvocation(trimmedComposer));
  const incompleteRace = workMode === "race" && (raceContenders.length < 2 || raceContenders.length < raceProviderIds.length
    || raceContenders.some((p) => !raceModelAvailable(p, raceModels[p.id])));
  const hasProviderToSend = workMode === "race" ? !incompleteRace : Boolean(lead);
  const canQueue = !!runningRun && !submitting && !choosing && !!lead && !!bridge && workMode !== "race"
    && !queue?.paused && !queue?.sending && !isSlashDraft;
  const steering = useSteering(
    !submitting && !choosing && workMode !== "race" ? runningRun : undefined, bridge, composer,
    hasSendableAttachments || !!template, () => {
      store.setState({ composer: "", error: "" });
      input.resetHistory();
      inputRef.current?.focus();
    }, core.reportError,
  );
  const queueReady = !steering.busy && canQueue && Boolean(trimmedComposer || hasSendableAttachments);
  const canSend = Boolean(
    isSlashDraft
    || ((trimmedComposer || hasSendableAttachments) && bridge && !choosing && !isRunning && hasProviderToSend),
  );

  const executionProviders = workMode === "race" ? raceContenders : lead ? [lead] : [];
  const permissions = executionProviders.map((provider) => resolveAccessMode(provider, permissionMode, Boolean(workspace)));
  const effectiveLeadModel = resolveModel(lead, lead?.id === leadProviderId ? leadModel : undefined);
  const displayLeadModel = effectiveLeadModel ?? lead?.defaultModel ?? lead?.models?.[0];
  const leadSupportedEfforts = useMemo(
    () => resolveSupportedEfforts(lead, displayLeadModel),
    [lead, displayLeadModel],
  );
  const activeLeadEffort = leadEffort && leadSupportedEfforts.includes(leadEffort) ? leadEffort : undefined;
  function chooseModel(providerId: string, model?: string) {
    const provider = availableStructured.find(({ id }) => id === providerId);
    if (!provider) return;
    const supportsEffort = resolveSupportedEfforts(provider, model ?? provider.defaultModel ?? provider.models?.[0]);
    const effort = providerId === lead?.id && activeLeadEffort && supportsEffort.includes(activeLeadEffort)
      ? activeLeadEffort : undefined;
    setLeadProvider(providerId, model, effort);
  }

  const selectedMode = WORK_MODES.find((mode) => mode.id === workMode)!;
  const selectedEffortLabel = activeLeadEffort ? EFFORT_META[activeLeadEffort].label : "Авто";
  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = event.clipboardData?.items;
    const files: File[] = [];
    if (items) {
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (!files.length && event.clipboardData?.files?.length) {
      files.push(...Array.from(event.clipboardData.files));
    }
    if (files.length > 0) {
      event.preventDefault();
      void attachBrowserFiles(files, { fromClipboard: true });
    }
  }

  function handleDragEnter(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragActive) setDragActive(true);
  }

  function handleDragLeave(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) {
      void attachBrowserFiles(files);
    }
  }

  const sendTitle = incompleteRace ? "Выберите от двух до четырёх доступных моделей"
    : unavailableLeadName ? "Выбранный провайдер недоступен"
    : availableStructured.length === 0
    ? "Нет подключённых провайдеров — откройте настройки"
    : canSend ? "Отправить" : "Введите сообщение";

  return (
    <div className="unified-composer-wrap">
      <div className="unified-composer-inner">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length > 0) void attachBrowserFiles(files);
          }}
        />

        {connectionError && (
          <Alert color="red" variant="light" className="workbench-alert" py={6} px={10} mb={8} radius="md">
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Text size="xs" c="var(--uya-danger)">{connectionError}</Text>
              <Button size="compact-xs" variant="subtle" color="gray" style={{ flexShrink: 0 }} onClick={retryConnection}>
                Повторить
              </Button>
            </Group>
          </Alert>
        )}

        {error && (
          <Alert
            color="red"
            variant="light"
            className="workbench-alert"
            py={6}
            px={10}
            mb={8}
            radius="md"
            withCloseButton
            closeButtonLabel="Закрыть ошибку"
            onClose={() => core.reportError("")}
          >
            <Text size="xs" c="var(--uya-danger)">{error}</Text>
          </Alert>
        )}

        {bridge && unavailableLeadName && (
          <Alert role="status" color="yellow" variant="light" py={6} px={10} mb={8} radius="md">
            <Group justify="space-between" gap="xs">
              <Text size="xs" style={{ overflowWrap: "anywhere" }}>Провайдер «{unavailableLeadName}» недоступен для чата.</Text>
              <Button size="compact-xs" variant="subtle" color="gray" onClick={openProviders}>
                Открыть подключения
              </Button>
            </Group>
          </Alert>
        )}

        {bridge && providersReady && !unavailableLeadName && (availableStructured.length === 0 || incompleteRace) && (
          <div className="composer-setup">
            <div>
              <strong>{incompleteRace ? "Для сравнения нужны 2–4 модели" : "Подключите первую модель"}</strong>
              <p>{incompleteRace && availableStructured.length > 1
                ? "Часть выбранных моделей недоступна. Уточните состав перед отправкой."
                : "Выберите установленный CLI или запустите локальный сервер с моделью."}</p>
            </div>
            <Button size="xs" variant="default" leftSection={<PlugsConnected size={15} />}
              onClick={availableStructured.length > 1 ? openRaceModal : openProviders}>
              {availableStructured.length > 1 ? "Выбрать модели" : "Открыть подключения"}
            </Button>
          </div>
        )}

        {queue && <section className="follow-ups" aria-label="Очередь сообщений">
          <header aria-live="polite">
            <ListPlus size={15} />
            {queue.paused ? "Очередь на паузе · " + queue.paused : queue.sending ? "Отправляю…" : "После успешного ответа"}
          </header>
          {queue.items.map(({ id, draft }, index) => (
            <div key={id}>
              <span>{index + 1}.</span>
              <span title={draft.composer}>{draft.composer.trim() || "Вложения"}</span>
              {attachmentCount(draft) > 0 && <small><Paperclip size={12} /> {attachmentCount(draft)}</small>}
              <ActionIcon size={25} disabled={queue.sending} color="gray" variant="subtle"
                aria-label={`Вернуть сообщение ${index + 1} в поле ввода`} title="Вернуть в поле ввода"
                onClick={() => { followUps.take(id, true); inputRef.current?.focus(); }}>
                <PencilSimple size={14} />
              </ActionIcon>
              <ActionIcon size={25} disabled={queue.sending} color="gray" variant="subtle"
                aria-label={`Убрать сообщение ${index + 1} из очереди`} title="Убрать из очереди"
                onClick={() => followUps.take(id, false)}>
                <X size={14} />
              </ActionIcon>
            </div>
          ))}
        </section>}

        {dockedStatus && (
          <div className="composer-docked-status">
            {waiting ? <button type="button" className="approval-jump" title="Перейти к запросу" onClick={() => {
              const card = document.querySelector<HTMLElement>(`.uya-approval[data-request="${CSS.escape(waiting.requestId)}"]`);
              card?.scrollIntoView({ block: "nearest" });
              card?.querySelector<HTMLElement>("input, textarea, pre, button")?.focus({ preventScroll: true });
            }}><ShieldCheck size={15} weight="duotone" />{dockedStatus.title}</button> : <>
              <span className="mini-dot running" aria-hidden="true" />
              <strong role="status" className="composer-run-title">{dockedStatus.title}</strong>
            </>}
            {dockedStatus.detail && <Text size="xs" c="dimmed" truncate="end">{dockedStatus.detail}</Text>}
            <time>{formatElapsedClock(nowTick - dockedStatus.startedAt)}</time>
            {steering.available && <button type="button" className="queue-add steer-now" disabled={!steering.ready}
              title={steering.title} onClick={() => void steering.send()}>{steering.label}</button>}
            {queueReady && <button className="queue-add" type="button" title="В очередь после успешного ответа (Enter)"
              onClick={() => { followUps.enqueue(); inputRef.current?.focus(); }}><ListPlus size={15} />В очередь</button>}
          </div>
        )}

        <div className="unified-composer-shell">
          {input.suggestions}
          <form
            className={`unified-composer-card${dragActive ? " is-drag-over" : ""}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onSubmit={(event) => {
              event.preventDefault();
              if (steering.busy) return;
              if (browserOnly && !isSlashDraft) {
                if (trimmedComposer) startNewThread();
              } else if (queueReady) followUps.enqueue();
              else if (canSend) void sendAgentMessage();
              else if (isRunning && (trimmedComposer || hasSendableAttachments)) {
                core.reportError("Сейчас отправка недоступна. Текст и вложения остались в поле ввода.");
              }
            }}
          >
            {dragActive && (
              <div className="composer-drop-overlay" aria-hidden="true">
                <UploadSimple size={18} weight="bold" />
                <span>{browserOnly ? "Вставить текст из файлов" : "Отпустите файлы или изображения, чтобы прикрепить"}</span>
              </div>
            )}

            <MemoryIndicator isolated={permissions.length > 0 && permissions.every((mode) => mode === "isolated")} />
            <AttachmentStrip
              contextPaths={contextPaths}
              attachments={attachments}
              mediaAttachments={mediaAttachments}
              fileAttachments={fileAttachments}
              selection={selection}
              template={template}
              budget={budget}
              onRemoveContext={toggleContext}
              onRemoveAttachment={removeAttachment}
              onRemoveMedia={removeMediaAttachment}
              onRemoveFile={removeFileAttachment}
              onClearSelection={() => store.setState({ selection: null })}
              onClearTemplate={() => store.setState({ template: null })}
              onOpenFile={(path) => openFileInApp(path)}
            />

            <div className="growable-textarea unified-growable" data-replicated-value={composer}>
              <textarea
                {...input.bindings}
                onKeyDown={(event) => {
                  if (!steering.handleKey(event)) input.bindings.onKeyDown(event);
                }}
                id="prompt-input"
                rows={1}
                aria-label={browserOnly ? "Текст черновика" : "Задача для моделей"}
                onPaste={handlePaste}
                placeholder={browserOnly ? "Опишите задачу или выберите шаблон…" : workMode === "race"
                  ? "Задайте один вопрос нескольким моделям…" : steering.available && !steering.restart && canQueue
                  ? "Alt + Enter — направить сейчас, Enter — в очередь" : canQueue
                  ? steering.restart && steering.available ? "Уточнение прервёт ответ и запустит новый запрос. Enter — в очередь"
                    : "Следующее сообщение… Enter добавит его в очередь"
                  : "Опишите задачу, добавьте файлы или введите / для команд…"}
              />
            </div>

            {browserOnly ? <BrowserDraftBar /> : <div className="unified-composer-bar">
              <div className="composer-choices">
                <Menu position="top-start" width={300}>
                  <Menu.Target>
                    <HintTooltip side="top" label="Прикрепить файлы и контекст" shortcut="/attach">
                      <ActionIcon
                        size={30}
                        variant="subtle"
                        color="gray"
                        className="quiet-icon-btn"
                        aria-label="Прикрепить файлы или контекст"
                      >
                        <Plus size={18} weight="bold" />
                      </ActionIcon>
                    </HintTooltip>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Label>Файлы и вложения</Menu.Label>
                    <Menu.Item
                      leftSection={<Paperclip size={13} />}
                      rightSection={<Code fz="10px">/attach</Code>}
                      onClick={() => void attachNativeFiles()}
                    >
                      Прикрепить файлы и фото…
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<At size={13} />}
                      rightSection={<Code fz="10px">@</Code>}
                      disabled={!workspace}
                      onClick={input.insertMention}
                    >
                      Выбрать файл из проекта…
                    </Menu.Item>
                    <Menu.Item leftSection={<BookOpen size={14} />} onClick={openPromptLibrary}>Библиотека промптов</Menu.Item>
                    {workspace && <Menu.Item leftSection={<Kanban size={14} />} disabled={!trimmedComposer}
                      onClick={() => createTaskFromText(composer)}>Создать задачу из текста</Menu.Item>}

                    <Menu.Divider />
                    <Menu.Label>Контекст IDE</Menu.Label>
                    <Menu.Item
                      leftSection={<GitDiff size={13} />}
                      rightSection={<Code fz="10px">@git-diff</Code>}
                      disabled={!workspace}
                      onClick={() => void attachGitDiff(false)}
                    >
                      Текущие правки Git
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<GitDiff size={13} />}
                      rightSection={<Code fz="10px">@git-staged</Code>}
                      disabled={!workspace}
                      onClick={() => void attachGitDiff(true)}
                    >
                      Staged-правки Git
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<TerminalWindow size={13} />}
                      rightSection={<Code fz="10px">@terminal</Code>}
                      onClick={attachTerminal}
                    >
                      Вывод терминала
                    </Menu.Item>
                    {workspace && (
                      <>
                        <Menu.Divider />
                        <Menu.Item
                          leftSection={<TreeStructure size={13} />}
                          rightSection={includeWorkspaceMap ? <Check size={12} color="var(--uya-positive)" /> : undefined}
                          onClick={toggleWorkspaceMap}
                        >
                          Карта файлов проекта
                        </Menu.Item>
                      </>
                    )}
                    {projectRules.length > 0 && (
                      <Menu.Item
                        leftSection={<Scroll size={13} />}
                        rightSection={includeProjectRules ? <Check size={12} color="var(--uya-positive)" /> : undefined}
                        onClick={toggleProjectRules}
                      >
                        Правила {projectRules[0].path}
                      </Menu.Item>
                    )}
                  </Menu.Dropdown>
                </Menu>

                <Menu position="top-start" width={292} withinPortal>
                  <Menu.Target>
                    <HintTooltip side="top" label={selectedMode.description}>
                      <UnstyledButton
                        type="button"
                        className="composer-select-trigger mode-trigger"
                        aria-label="Режим работы"
                      >
                        <selectedMode.Icon size={14} aria-hidden="true" />
                        <span className="composer-trigger-label">{selectedMode.label}</span>
                        <CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />
                      </UnstyledButton>
                    </HintTooltip>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {WORK_MODES.map(({ id, label, Icon, description }) => (
                      <Menu.Item
                        key={id}
                        leftSection={<Icon size={17} weight="duotone" aria-hidden="true" />}
                        rightSection={workMode === id ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                        onClick={() => setWorkMode(id)}
                      >
                        <Text size="sm" fw={550}>{label}</Text>
                        <Text size="xs" c="dimmed">{description}</Text>
                      </Menu.Item>
                    ))}
                  </Menu.Dropdown>
                </Menu>

                {workMode !== "race" && availableStructured.length > 0 && (
                  <ComposerModelPicker
                    providers={availableStructured}
                    lead={lead}
                    unavailableLeadId={unavailableLeadId ?? undefined}
                    selectedModel={effectiveLeadModel}
                    displayModel={displayLeadModel}
                    onSelect={chooseModel}
                    onRefresh={core.refreshProviders}
                  />
                )}
                {workMode !== "race" && lead && leadSupportedEfforts.length > 0 && (
                  <Menu position="top-start" width={176} withinPortal>
                    <Menu.Target>
                      <HintTooltip side="top" label={lead.defaultEffort
                        ? `Глубина рассуждений · по умолчанию ${EFFORT_META[lead.defaultEffort].label.toLowerCase()}`
                        : "Глубина рассуждений"}>
                        <UnstyledButton
                          type="button"
                          data-agent-effort-trigger="true"
                          className="composer-select-trigger"
                          aria-label="Глубина рассуждений"
                        >
                          <span className="composer-trigger-label">{selectedEffortLabel}</span>
                          <CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />
                        </UnstyledButton>
                      </HintTooltip>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item
                        rightSection={!activeLeadEffort ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                        onClick={() => setLeadProvider(lead.id, effectiveLeadModel, undefined)}
                      >
                        Авто
                      </Menu.Item>
                      {leadSupportedEfforts.map((effort) => (
                        <Menu.Item
                          key={effort}
                          rightSection={activeLeadEffort === effort ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                          onClick={() => setLeadProvider(lead.id, effectiveLeadModel, effort as EffortLevel)}
                        >
                          {EFFORT_META[effort].label}
                        </Menu.Item>
                      ))}
                    </Menu.Dropdown>
                  </Menu>
                )}
                {workMode === "race" ? (
                  <HintTooltip side="top" label={raceContenders.map((p) => `${p.name} · ${raceModels[p.id] || "Авто"}`).join("\n") || "Выбрать модели"}>
                    <UnstyledButton className="composer-select-trigger matchup-trigger" type="button"
                      aria-label="Участники сравнения" onClick={openRaceModal}>
                      {raceContenders.map((p) => <ProviderIcon key={p.id} providerId={p.id} size={16} framed={false} />)}
                      {raceContenders.length < 2 && "Участники"}
                      <CaretDown size={11} />
                    </UnstyledButton>
                  </HintTooltip>
                ) : workMode === "team" && (
                  <HintTooltip side="top" label="Настроить команду моделей">
                    <ActionIcon
                      size={26}
                      variant="subtle"
                      color="gray"
                      className="quiet-icon-btn"
                      aria-label="Настроить команду"
                      onClick={openTeamModal}
                    >
                      <PlugsConnected size={16} />
                    </ActionIcon>
                  </HintTooltip>
                )}
              </div>

              <div className="composer-actions">
                <SessionTools lead={lead} runs={workMode === "race" ? activeRaceRuns : activeConvRuns}
                  compare={workMode === "race"} budget={budget} />
                <VoiceInput />
                <PermissionMenu />

                {isRunning ? (
                  <HintTooltip side="top" label="Остановить" shortcut={formatShortcut("cancel-run")}>
                    <ActionIcon
                      size={30}
                      radius="xl"
                      variant="light"
                      color="red"
                      aria-label="Остановить"
                      onClick={cancelActiveAgentRuns}
                    >
                      <Stop size={16} weight="fill" />
                    </ActionIcon>
                  </HintTooltip>
                ) : (
                  <HintTooltip side="top" label={sendTitle} shortcut={canSend ? "Enter" : undefined}>
                    <ActionIcon
                      type="submit"
                      size={30}
                      radius="xl"
                      variant="transparent"
                      color="ink"
                      className="composer-send-circle"
                      aria-label="Отправить"
                      disabled={!canSend}
                    >
                      <ArrowUp size={20} weight="bold" />
                    </ActionIcon>
                  </HintTooltip>
                )}
              </div>
            </div>}
          </form>
        </div>
      </div>
    </div>
  );
}
