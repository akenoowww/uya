import { useEffect, useMemo, useRef, useState } from "react";
import { MemoryIndicator } from "./studio/MemoryIndicator";
import { VoiceInput } from "./studio/VoiceInput";
import type { ClipboardEvent, DragEvent } from "react";
import {
  ActionIcon, Alert, Badge, Button, Checkbox, Code, Group, Kbd, Menu, Paper, Select, Text, TextInput,
} from "@mantine/core";
import {
  ArrowUp, At, Broadcast, CaretDown, CaretUp, GitBranch, GitDiff, GitFork, Paperclip,
  Scales, Scroll, TerminalWindow, TreeStructure, UploadSimple,
} from "@phosphor-icons/react";
import type { RoutingMode } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { ArenaBar } from "./components/ArenaBar";
import { AttachmentStrip } from "./components/AttachmentStrip";
import { MentionMenu } from "./components/MentionMenu";
import { ProviderIcon } from "./components/ProviderIcon";
import { SlashMenu } from "./components/SlashMenu";
import { formatDurationCompact } from "./formatters";
import { useMentionInput } from "./hooks/useMentionInput";
import { useSlashInput } from "./hooks/useSlashInput";
import { formatShortcut } from "./shortcuts";
import { parseSlashInvocation } from "./slashCommands";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import {
  estimateContextBudget, hasBusyDestination, resolveModel, routingTargets,
  shortModelName,
} from "./workbenchStore";

const CLASSIC_SLASH_LISTBOX_ID = "classic-slash-listbox";
const CLASSIC_MENTION_LISTBOX_ID = "classic-mention-listbox";

