import { useEffect, useMemo, useRef, useState } from "react";
import { MemoryIndicator } from "../studio/MemoryIndicator";
import { VoiceInput } from "../studio/VoiceInput";
import type { ClipboardEvent, DragEvent } from "react";
import {
  ActionIcon, Alert, Button, Code, Group, Menu, Paper, Stack, Text, UnstyledButton,
} from "@mantine/core";
import {
  ArrowUp, At, CaretDown, ChatCircle, Check, Eye, GitDiff, GitFork, ListPlus, Lock, Paperclip,
  PencilSimple, Play, PlugsConnected, Plus, Scroll, ShieldCheck, Stop, TerminalWindow, TreeStructure,
  UploadSimple, UsersThree, X,
} from "@phosphor-icons/react";
import type { EffortLevel, ExecutionMode, SynapseCallInfo } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { AGENT_ACCESS_META } from "./AccessModePicker";
import { AttachmentStrip } from "./AttachmentStrip";
import { ComposerModelPicker } from "./ComposerModelPicker";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { MentionMenu } from "./MentionMenu";
import { SessionLoadoutPopover } from "./SessionLoadoutPopover";
import { SlashMenu } from "./SlashMenu";
import { useMentionInput } from "../hooks/useMentionInput";
import { useSlashInput } from "../hooks/useSlashInput";
import { formatShortcut } from "../shortcuts";
import { parseSlashInvocation } from "../slashCommands";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, estimateContextBudget, isImeComposing, resolveAccessMode, resolveLeadProvider,
  resolveModel, resolveRaceProviders,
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

const SLASH_LISTBOX_ID = "unified-slash-listbox";
const MENTION_LISTBOX_ID = "unified-mention-listbox";

