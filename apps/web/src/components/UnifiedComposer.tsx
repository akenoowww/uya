import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";
import {
  ActionIcon, Alert, Button, Code, Group, Menu, Popover, Stack, Text, UnstyledButton,
} from "@mantine/core";
import {
  ArrowUp, At, CaretDown, ChatCircle, Check, CheckCircle, DotsThree, Eye, Folder, FolderOpen,
  GitDiff, Laptop, Lightning, Lock, Paperclip, Plus, Scroll, Stop, TerminalWindow, TreeStructure,
  UploadSimple, UsersThree,
} from "@phosphor-icons/react";
import type { EffortLevel, ExecutionMode } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { AttachmentStrip } from "./AttachmentStrip";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { MentionMenu } from "./MentionMenu";
import { ProviderIcon } from "./ProviderIcon";
import { SlashMenu } from "./SlashMenu";
import { useMentionInput } from "../hooks/useMentionInput";
import { useSlashInput } from "../hooks/useSlashInput";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, estimateContextBudget, formatDurationCompact, resolveLeadProvider, resolveModel,
  resolveRaceProviders, resolveTeamProviders, shortModelName, workspaceLabel,
} from "../workbenchStore";
import type { WorkMode } from "../workbenchStore";

function formatElapsedClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

const PERM_LABELS: Record<ExecutionMode, { label: string; desc: string }> = {
  agent: { label: "Авто", desc: "Полный режим: твои MCP, браузер, навыки и правки (чекпоинт в проекте)" },
  "read-only": { label: "Только чтение", desc: "Чтение, поиск и пользовательские MCP без правки файлов" },
  isolated: { label: "Изолированно", desc: "Строгая песочница без MCP, конфигов и запуска команд" },
};

const SLASH_LISTBOX_ID = "unified-slash-listbox";
const MENTION_LISTBOX_ID = "unified-mention-listbox";