export function Composer() {
  const workbench = useWorkbench();
  const {
    store, dock: dockLayout, filePickerFallback, sendPrompt, toggleContext, attachFile, attachGitDiff,
    attachTerminal, removeAttachment, attachNativeFiles, attachBrowserFiles, attachDroppedPaths,
    removeMediaAttachment, removeFileAttachment, toggleProjectRules, toggleWorkspaceMap, toggleArena,
    retryConnection, core, toggleBroadcastCollapsed, toggleBroadcastTarget, selectAllBroadcastTargets,
    judgeDialog, openFileInApp,
  } = workbench;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [cursor, setCursor] = useState(0);
  const [dragActive, setDragActive] = useState(false);

  const {
    bridge, workspace, gitBranch, providers, dock, broadcast, broadcastCollapsed, broadcastTargets,
    lastBroadcastRunIds, details, routing, tags, fallbackIds, contextPaths, contextSizes,
    attachments, mediaAttachments, fileAttachments, selection, projectRules, projectMemoryShared,
    includeProjectRules, includeWorkspaceMap, arenaEnabled, activeArena, verifyPresets, template,
    composer, choosing, submitting, connectionError, error,
  } = useWorkbenchState(useShallow((state) => ({
    bridge: state.bridge,
    workspace: state.workspace,
    gitBranch: state.gitBranch,
    providers: state.providers,
    dock: state.dock,
    broadcast: state.broadcast,
    broadcastCollapsed: state.broadcastCollapsed,
    broadcastTargets: state.broadcastTargets,
    lastBroadcastRunIds: state.lastBroadcastRunIds,
    details: state.details,
    routing: state.routing,
    tags: state.tags,
    fallbackIds: state.fallbackIds,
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
    arenaEnabled: state.arenaEnabled,
    activeArena: state.activeArena,
    verifyPresets: state.verifyPresets,
    template: state.template,
    composer: state.composer,
    choosing: state.choosingProject,
    submitting: state.submitting,
    connectionError: state.connectionError,
    error: state.error,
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

  const { targets, useBroadcast, selected, destinations } = useMemo(
    () => routingTargets(providers, dock, broadcast, broadcastTargets),
    [providers, dock, broadcast, broadcastTargets],
  );
  const structured = useMemo(() => providers.filter((provider) => provider.available && provider.structured), [providers]);
  const destinationBusy = useWorkbenchState((state) => hasBusyDestination(state, destinations));

  const slashInput = useSlashInput({
    value: composer,
    onChange: (next) => store.setState({ composer: next }),
    onRunCommand: (commandText) => { workbench.executeSlashCommand(commandText); },
    onFocusInput: () => inputRef.current?.focus(),
  });

  const mentionInput = useMentionInput({
    value: composer,
    cursor,
    root: workspace?.path ?? null,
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

  const completedBroadcast = useMemo(
    () => lastBroadcastRunIds
      .map((id) => details[id])
      .filter((detail): detail is NonNullable<typeof detail> => Boolean(detail && detail.run.status === "succeeded")),
    [details, lastBroadcastRunIds],
  );

  const allSelected = broadcastTargets.length === 0 || broadcastTargets.length >= targets.length;
  const hasSendableAttachments = contextPaths.length > 0
    || attachments.length > 0
    || mediaAttachments.length > 0
    || fileAttachments.length > 0
    || Boolean(selection);
  const trimmedComposer = composer.trim();
  const isSlashDraft = Boolean(parseSlashInvocation(trimmedComposer));
  const canSend = Boolean(
    isSlashDraft
    || ((trimmedComposer || hasSendableAttachments) && bridge && destinations.length > 0 && !choosing && !submitting && !destinationBusy),
  );
  const showProjectRulesToggle = projectRules.length > 0 || (Boolean(workspace) && projectMemoryShared);
  const activeListboxId = slashInput.slashMatches.length > 0
    ? CLASSIC_SLASH_LISTBOX_ID
    : mentionInput.mentionItems.length > 0
      ? CLASSIC_MENTION_LISTBOX_ID
      : undefined;
  const activeDescendantId = slashInput.slashMatches.length > 0
    ? `${CLASSIC_SLASH_LISTBOX_ID}-option-${slashInput.activeSlashIndex}`
    : mentionInput.mentionItems.length > 0
      ? `${CLASSIC_MENTION_LISTBOX_ID}-option-${mentionInput.activeMentionIndex}`
      : undefined;

  function triggerWorkspaceMention() {
    if (broadcastCollapsed) toggleBroadcastCollapsed();
    const current = store.getState().composer;
    const prefix = current && !/\s$/.test(current) ? `${current} @` : `${current}@`;
    store.setState({ composer: prefix });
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

  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragActive) setDragActive(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) void attachBrowserFiles(files);
  }

  const contextMenu = (
    <Menu position="top-start" width={300}>
      <Menu.Target>
        <Button size="compact-xs" variant="subtle" color="gray" leftSection={<Paperclip size={12} />}>
          Файлы и контекст
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Файлы и вложения</Menu.Label>
        <Menu.Item
          leftSection={<Paperclip size={13} />}
          rightSection={<Code fz="var(--uya-text-2xs)">/attach</Code>}
          onClick={() => void attachNativeFiles()}
        >
          Прикрепить файлы и фото…
        </Menu.Item>
        <Menu.Item
          leftSection={<At size={13} />}
          rightSection={<Code fz="var(--uya-text-2xs)">@</Code>}
          disabled={!workspace}
          onClick={triggerWorkspaceMention}
        >
          Выбрать файл из проекта…
        </Menu.Item>
        <Menu.Divider />
        <Menu.Label>Контекст IDE</Menu.Label>
        <Menu.Item
          leftSection={<GitDiff size={13} color="var(--uya-accent-text)" />}
          rightSection={<Code fz="var(--uya-text-2xs)">@git-diff</Code>}
          disabled={!workspace}
          onClick={() => void attachGitDiff(false)}
        >
          Текущие правки Git
        </Menu.Item>
        <Menu.Item
          leftSection={<GitDiff size={13} color="var(--uya-positive)" />}
          rightSection={<Code fz="var(--uya-text-2xs)">@git-staged</Code>}
          disabled={!workspace}
          onClick={() => void attachGitDiff(true)}
        >
          Индексированные правки Git
        </Menu.Item>
        <Menu.Item
          leftSection={<TerminalWindow size={13} color="var(--uya-positive)" />}
          rightSection={<Code fz="var(--uya-text-2xs)">@terminal</Code>}
          onClick={attachTerminal}
        >
          Вывод терминала
        </Menu.Item>
        {workspace && (
          <>
            <Menu.Divider />
            <Menu.Item
              leftSection={<TreeStructure size={13} color={includeWorkspaceMap ? "var(--uya-positive)" : "var(--uya-text-muted)"} />}
              onClick={toggleWorkspaceMap}
            >
              {includeWorkspaceMap ? "Отключить" : "Включить"} карту файлов проекта
            </Menu.Item>
          </>
        )}
        {showProjectRulesToggle && (
          <>
            {!workspace && <Menu.Divider />}
            <Menu.Item
              leftSection={<Scroll size={13} />}
              onClick={toggleProjectRules}
            >
              {includeProjectRules ? "Отключить" : "Включить"} {projectRules.length > 0 ? projectRules[0].path : "правила и память проекта"}
            </Menu.Item>
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );

  const contextPills = (
    <>
      {showProjectRulesToggle && (
        <Button
          size="compact-xs"
          radius="xl"
          variant={includeProjectRules ? "light" : "default"}
          color={includeProjectRules ? "teal" : "gray"}
          leftSection={<Scroll size={11} weight="duotone" />}
          title={projectRules.length > 0
            ? `Правила проекта: ${projectRules.map((rule) => rule.path).join(", ")}`
            : "Включить или отключить передачу правил и памяти проекта"}
          onClick={toggleProjectRules}
        >
          {projectRules.length > 0
            ? `${projectRules[0].path}${projectRules.length > 1 ? ` +${projectRules.length - 1}` : ""}`
            : "Правила и память"}
        </Button>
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
    </>
  );

  return (
    <div
      className={`composer-area ${broadcastCollapsed ? "collapsed" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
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
        <Alert color="red" variant="light" className="workbench-alert" py={6} px={10} mb={6} radius="sm">
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <Text size="xs" c="var(--uya-danger)">{connectionError}</Text>
            <Button size="compact-xs" variant="subtle" color="brand" onClick={retryConnection}>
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
          mb={6}
          radius="sm"
          withCloseButton
          closeButtonLabel="Закрыть ошибку"
          onClose={() => core.reportError("")}
        >
          <Text size="xs" c="var(--uya-danger)">{error}</Text>
        </Alert>
      )}

      {activeArena && activeArena.status === "active" && (
        <ArenaBar
          arena={activeArena}
          verifyPresets={verifyPresets}
          onInspectFile={(arenaId, slotId, path, label) => {
            dockLayout.openDiff({ mode: "arena", arenaId, arenaSlotId: slotId, arenaLabel: label, path });
          }}
          onVerifySlot={(arenaId, slotId, command) => {
            void core.startVerify(command, { arenaId, arenaSlotId: slotId });
          }}
          onApplySlot={core.applyArenaSlot}
          onDiscard={core.discardArena}
          onJudgePatches={() => judgeDialog.current?.()}
        />
      )}

      {completedBroadcast.length >= 2 && (
        <Paper p="5px 8px" mb={6} withBorder radius="sm" className="broadcast-summary-bar">
          <Group justify="space-between" gap="xs" wrap="wrap">
            <Group gap={6} wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
              <Badge size="xs" variant="light" color="brand">Рассылка ({completedBroadcast.length})</Badge>
              {completedBroadcast.map((detail) => {
                const ms = detail.run.finishedAt ? detail.run.finishedAt - detail.run.startedAt : 0;
                return (
                  <Badge
                    key={detail.run.id}
                    size="xs"
                    variant="default"
                    leftSection={<ProviderIcon providerId={detail.run.providerId} size={11} framed={false} />}
                    styles={{ label: { fontWeight: 500, textTransform: "none" } }}
                  >
                    {detail.run.providerName ?? detail.run.providerId}
                    {detail.run.ttftMs !== undefined ? ` · ${formatDurationCompact(detail.run.ttftMs)}` : ""}
                    {ms > 0 ? ` / ${formatDurationCompact(ms)}` : ""}
                    {detail.run.outputTokens !== undefined ? ` · ${detail.run.outputTokens}t` : ""}
                  </Badge>
                );
              })}
            </Group>
            <Button
              size="compact-xs"
              variant="light"
              color="brand"
              leftSection={<Scales size={12} weight="duotone" />}
              onClick={() => judgeDialog.current?.()}
            >
              Сравнить / Синтез
            </Button>
          </Group>
        </Paper>
      )}

      {broadcastCollapsed ? (
        <Paper px={8} py={4} withBorder radius="sm" bg="var(--uya-bg-elevated)">
          <Group justify="space-between" gap="xs" wrap="wrap">
            <Group gap={6} wrap="wrap" style={{ minWidth: 0, flex: 1 }}>
              {contextMenu}
              {contextPills}
            </Group>
            <Button
              size="compact-xs"
              variant="subtle"
              color="brand"
              leftSection={<Broadcast size={13} weight="duotone" />}
              rightSection={<Group gap={5}><Kbd>{formatShortcut("toggle-broadcast")}</Kbd><CaretUp size={10} weight="bold" /></Group>}
              onClick={toggleBroadcastCollapsed}
            >
              Рассылка ({targets.length})
            </Button>
          </Group>
        </Paper>
      ) : (
        <div className="composer-shell">
          <SlashMenu
            commands={slashInput.slashMatches}
            selectedIndex={slashInput.activeSlashIndex}
            onSelect={slashInput.applySlashCommand}
            listboxId={CLASSIC_SLASH_LISTBOX_ID}
          />
          {!slashInput.slashMatches.length && (
            <MentionMenu
              items={mentionInput.mentionItems}
              selectedIndex={mentionInput.activeMentionIndex}
              onSelect={mentionInput.applyMention}
              listboxId={CLASSIC_MENTION_LISTBOX_ID}
            />
          )}
          <Paper withBorder radius="md" p="7px 8px" bg="var(--uya-bg-elevated)" className={`composer${dragActive ? " is-drag-over" : ""}`} style={{ position: "relative" }}>
            {dragActive && (
              <div className="composer-drop-overlay" aria-hidden="true">
                <UploadSimple size={18} weight="bold" />
                <span>Отпустите файлы или изображения, чтобы прикрепить</span>
              </div>
            )}
            <form onSubmit={(event) => { event.preventDefault(); void sendPrompt(); }}>
              <Group gap={5} wrap="wrap" pb={6} mb={4} style={{ borderBottom: "1px solid var(--uya-border-subtle)" }}>
                <Button
                  size="compact-xs"
                  radius="xl"
                  variant={useBroadcast && allSelected ? "light" : "default"}
                  color={useBroadcast && allSelected ? "brand" : "gray"}
                  disabled={targets.length < 2}
                  leftSection={<Broadcast size={13} weight="duotone" />}
                  onClick={selectAllBroadcastTargets}
                >
                  Все ({targets.length})
                </Button>
                {targets.length > 1 && targets.map((pane) => {
                  const isSelected = useBroadcast && !allSelected && broadcastTargets.includes(pane.id);
                  const model = resolveModel(pane.provider, pane.config.model);
                  return (
                    <Button
                      key={pane.id}
                      size="compact-xs"
                      radius="xl"
                      variant={isSelected ? "light" : "default"}
                      color={isSelected ? "brand" : "gray"}
                      leftSection={<ProviderIcon providerId={pane.provider.id} size={12} framed={false} />}
                      onClick={() => toggleBroadcastTarget(pane.id)}
                    >
                      {pane.provider.name}{model ? ` · ${shortModelName(model)}` : ""}
                    </Button>
                  );
                })}
                <Button
                  size="compact-xs"
                  radius="xl"
                  variant={!useBroadcast ? "light" : "default"}
                  color={!useBroadcast ? "brand" : "gray"}
                  leftSection={<GitFork size={12} weight="duotone" />}
                  onClick={() => store.setState({ broadcast: false })}
                >
                  По правилам
                </Button>
                {useBroadcast && targets.length >= 2 && (
                  <Button
                    size="compact-xs"
                    radius="xl"
                    variant={arenaEnabled && workspace && gitBranch ? "light" : "default"}
                    color={arenaEnabled && workspace && gitBranch ? "teal" : "gray"}
                    disabled={!workspace || !gitBranch}
                    leftSection={<GitBranch size={12} weight="duotone" />}
                    title={
                      workspace && gitBranch
                        ? "Арена веток: запустить модели в изолированных ветках Git, сравнить diff и применить победителя"
                        : "Откройте Git-репозиторий для включения Арены веток"
                    }
                    onClick={toggleArena}
                  >
                    Арена веток
                  </Button>
                )}
                <span className="toolbar-spacer" />
                <ActionIcon
                  size="xs"
                  aria-label="Свернуть панель рассылки"
                  title="Свернуть панель рассылки"
                  onClick={toggleBroadcastCollapsed}
                >
                  <CaretDown size={13} weight="bold" />
                </ActionIcon>
              </Group>

              <Group gap={6} wrap="wrap" mb={4}>
                {contextMenu}
                <MemoryIndicator />
                {contextPills}
              </Group>

              <div className="growable-textarea composer-growable" data-replicated-value={composer}>
                <textarea
                  ref={inputRef}
                  id="prompt-input"
                  rows={2}
                  aria-label="Мультимодельный запрос"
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
                  placeholder={
                    useBroadcast && arenaEnabled && workspace && gitBranch && destinations.length >= 2
                      ? `Запустить Арену в ${destinations.length} изолированных ветках… (@ файлы, ⌘V скриншот)`
                      : useBroadcast
                        ? `Отправить в ${destinations.length} сплитов… (@ файлы, / команды, ⌘V скриншот)`
                        : `Отправить в ${selected?.provider.name ?? "выбранный сплит"}… (@ файлы, ⌘V скриншот)`
                  }
                  onKeyDown={(event) => {
                    if (mentionInput.handleMentionKeyDown(event)) return;
                    slashInput.handleKeyDown(event);
                  }}
                />
              </div>

              {!useBroadcast && routing === "rule" && (
                <Group gap={6} mb={6}>
                  <TextInput
                    size="xs"
                    placeholder="Теги (напр. review, tests)"
                    aria-label="Теги маршрутизации"
                    value={tags}
                    onChange={(event) => store.setState({ tags: event.currentTarget.value })}
                    w={220}
                  />
                </Group>
              )}

              {!useBroadcast && routing === "fallback" && (
                <Paper p="6px 8px" mb={6} withBorder bg="var(--uya-bg-sidebar)">
                  <Text fz="var(--uya-text-2xs)" c="dimmed" mb={4}>Резервные провайдеры по порядку</Text>
                  <Group gap="sm" wrap="wrap">
                    {structured.filter((provider) => provider.id !== selected?.provider.id).map((provider) => (
                      <Checkbox
                        key={provider.id}
                        size="xs"
                        checked={fallbackIds.includes(provider.id)}
                        label={`${provider.name}${fallbackIds.includes(provider.id) ? ` (${fallbackIds.indexOf(provider.id) + 1})` : ""}`}
                        onChange={() => store.setState((state) => ({
                          fallbackIds: state.fallbackIds.includes(provider.id)
                            ? state.fallbackIds.filter((id) => id !== provider.id)
                            : [...state.fallbackIds, provider.id],
                        }))}
                      />
                    ))}
                    {structured.length < 2 && <Text size="xs" c="dimmed">Подключите второй структурированный провайдер.</Text>}
                  </Group>
                </Paper>
              )}

              <Group gap={7} pt={4} wrap="nowrap">
                {!useBroadcast && (
                  <Select
                    aria-label="Режим маршрутизации"
                    size="xs"
                    w={146}
                    leftSection={<GitFork size={13} weight="duotone" />}
                    value={routing}
                    data={[
                      { value: "manual", label: "Вручную" },
                      { value: "rule", label: "По правилам" },
                      { value: "fallback", label: "Резервный" },
                    ]}
                    onChange={(value) => { if (value) store.setState({ routing: value as RoutingMode }); }}
                  />
                )}
                <span className="toolbar-spacer" />
                <Text size="xs" c="dimmed" truncate="end" className="composer-target">
                  {destinationBusy
                    ? "Ожидание текущего хода"
                    : useBroadcast && arenaEnabled && workspace && gitBranch && destinations.length >= 2
                      ? `${destinations.length} изолированных веток`
                      : useBroadcast
                        ? `${destinations.length} активных сплитов`
                        : selected?.provider.name ?? "Нет структурированного провайдера"}
                </Text>
                <VoiceInput />
                <Button
                  type="submit"
                  size="compact-xs"
                  color={useBroadcast && arenaEnabled && workspace && gitBranch && destinations.length >= 2 ? "teal" : "ink"}
                  variant="filled"
                  className="send-primary-btn"
                  leftSection={<ArrowUp size={13} weight="bold" />}
                  disabled={!canSend}
                >
                  {useBroadcast && arenaEnabled && workspace && gitBranch && destinations.length >= 2
                    ? `Арена (${destinations.length})`
                    : useBroadcast
                      ? `Рассылка (${destinations.length})`
                      : "Отправить"}
                </Button>
              </Group>
            </form>
          </Paper>
        </div>
      )}
    </div>
  );
}