export function UnifiedComposer() {
  const {
    store, core, filePickerFallback, openProviders, sendAgentMessage, cancelActiveAgentRuns,
    retryConnection, toggleContext, attachFile, attachGitDiff, attachTerminal, removeAttachment,
    attachNativeFiles, attachBrowserFiles, attachDroppedPaths, removeMediaAttachment, removeFileAttachment,
    toggleProjectRules, toggleWorkspaceMap, setWorkMode, setPermissionMode,
    setLeadProvider, openTeamModal, openFileInApp,
    enqueuePrompt, removeQueuedPrompt, popLastQueuedPrompt, sendQueuedPromptNow, cycleAccessMode,
  } = useWorkbench();

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [cursor, setCursor] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const {
    bridge, workspace, providers, providersReady, composer, workMode, activeConversationId,
    leadProviderId, leadModel, leadEffort, raceProviderIds, permissionMode,
    permissionModeExplicit, contextPaths, contextSizes, attachments, mediaAttachments,
    fileAttachments, selection, projectRules, projectMemoryShared, includeProjectRules,
    includeWorkspaceMap, template, choosing, submitting, connectionError, error, details,
    paneRuns, raceRunIds, agentPromptHistory, promptQueue,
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
    permissionMode: state.permissionMode,
    permissionModeExplicit: state.permissionModeExplicit,
    contextPaths: state.contextPaths,
    contextSizes: state.contextSizes,
    attachments: state.attachments,
    mediaAttachments: state.mediaAttachments,
    fileAttachments: state.fileAttachments,
    selection: state.selection,
    projectRules: state.projectRules,
    projectMemoryShared: state.projectMemoryShared,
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
    agentPromptHistory: state.agentPromptHistory,
    promptQueue: state.promptQueue,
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
  const activeConvKey = conversationKey(root, activeConversationId);
  const activeConvRuns = useMemo(() => {
    const ids = paneRuns[activeConvKey] ?? [];
    return ids.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
  }, [paneRuns, activeConvKey, details]);
  const queuedPrompts = useMemo(
    () => (workMode === "race" ? [] : (promptQueue[activeConvKey] ?? [])),
    [workMode, promptQueue, activeConvKey],
  );

  const activeRaceRuns = useMemo(
    () => raceRunIds.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d)),
    [raceRunIds, details],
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

  const dockedStatus = useMemo(() => {
    if (!runningRun) return null;
    if (workMode === "race") {
      const running = activeRaceRuns.filter(({ run }) => run.status === "running");
      return {
        title: "Сравнение ответов",
        detail: running.map(({ run }) => run.providerName ?? run.providerId).join(" · "),
        startedAt: Math.min(...activeRaceRuns.map(({ run }) => run.startedAt)),
      };
    }

    const calls = new Map<string, SynapseCallInfo>();
    for (const event of runningRun.events) {
      if (event.type === "synapse_call") calls.set(event.call.id, event.call);
    }
    const activeCall = [...calls.values()].reverse().find((call) =>
      call.status === "running" && (call.kind === "consult" || call.kind === "red_team"),
    );
    const leadName = runningRun.run.providerName ?? runningRun.run.providerId;
    return {
      title: activeCall ? `${leadName} → ${activeCall.providerName ?? activeCall.target}` : `${leadName} работает`,
      detail: activeCall?.task,
      startedAt: runningRun.run.startedAt,
    };
  }, [runningRun, workMode, activeRaceRuns]);

  const slashInput = useSlashInput({
    value: composer,
    onChange: (next) => store.setState({ composer: next }),
    onRunCommand: (commandText) => { void sendAgentMessage(commandText); },
    onFocusInput: () => inputRef.current?.focus(),
    history: agentPromptHistory,
  });

  const mentionInput = useMentionInput({
    value: composer,
    cursor,
    root,
    rpc: bridge?.rpc,
    onChange: (next) => store.setState({ composer: next }),
    onAttachFile: attachFile,
    onAttachGitDiff: attachGitDiff,
    onAttachTerminal: attachTerminal,
    onFocusInput: () => inputRef.current?.focus(),
  });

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
  const hasProviderToSend = workMode === "race" ? availableStructured.length > 0 : Boolean(lead);
  const canSend = Boolean(
    isSlashDraft
    || ((trimmedComposer || hasSendableAttachments) && bridge && !choosing && !isRunning && hasProviderToSend),
  );
  const canEnqueue = Boolean(
    isRunning && workMode !== "race" && trimmedComposer && !isSlashDraft && bridge && !choosing && hasProviderToSend,
  );

  const requestedPerm = !workspace && !permissionModeExplicit ? "isolated" : permissionMode;
  const executionProviders = workMode === "race" ? raceContenders : lead ? [lead] : [];
  const permissions = executionProviders.map((provider) => resolveAccessMode(provider, requestedPerm, Boolean(workspace)));
  const mixedPermissions = new Set(permissions).size > 1;
  const effectivePerm = permissions[0] ?? requestedPerm;
  const permissionLabel = mixedPermissions ? "По моделям" : AGENT_ACCESS_META[effectivePerm].label;
  const permissionShortLabel = mixedPermissions ? "По моделям" : AGENT_ACCESS_META[effectivePerm].short;
  const permissionDescription = mixedPermissions
    ? executionProviders.map((provider, i) => `${provider.name} — ${AGENT_ACCESS_META[permissions[i]].label}`).join(", ")
    : AGENT_ACCESS_META[effectivePerm].desc;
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
  const permissionChoice = permissionModeExplicit ? requestedPerm : "auto";
  const accessChoices = [
    { value: "auto", label: permissionChoice === "auto" ? `Авто · ${permissionLabel}` : "Автоматически" },
    ...(["agent", "read-only", "isolated"] as const).map((mode) => ({
      value: mode,
      label: permissionChoice === mode && (mixedPermissions || effectivePerm !== mode)
        ? `${AGENT_ACCESS_META[mode].label} → ${permissionLabel}`
        : AGENT_ACCESS_META[mode].label,
    })),
  ] as const;
  const PermissionIcon = mixedPermissions ? ShieldCheck : effectivePerm === "agent" ? PencilSimple : effectivePerm === "read-only" ? Eye : Lock;

  const selectedEffortLabel = activeLeadEffort ? EFFORT_META[activeLeadEffort].short : "Авто";
  const selectedPermissionLabel = permissionShortLabel;
  const permissionTooltip = permissionChoice === "auto"
    ? `Авто · ${permissionLabel} — ${permissionDescription} (${formatShortcut("cycle-access-mode")} / Shift+Tab)`
    : `Фактический доступ: ${permissionLabel}. ${permissionDescription} (${formatShortcut("cycle-access-mode")} / Shift+Tab)`;
  const activeListboxId = slashInput.slashMatches.length > 0
    ? SLASH_LISTBOX_ID
    : mentionInput.mentionItems.length > 0
      ? MENTION_LISTBOX_ID
      : undefined;
  const activeDescendantId = slashInput.slashMatches.length > 0
    ? `${SLASH_LISTBOX_ID}-option-${slashInput.activeSlashIndex}`
    : mentionInput.mentionItems.length > 0
      ? `${MENTION_LISTBOX_ID}-option-${mentionInput.activeMentionIndex}`
      : undefined;

  function triggerWorkspaceMention() {
    const el = inputRef.current;
    const current = store.getState().composer;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? start;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const prefix = before && !/\s$/.test(before) ? `${before} @` : `${before}@`;
    const next = `${prefix}${after}`;
    store.setState({ composer: next });
    setCursor(prefix.length);
    requestAnimationFrame(() => {
      if (!inputRef.current) return;
      inputRef.current.focus();
      inputRef.current.setSelectionRange(prefix.length, prefix.length);
    });
  }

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

  const sendTitle = unavailableLeadName ? "Выбранный провайдер недоступен"
    : availableStructured.length === 0
    ? "Нет подключённых провайдеров — откройте настройки"
    : `Отправить (${formatShortcut("send")})`;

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

        {bridge && providersReady && !unavailableLeadName && availableStructured.length === 0 && (
          <div className="composer-setup">
            <div>
              <strong>Подключите инструмент для чата</strong>
              <p>Выберите установленный CLI или запустите локальный сервер с моделью.</p>
            </div>
            <Button size="xs" variant="default" leftSection={<PlugsConnected size={15} />} onClick={openProviders}>
              Открыть подключения
            </Button>
          </div>
        )}

        {dockedStatus && (
          <div className="composer-docked-status">
            <span className="mini-dot running" aria-hidden="true" />
            <Text size="xs" c="var(--uya-text-primary)" truncate="end">{dockedStatus.title}</Text>
            {dockedStatus.detail && <Text size="xs" c="dimmed" truncate="end">{dockedStatus.detail}</Text>}
            <time>{formatElapsedClock(nowTick - dockedStatus.startedAt)}</time>
          </div>
        )}

        {queuedPrompts.length > 0 && (
          <Paper
            className="prompt-queue-strip"
            withBorder
            radius="md"
            px={10}
            py={7}
            mb={8}
            aria-label={`Очередь сообщений (${queuedPrompts.length})`}
          >
            <Group className="prompt-queue-header" justify="space-between" gap={8} mb={5} wrap="nowrap">
              <Group gap={6} wrap="nowrap">
                <ListPlus size={13} color="var(--uya-accent-text)" aria-hidden="true" />
                <Text size="xs" fw={600} c="var(--uya-text-secondary)">
                  Очередь ({queuedPrompts.length})
                </Text>
              </Group>
              {!composer.trim() && (
                <Text size="xs" c="dimmed">
                  ↑ вернуть последнее в поле ввода
                </Text>
              )}
            </Group>
            <Stack className="prompt-queue-list" gap={4}>
              {queuedPrompts.map((item, idx) => (
                <Group
                  key={item.id}
                  className="prompt-queue-item"
                  justify="space-between"
                  gap={6}
                  wrap="nowrap"
                  px={8}
                  py={4}
                >
                  <Group gap={6} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
                    <Text size="xs" c="dimmed" ff="monospace" style={{ flexShrink: 0 }}>
                      {idx + 1}.
                    </Text>
                    <Text
                      className="prompt-queue-text"
                      size="xs"
                      c="var(--uya-text-primary)"
                      truncate="end"
                      title={item.text}
                      style={{ flex: 1, minWidth: 0 }}
                    >
                      {item.text}
                    </Text>
                  </Group>
                  <Group className="prompt-queue-actions" gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<Play size={10} weight="fill" aria-hidden="true" />}
                      aria-label={`Отправить сейчас: ${item.text.slice(0, 40)}`}
                      title="Остановить текущий ответ и отправить сейчас"
                      onClick={() => void sendQueuedPromptNow(item.id)}
                    >
                      Сейчас
                    </Button>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      aria-label={`Править сообщение из очереди: ${item.text.slice(0, 40)}`}
                      title="Загрузить в поле ввода для правки"
                      onClick={() => {
                        const existingDraft = store.getState().composer.trim();
                        removeQueuedPrompt(item.id);
                        if (existingDraft) enqueuePrompt(existingDraft);
                        store.setState({ composer: item.text });
                        requestAnimationFrame(() => {
                          const el = inputRef.current;
                          if (!el) return;
                          el.focus();
                          el.setSelectionRange(item.text.length, item.text.length);
                        });
                      }}
                    >
                      Править
                    </Button>
                    <ActionIcon
                      size={24}
                      variant="subtle"
                      color="gray"
                      aria-label={`Удалить из очереди: ${item.text.slice(0, 40)}`}
                      title="Удалить из очереди"
                      onClick={() => removeQueuedPrompt(item.id)}
                    >
                      <X size={12} aria-hidden="true" />
                    </ActionIcon>
                  </Group>
                </Group>
              ))}
            </Stack>
          </Paper>
        )}

        <div className="unified-composer-shell">
          <SlashMenu
            commands={slashInput.slashMatches}
            selectedIndex={slashInput.activeSlashIndex}
            onSelect={slashInput.applySlashCommand}
            listboxId={SLASH_LISTBOX_ID}
          />
          {!slashInput.slashMatches.length && (
            <MentionMenu
              items={mentionInput.mentionItems}
              selectedIndex={mentionInput.activeMentionIndex}
              onSelect={mentionInput.applyMention}
              listboxId={MENTION_LISTBOX_ID}
            />
          )}

          <form
            className={`unified-composer-card${dragActive ? " is-drag-over" : ""}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) void sendAgentMessage();
              else if (canEnqueue) enqueuePrompt();
            }}
          >
            {dragActive && (
              <div className="composer-drop-overlay" aria-hidden="true">
                <UploadSimple size={18} weight="bold" />
                <span>Отпустите файлы или изображения, чтобы прикрепить</span>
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
                ref={inputRef}
                id="prompt-input"
                rows={1}
                aria-label="Задача для моделей"
                role={activeListboxId ? "combobox" : undefined}
                aria-expanded={activeListboxId ? true : undefined}
                aria-autocomplete={activeListboxId ? "list" : undefined}
                aria-controls={activeListboxId}
                aria-activedescendant={activeDescendantId}
                value={composer}
                onPaste={handlePaste}
                onChange={(event) => {
                  setCursor(event.target.selectionStart ?? event.target.value.length);
                  slashInput.handleChange(event.target.value);
                }}
                onClick={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
                onKeyUp={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
                onKeyDown={(event) => {
                  if (mentionInput.handleMentionKeyDown(event)) return;
                  if (!isImeComposing(event) && !slashInput.slashMatches.length && !mentionInput.mentionItems.length) {
                    if (
                      event.key === "Tab"
                      && event.shiftKey
                      && !event.metaKey
                      && !event.ctrlKey
                      && !event.altKey
                      && (!composer || (event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0))
                    ) {
                      event.preventDefault();
                      cycleAccessMode();
                      return;
                    }
                    if (
                      event.key === "ArrowUp"
                      && !composer.trim()
                      && queuedPrompts.length > 0
                      && !event.shiftKey
                      && !event.metaKey
                      && !event.ctrlKey
                      && !event.altKey
                    ) {
                      event.preventDefault();
                      const popped = popLastQueuedPrompt();
                      if (popped) {
                        store.setState({ composer: popped.text });
                        requestAnimationFrame(() => {
                          const el = inputRef.current;
                          if (!el) return;
                          el.focus();
                          el.setSelectionRange(popped.text.length, popped.text.length);
                        });
                      }
                      return;
                    }
                  }
                  slashInput.handleKeyDown(event);
                }}
                placeholder={
                  workMode === "race"
                    ? "Задайте один вопрос нескольким моделям…"
                    : isRunning
                      ? "Добавить следующее сообщение в очередь…"
                      : "Опишите задачу…"
                }
              />
            </div>

            <div className="unified-composer-bar">
              <div className="composer-choices">
                <Menu position="top-start" width={300}>
                  <Menu.Target>
                    <ActionIcon
                      size={28}
                      variant="subtle"
                      color="gray"
                      className="quiet-icon-btn"
                      aria-label="Прикрепить файлы или контекст"
                      title="Прикрепить файлы, изображения, diff или терминал"
                    >
                      <Plus size={18} />
                    </ActionIcon>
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
                      onClick={triggerWorkspaceMention}
                    >
                      Выбрать файл из проекта…
                    </Menu.Item>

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
                      Индексированные правки Git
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
                    {(projectRules.length > 0 || (Boolean(workspace) && projectMemoryShared)) && (
                      <Menu.Item
                        leftSection={<Scroll size={13} />}
                        rightSection={includeProjectRules ? <Check size={12} color="var(--uya-positive)" /> : undefined}
                        onClick={toggleProjectRules}
                      >
                        {projectRules.length > 0 ? `Правила ${projectRules[0].path}` : "Правила и память проекта"}
                      </Menu.Item>
                    )}
                  </Menu.Dropdown>
                </Menu>

                <Menu position="top-start" width={236} withinPortal>
                  <Menu.Target>
                    <UnstyledButton
                      type="button"
                      className="composer-select-trigger"
                      aria-label="Режим работы"
                      title={selectedMode.description}
                    >
                      <selectedMode.Icon size={14} aria-hidden="true" />
                      <span className="composer-trigger-label">{selectedMode.label}</span>
                      <CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />
                    </UnstyledButton>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {WORK_MODES.map(({ id, label, Icon, description }) => (
                      <Menu.Item
                        key={id}
                        leftSection={<Icon size={14} aria-hidden="true" />}
                        rightSection={workMode === id ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                        title={description}
                        onClick={() => setWorkMode(id)}
                      >
                        {label}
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
                      <UnstyledButton
                        type="button"
                        data-agent-effort-trigger="true"
                        className="composer-select-trigger"
                        aria-label="Глубина рассуждений"
                        title={lead.defaultEffort
                          ? `Глубина рассуждений. По умолчанию: ${EFFORT_META[lead.defaultEffort].label.toLowerCase()}`
                          : "Глубина рассуждений"}
                      >
                        <span className="composer-trigger-label">{selectedEffortLabel}</span>
                        <CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />
                      </UnstyledButton>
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
                {workMode !== "single" && (
                  <ActionIcon
                    size={28}
                    variant="subtle"
                    color="gray"
                    className="quiet-icon-btn"
                    aria-label="Настроить команду"
                    title="Настроить команду моделей"
                    onClick={openTeamModal}
                  >
                    <UsersThree size={15} />
                  </ActionIcon>
                )}
              </div>

              <div className="composer-actions">
                <SessionLoadoutPopover
                  lead={lead}
                  displayModel={displayLeadModel}
                  activeEffort={activeLeadEffort}
                  permissionLabel={permissionShortLabel}
                  activeConvRuns={activeConvRuns}
                  budget={budget}
                />
                <VoiceInput />
                <Menu position="top-end" width={236} withinPortal>
                  <Menu.Target>
                    <UnstyledButton
                      type="button"
                      data-agent-perm-trigger="true"
                      className="composer-select-trigger"
                      aria-label="Разрешённый доступ"
                      title={permissionTooltip}
                    >
                      <PermissionIcon size={13} aria-hidden="true" />
                      <span className="composer-trigger-label">{selectedPermissionLabel}</span>
                      <CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />
                    </UnstyledButton>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {accessChoices.map((choice) => (
                      <Menu.Item
                        key={choice.value}
                        rightSection={permissionChoice === choice.value ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                        onClick={() => setPermissionMode(choice.value === "auto" ? undefined : choice.value as ExecutionMode)}
                      >
                        {choice.label}
                      </Menu.Item>
                    ))}
                  </Menu.Dropdown>
                </Menu>

                {isRunning ? (
                  <>
                    {workMode !== "race" && canEnqueue && (
                      <Button
                        type="submit"
                        size="compact-xs"
                        variant="default"
                        className="prompt-queue-submit-btn"
                        leftSection={<ListPlus size={13} aria-hidden="true" />}
                        title="Добавить в очередь (Enter)"
                      >
                        В очередь
                      </Button>
                    )}
                    <ActionIcon
                      size={30}
                      radius="xl"
                      variant="filled"
                      color="ink"
                      className="composer-send-circle"
                      aria-label="Остановить"
                      title={`Остановить (${formatShortcut("cancel-run")})`}
                      onClick={cancelActiveAgentRuns}
                    >
                      <Stop size={11} weight="fill" />
                    </ActionIcon>
                  </>
                ) : (
                  <ActionIcon
                    type="submit"
                    size={30}
                    radius="xl"
                    variant="filled"
                    color="ink"
                    className="composer-send-circle"
                    aria-label="Отправить"
                    title={sendTitle}
                    disabled={!canSend}
                  >
                    <ArrowUp size={16} weight="bold" />
                  </ActionIcon>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