export function UnifiedComposer() {
  const {
    store, core, filePickerFallback, pickProject, closeProject, sendAgentMessage, cancelActiveAgentRuns,
    retryConnection, toggleContext, attachFile, attachGitDiff, attachTerminal, removeAttachment,
    attachNativeFiles, attachBrowserFiles, attachDroppedPaths, removeMediaAttachment, removeFileAttachment,
    toggleProjectRules, toggleWorkspaceMap, setWorkMode, setPermissionMode,
    setLeadProvider, openTeamModal, openFileInApp,
  } = useWorkbench();

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [cursor, setCursor] = useState(0);
  const [modeOpen, setModeOpen] = useState(false);
  const [modelEffortOpen, setModelEffortOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const {
    bridge, workspace, recentWorkspaces, providers, composer, workMode, activeConversationId,
    leadProviderId, leadModel, leadEffort, teamProviderIds, raceProviderIds, permissionMode,
    permissionModeExplicit, contextPaths, contextSizes, attachments, mediaAttachments,
    fileAttachments, selection, projectRules, includeProjectRules, includeWorkspaceMap, template,
    choosing, submitting, connectionError, error, details, paneRuns, raceRunIds, agentPromptHistory,
  } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    providers: state.providers,
    composer: state.composer,
    workMode: state.workMode,
    activeConversationId: state.activeConversationId,
    leadProviderId: state.leadProviderId,
    leadModel: state.leadModel,
    leadEffort: state.leadEffort,
    teamProviderIds: state.teamProviderIds,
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
  const team = useMemo(() => resolveTeamProviders(providers, teamProviderIds), [providers, teamProviderIds]);
  const raceContenders = useMemo(() => resolveRaceProviders(providers, raceProviderIds), [providers, raceProviderIds]);
  const availableStructured = useMemo(() => providers.filter((p) => p.available && p.structured), [providers]);

  const root = workspace?.path ?? null;
  const activeConvRuns = useMemo(() => {
    const ids = paneRuns[conversationKey(root, activeConversationId)] ?? [];
    return ids.map((id) => details[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
  }, [paneRuns, root, activeConversationId, details]);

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

  // Live docked status strip (Codex pattern above composer)
  const dockedStatus = useMemo(() => {
    if (workMode === "race" && activeRaceRuns.length > 0) {
      const runningCount = activeRaceRuns.filter((d) => d.run.status === "running").length;
      if (runningCount > 0) {
        const started = Math.min(...activeRaceRuns.map((d) => d.run.startedAt));
        return {
          running: true,
          title: `Идёт сравнение (${runningCount} из ${activeRaceRuns.length})`,
          detail: activeRaceRuns.map((d) => d.run.providerName ?? d.run.providerId).join(" vs "),
          time: formatElapsedClock(nowTick - started),
        };
      }
      return null;
    }

    const latest = activeConvRuns.at(-1);
    if (!latest) return null;
    const synapseCalls = latest.events.flatMap((e) => (
      e.type === "synapse_call" && (e.call.kind === "consult" || e.call.kind === "red_team")
        ? [e.call]
        : []
    ));
    const activeCall = [...synapseCalls].reverse().find((c) => c.status === "running");
    const uniqueCallCount = new Set(synapseCalls.map((c) => c.id)).size;

    if (latest.run.status === "running") {
      const leadLabel = latest.run.providerName ?? latest.run.providerId;
      return {
        running: true,
        title: activeCall
          ? `${leadLabel} → ${activeCall.providerName ?? activeCall.target}`
          : `${leadLabel} работает над задачей`,
        detail: activeCall?.task ?? (workMode === "team" ? `Команда: ${team.map((t) => t.name).join(" · ")}` : "Анализ и выполнение"),
        time: formatElapsedClock(nowTick - latest.run.startedAt),
      };
    }

    if (uniqueCallCount > 0 && latest.run.finishedAt) {
      const peers = [...new Set(synapseCalls.map((c) => c.providerName ?? c.target))].slice(0, 3);
      return {
        running: false,
        title: "Команда завершила задачу",
        detail: `${latest.run.providerName ?? latest.run.providerId} ⇄ ${peers.join(" · ")}`,
        time: formatDurationCompact(latest.run.finishedAt - latest.run.startedAt),
      };
    }
    return null;
  }, [workMode, activeRaceRuns, activeConvRuns, nowTick, team]);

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
  const isSlashDraft = trimmedComposer.startsWith("/");
  const canSend = Boolean(
    isSlashDraft
    || ((trimmedComposer || hasSendableAttachments) && bridge && !choosing && !isRunning && availableStructured.length > 0),
  );

  const effectivePerm: ExecutionMode = !workspace && !permissionModeExplicit ? "isolated" : permissionMode;
  const effectiveLeadModel = resolveModel(lead, lead?.id === leadProviderId ? leadModel : undefined);
  const displayLeadModel = effectiveLeadModel ?? lead?.defaultModel ?? lead?.models?.[0];
  const leadSupportedEfforts = useMemo(
    () => resolveSupportedEfforts(lead, displayLeadModel),
    [lead, displayLeadModel],
  );
  const activeLeadEffort = leadEffort && leadSupportedEfforts.includes(leadEffort) ? leadEffort : undefined;
  const leadModels = lead?.models ?? [];

  const modeChipLabel = workMode === "team"
    ? (lead ? `Команда · ${lead.name}` : "Команда")
    : workMode === "race"
      ? `Сравнить · ${raceContenders.length} модели`
      : (lead ? lead.name : "Выбрать модель");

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

  const sendTitle = availableStructured.length === 0
    ? "Нет подключённых провайдеров — откройте настройки"
    : "Отправить (↵)";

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

        {dockedStatus ? (
          <div className="composer-docked-status">
            <Group gap={8} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
              <span className={`mini-dot ${dockedStatus.running ? "running" : "online"}`} />
              <Text size="xs" fw={500} c="var(--uya-text-primary)" truncate="end" style={{ flexShrink: 0, maxWidth: "50%" }}>
                {dockedStatus.title}
              </Text>
              <Text size="xs" c="dimmed" truncate="end" style={{ minWidth: 0 }}>
                {dockedStatus.detail}
              </Text>
            </Group>
            <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
              <Text size="xs" c="dimmed" ff="monospace">{dockedStatus.time}</Text>
              {dockedStatus.running && (
                <UnstyledButton className="docked-stop-btn" onClick={cancelActiveAgentRuns} title="Остановить (⌘.)">
                  <Stop size={11} weight="fill" />
                </UnstyledButton>
              )}
            </Group>
          </div>
        ) : (
          <div className="composer-docked-shelf">
            <Group gap={12} wrap="nowrap" style={{ minWidth: 0 }}>
              <UnstyledButton className="shelf-item" onClick={openTeamModal} title="Настроить команду моделей">
                <Group gap={6} wrap="nowrap">
                  <Laptop size={13} color="var(--uya-text-muted)" />
                  <Text size="xs" c="dimmed">
                    {team.length > 0 ? `Команда · ${team.length}` : "Локально"}
                  </Text>
                </Group>
              </UnstyledButton>

              <Menu position="top-start" width={260}>
                <Menu.Target>
                  <UnstyledButton className="shelf-item" title={workspace?.path ?? "Общий чат без папки"}>
                    <Group gap={6} wrap="nowrap">
                      {workspace ? <Folder size={13} color="var(--uya-text-muted)" /> : <ChatCircle size={13} color="var(--uya-text-muted)" />}
                      <Text size="xs" c="dimmed" truncate="end" maw={180}>
                        {workspace?.name ?? "Без проекта"}
                      </Text>
                    </Group>
                  </UnstyledButton>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<ChatCircle size={13} />}
                    rightSection={!workspace ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                    onClick={() => void closeProject()}
                  >
                    Без проекта
                  </Menu.Item>
                  <Menu.Item leftSection={<FolderOpen size={13} />} onClick={() => void pickProject()}>
                    Открыть папку…
                  </Menu.Item>
                  {recentWorkspaces.length > 0 && (
                    <>
                      <Menu.Divider />
                      <Menu.Label>Недавние проекты</Menu.Label>
                      {recentWorkspaces.slice(0, 6).map((path) => (
                        <Menu.Item
                          key={path}
                          leftSection={<FolderOpen size={12} />}
                          rightSection={workspace?.path === path ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                          onClick={() => void pickProject(false, path)}
                          title={path}
                        >
                          <Text size="xs" truncate="end">{workspaceLabel(path)}</Text>
                        </Menu.Item>
                      ))}
                    </>
                  )}
                </Menu.Dropdown>
              </Menu>

              <UnstyledButton className="shelf-item" onClick={openTeamModal} aria-label="Настройки команды" title="Настройки команды">
                <DotsThree size={15} weight="bold" color="var(--uya-text-subtle)" />
              </UnstyledButton>
            </Group>
          </div>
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
            }}
          >
            {dragActive && (
              <div className="composer-drop-overlay" aria-hidden="true">
                <UploadSimple size={18} weight="bold" />
                <span>Отпустите файлы или изображения, чтобы прикрепить</span>
              </div>
            )}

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
                rows={2}
                aria-label="Задача для моделей"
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
                  slashInput.handleKeyDown(event);
                }}
                placeholder={
                  workMode === "race"
                    ? `Сравнить ${raceContenders.length} модели параллельно…`
                    : workMode === "team"
                      ? "Поручите что угодно"
                      : `Напишите ${lead?.name ?? "модели"}…`
                }
              />
            </div>

            <div className="unified-composer-bar">
              <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
                <Menu position="top-start" width={300}>
                  <Menu.Target>
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color="gray"
                      className="quiet-icon-btn"
                      aria-label="Прикрепить файлы или контекст"
                      title="Прикрепить файлы, изображения, diff или терминал"
                    >
                      <Plus size={15} />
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

                <Popover opened={modeOpen} onChange={setModeOpen} position="top-start" width={290} shadow="lg" withinPortal>
                  <Popover.Target>
                    <UnstyledButton className="composer-chip" onClick={() => setModeOpen((v) => !v)}>
                      <Group gap={6} wrap="nowrap">
                        {workMode === "team" ? (
                          <span className="team-dots-cluster" aria-hidden="true">
                            {team.slice(0, 3).map((p) => (
                              <ProviderIcon key={p.id} providerId={p.id} size={13} framed={false} />
                            ))}
                          </span>
                        ) : lead ? (
                          <ProviderIcon providerId={lead.id} size={14} framed={false} />
                        ) : null}
                        <Text size="xs" fw={500} c="var(--uya-text-secondary)" truncate="end" maw={210}>
                          {modeChipLabel}
                        </Text>
                        <CaretDown size={10} weight="bold" color="var(--uya-text-subtle)" />
                      </Group>
                    </UnstyledButton>
                  </Popover.Target>
                  <Popover.Dropdown p={6}>
                    <Stack gap={2}>
                      {([
                        { id: "team" as WorkMode, title: "Команда (Оркестратор)", desc: "Лид распределяет шаги и зовёт ревью" },
                        { id: "race" as WorkMode, title: "Сравнить (Арена)", desc: "2–4 модели в разных ветках + Судья" },
                        { id: "single" as WorkMode, title: "Один чат", desc: "Прямой диалог 1-на-1 с моделью" },
                      ]).map((item) => (
                        <UnstyledButton
                          key={item.id}
                          className={`mode-popover-item${workMode === item.id ? " active" : ""}`}
                          onClick={() => {
                            setWorkMode(item.id);
                            setModeOpen(false);
                          }}
                        >
                          <Group justify="space-between" wrap="nowrap" gap={8}>
                            <div style={{ minWidth: 0 }}>
                              <Text size="xs" fw={550} c="var(--uya-text-secondary)">{item.title}</Text>
                              <Text size="11px" c="dimmed">{item.desc}</Text>
                            </div>
                            {workMode === item.id && <Check size={13} weight="bold" color="var(--uya-accent-text)" />}
                          </Group>
                        </UnstyledButton>
                      ))}

                      {availableStructured.length > 0 && (
                        <>
                          <div className="popover-divider" />
                          <Text size="10px" fw={600} c="dimmed" px={8} pt={3} pb={2} tt="uppercase">
                            {workMode === "single" ? "Модель" : "Оркестратор (Лид)"}
                          </Text>
                          {availableStructured.map((provider) => (
                            <UnstyledButton
                              key={provider.id}
                              className={`mode-popover-item compact${lead?.id === provider.id ? " active" : ""}`}
                              onClick={() => {
                                setLeadProvider(provider.id);
                                setModeOpen(false);
                              }}
                            >
                              <Group justify="space-between" wrap="nowrap" gap={6}>
                                <Group gap={7} wrap="nowrap">
                                  <ProviderIcon providerId={provider.id} size={13} framed={false} />
                                  <Text size="xs" c="var(--uya-text-secondary)">{provider.name}</Text>
                                </Group>
                                {lead?.id === provider.id && <Check size={12} weight="bold" color="var(--uya-accent-text)" />}
                              </Group>
                            </UnstyledButton>
                          ))}
                        </>
                      )}

                      <div className="popover-divider" />
                      <UnstyledButton
                        className="mode-popover-item compact"
                        onClick={() => {
                          setModeOpen(false);
                          openTeamModal();
                        }}
                      >
                        <Group gap={7} wrap="nowrap">
                          <UsersThree size={13} color="var(--uya-accent-text)" />
                          <Text size="xs" c="var(--uya-accent-text)">Настроить состав команды…</Text>
                        </Group>
                      </UnstyledButton>
                    </Stack>
                  </Popover.Dropdown>
                </Popover>
              </Group>

              <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
                {workMode !== "race" && lead && (leadModels.length > 0 || leadSupportedEfforts.length > 0) && (
                  <Popover
                    opened={modelEffortOpen}
                    onChange={setModelEffortOpen}
                    position="top-end"
                    width={260}
                    shadow="lg"
                    withinPortal
                  >
                    <Popover.Target>
                      <UnstyledButton
                        data-agent-model-trigger="true"
                        className="composer-chip"
                        onClick={() => setModelEffortOpen((v) => !v)}
                        title="Выбрать модель и усилие основного агента"
                      >
                        <Group gap={5} wrap="nowrap">
                          <Lightning size={12} weight={activeLeadEffort ? "fill" : "regular"} color={activeLeadEffort ? "var(--uya-text-primary)" : "var(--uya-text-muted)"} />
                          <Text size="xs" c="var(--uya-text-secondary)" truncate="end" maw={145}>
                            {displayLeadModel ? shortModelName(displayLeadModel) : lead.name}
                          </Text>
                          {leadSupportedEfforts.length > 0 && (
                            <Text size="xs" c={activeLeadEffort ? "var(--uya-accent-text)" : "dimmed"} fw={500}>
                              {activeLeadEffort
                                ? EFFORT_META[activeLeadEffort].short
                                : lead.defaultEffort ? EFFORT_META[lead.defaultEffort].short : "Авто"}
                            </Text>
                          )}
                          <CaretDown size={10} weight="bold" color="var(--uya-text-subtle)" />
                        </Group>
                      </UnstyledButton>
                    </Popover.Target>
                    <Popover.Dropdown p={8}>
                      <Stack gap={8}>
                        {leadSupportedEfforts.length > 0 && (
                          <div>
                            <Text size="xs" fw={500} c="dimmed" mb={6}>
                              Усилие основного агента
                            </Text>
                            <Group gap={4} wrap="wrap">
                              <Button
                                size="compact-xs"
                                radius="md"
                                variant={!activeLeadEffort ? "light" : "default"}
                                color={!activeLeadEffort ? "brand" : "gray"}
                                onClick={() => setLeadProvider(lead.id, lead.id === leadProviderId ? leadModel : undefined, undefined)}
                              >
                                Авто
                              </Button>
                              {leadSupportedEfforts.map((level: EffortLevel) => (
                                <Button
                                  key={level}
                                  size="compact-xs"
                                  radius="md"
                                  variant={activeLeadEffort === level ? "light" : "default"}
                                  color={activeLeadEffort === level ? "brand" : "gray"}
                                  onClick={() => setLeadProvider(lead.id, lead.id === leadProviderId ? leadModel : undefined, level)}
                                >
                                  {EFFORT_META[level].short}
                                </Button>
                              ))}
                            </Group>
                          </div>
                        )}

                        {leadModels.length > 0 && (
                          <div>
                            <Text size="xs" fw={500} c="dimmed" mb={4}>
                              Модель ({lead.name})
                            </Text>
                            <Stack gap={2} mah={180} style={{ overflowY: "auto" }}>
                              {lead.kind === "cli" && (
                                <UnstyledButton
                                  className={`mode-popover-item compact${!effectiveLeadModel ? " active" : ""}`}
                                  onClick={() => {
                                    setLeadProvider(lead.id, undefined, activeLeadEffort);
                                    setModelEffortOpen(false);
                                  }}
                                >
                                  <Group justify="space-between" wrap="nowrap">
                                    <Text size="xs" c="var(--uya-text-primary)" truncate="end">
                                      Авто{lead.defaultModel ? ` (${shortModelName(lead.defaultModel)})` : ""}
                                    </Text>
                                    {!effectiveLeadModel && <Check size={12} color="var(--uya-accent-text)" />}
                                  </Group>
                                </UnstyledButton>
                              )}
                              {leadModels.map((m) => (
                                <UnstyledButton
                                  key={m}
                                  className={`mode-popover-item compact${effectiveLeadModel === m ? " active" : ""}`}
                                  onClick={() => {
                                    setLeadProvider(lead.id, m, activeLeadEffort);
                                    setModelEffortOpen(false);
                                  }}
                                >
                                  <Group justify="space-between" wrap="nowrap">
                                    <Text size="xs" ff="monospace" c="var(--uya-text-primary)" truncate="end">{m}</Text>
                                    {effectiveLeadModel === m && <Check size={12} color="var(--uya-accent-text)" />}
                                  </Group>
                                </UnstyledButton>
                              ))}
                            </Stack>
                          </div>
                        )}
                      </Stack>
                    </Popover.Dropdown>
                  </Popover>
                )}

                <Menu position="top-end" width={260}>
                  <Menu.Target>
                    <UnstyledButton
                      data-agent-perm-trigger="true"
                      className="composer-chip muted"
                      title={PERM_LABELS[effectivePerm].desc}
                    >
                      <Group gap={5} wrap="nowrap">
                        {effectivePerm === "agent" ? (
                          <CheckCircle size={13} weight="regular" color="var(--uya-text-muted)" />
                        ) : effectivePerm === "read-only" ? (
                          <Eye size={13} weight="regular" color="var(--uya-text-muted)" />
                        ) : (
                          <Lock size={13} weight="regular" color="var(--uya-text-muted)" />
                        )}
                        <Text size="xs" c="dimmed">{PERM_LABELS[effectivePerm].label}</Text>
                        <CaretDown size={10} weight="bold" color="var(--uya-text-subtle)" />
                      </Group>
                    </UnstyledButton>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Label>Режим выполнения</Menu.Label>
                    {(["agent", "read-only", "isolated"] as ExecutionMode[]).map((mode) => (
                      <Menu.Item
                        key={mode}
                        rightSection={effectivePerm === mode ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
                        onClick={() => setPermissionMode(mode)}
                      >
                        <Text size="xs" fw={500}>{PERM_LABELS[mode].label}</Text>
                        <Text size="xs" c="dimmed">{PERM_LABELS[mode].desc}</Text>
                      </Menu.Item>
                    ))}
                  </Menu.Dropdown>
                </Menu>

                {isRunning ? (
                  <ActionIcon
                    size={28}
                    radius="xl"
                    variant="light"
                    color="red"
                    aria-label="Остановить"
                    title="Остановить (⌘.)"
                    onClick={cancelActiveAgentRuns}
                  >
                    <Stop size={13} weight="fill" />
                  </ActionIcon>
                ) : (
                  <ActionIcon
                    type="submit"
                    size={28}
                    radius="xl"
                    variant="filled"
                    color="ink"
                    className="composer-send-circle"
                    aria-label="Отправить"
                    title={sendTitle}
                    disabled={!canSend}
                  >
                    <ArrowUp size={14} weight="bold" />
                  </ActionIcon>
                )}
              </Group>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
