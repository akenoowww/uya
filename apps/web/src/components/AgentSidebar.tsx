import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ActionIcon, Button, Group, Menu, NavLink, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import {
  BookOpen, CaretRight, CaretUp, ChartBar, ChatCircle, Copy, Desktop, DotsThree, FileText, Folder, FolderOpen, FolderPlus,
  GearSix, Kanban, Keyboard, MagnifyingGlass, Moon, NotePencil, PencilSimple, PlugsConnected, Plus, SlidersHorizontal,
  ShieldCheck, Sun, Trash, UsersThree, Wrench, X,
} from "@phosphor-icons/react";
import type { ConversationSummary } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { formatShortcut, isMac } from "../shortcuts";
import { useColorScheme } from "../theme";
import { browserOnly } from "../bridge";
import { pendingApprovalsFor, pendingInputsFor } from "../approvals";
import { DesktopLink } from "./BrowserDraft";
import { HintTooltip } from "./Tooltip";
import { useConversationCopy } from "../conversationMarkdown";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, draftTitle, formatRelativeAge, isSubagentConversation, SIDEBAR_CHAT_LIMIT, sortSidebarProjects,
  visibleSidebarChats, workspaceLabel,
} from "../workbenchStore";

const chatTime = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface ProjectGroup {
  path: string | null;
  label: string;
  isCurrent: boolean;
  threads: ConversationSummary[];
}

export function AgentSidebar({ hidden = false, onNavigate }: { hidden?: boolean; onNavigate?: () => void }) {
  const {
    store, pickProject, closeProject, startNewThread, startNewThreadInProject, openThread, discardDraft, confirmDeleteConversation,
    renameConversation, openTeamModal, openSynapse, openSettings, openProviders, openPromptLibrary, openStudio, openShortcuts,
  } = useWorkbench();
  const searchId = useId();
  const clipboard = useConversationCopy();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRequested = useWorkbenchState((state) => state.chatSearchRequested);
  const [filter, setFilter] = useState("");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<{ query: string; items: ConversationSummary[]; failed?: boolean }>();
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const { resolved: colorScheme, toggle: toggleTheme } = useColorScheme();

  useEffect(() => {
    if (!searchRequested) return;
    if (!searchOpen) { setSearchOpen(true); return; }
    searchInput.current?.focus();
    searchInput.current?.select();
    store.setState({ chatSearchRequested: false });
  }, [searchRequested, searchOpen, store]);

  function navigateSearch(event: KeyboardEvent<HTMLElement>) {
    if (!searchOpen || event.nativeEvent.isComposing || event.defaultPrevented) return;
    const input = event.target === searchInput.current;
    if (!input && !(event.target instanceof HTMLButtonElement && event.target.matches(".sidebar-thread-btn"))) return;
    if (!input && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      searchInput.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key) && !(input && event.key === "Enter" && filter.trim())) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".sidebar-thread-btn:not(:disabled)"));
    if (!items.length) return;
    event.preventDefault();
    if (event.key === "Enter") { items[0].click(); return; }
    const index = input ? -1 : items.indexOf(event.target as HTMLButtonElement);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (input && next < 0) items.at(-1)?.focus();
    else if (items[next]) items[next].focus();
    else searchInput.current?.focus();
  }

  function closeSearch() {
    setFilter("");
    setSearchOpen(false);
    searchToggle.current?.focus();
  }

  function clearSearch() {
    setFilter("");
    searchInput.current?.focus();
  }

  const {
    workspace, recentWorkspaces, allConversations, activeConversationId, offline, details, paneRuns, agentDrafts, bridge,
    providerCount, blocked, providersReady,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    allConversations: state.allConversations.length ? state.allConversations : state.conversations,
    activeConversationId: state.activeConversationId,
    bridge: state.bridge,
    providerCount: state.providers.filter((item) => item.available && item.structured).length,
    providersReady: state.providersReady,
    blocked: state.submitting || state.choosingProject,
    agentDrafts: state.agentDrafts,
    offline: Boolean(state.connectionError),
    details: state.details,
    paneRuns: state.paneRuns,
  })));

  const query = filter.trim().toLowerCase();
  const activeDraft = useWorkbenchState((state) => {
    if (!browserOnly || !state.composer.trim() || (query && !state.composer.toLowerCase().includes(query))) return "";
    return draftTitle(state.composer);
  });
  const drafts = useMemo(() => Object.values(agentDrafts)
    .filter((draft) => !query || draft.text.toLowerCase().includes(query) || draft.workspacePath?.toLowerCase().includes(query))
    .sort((a, b) => b.updatedAt - a.updatedAt), [agentDrafts, query]);
  const draftCount = drafts.length + Number(Boolean(activeDraft));

  // Search prompt and reply text too, without replacing the history in the classic layout.
  useEffect(() => {
    setResults(undefined);
    if (!bridge || !query) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void bridge.rpc("runs.conversations", { query, limit: 80 }).then((items) => {
        if (!cancelled) setResults({ query, items });
      }).catch(() => {
        if (!cancelled) setResults({ query, items: [], failed: true });
      });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [bridge, query, allConversations]);

  const groups = useMemo<ProjectGroup[]>(() => {
    const byPath = new Map<string, ConversationSummary[]>();
    const latestActivityByPath = new Map<string, number>();
    const general: ConversationSummary[] = [];

    const matching = new Map((results?.query === query ? results.items : [])
      .map((item) => [conversationKey(item.workspacePath, item.id), item]));
    const conversations = new Map(matching);
    for (const item of allConversations) conversations.set(conversationKey(item.workspacePath, item.id), item);
    for (const [key, conv] of conversations) {
      if (isSubagentConversation(conv)) continue;
      if (conv.workspacePath) {
        const prev = latestActivityByPath.get(conv.workspacePath) ?? 0;
        if (conv.lastRunAt > prev) latestActivityByPath.set(conv.workspacePath, conv.lastRunAt);
      }
      if (query && !matching.has(key) && !conv.title.toLowerCase().includes(query) && !(conv.workspacePath ?? "Без проекта").toLowerCase().includes(query)) {
        continue;
      }
      if (conv.workspacePath) {
        const list = byPath.get(conv.workspacePath) ?? [];
        list.push(conv);
        byPath.set(conv.workspacePath, list);
      } else {
        general.push(conv);
      }
    }

    const orderedPaths = sortSidebarProjects(
      [workspace?.path, ...recentWorkspaces, ...latestActivityByPath.keys()],
      latestActivityByPath,
    );

    const result: ProjectGroup[] = [];
    for (const path of orderedPaths) {
      const threads = (byPath.get(path) ?? []).sort((a, b) => b.lastRunAt - a.lastRunAt);
      if (query && threads.length === 0 && !path.toLowerCase().includes(query)) continue;
      result.push({
        path,
        label: workspaceLabel(path),
        isCurrent: workspace?.path === path,
        threads,
      });
    }

    if (general.length > 0) {
      result.push({
        path: null,
        label: "Без проекта",
        isCurrent: workspace === null,
        threads: general.sort((a, b) => b.lastRunAt - a.lastRunAt),
      });
    }
    return result;
  }, [allConversations, query, recentWorkspaces, workspace, results]);
  const newLabel = browserOnly ? "Новый черновик" : "Новый чат";
  const searchLabel = browserOnly ? "Поиск черновиков" : "Поиск по чатам";

  return (
    <aside hidden={hidden} className="agent-sidebar" aria-label={browserOnly ? "Черновики и инструменты" : "Проекты и задачи"}
      onKeyDown={navigateSearch}>
      <div className="agent-sidebar-top">
        <div className="agent-sidebar-actions">
          <Button
            className="agent-sidebar-new-chat"
            justify="flex-start"
            variant="subtle"
            color="gray"
            size="sm"
            leftSection={<NotePencil size={18} aria-hidden="true" />}
            rightSection={<kbd aria-hidden="true">{formatShortcut("new-conversation")}</kbd>}
            aria-keyshortcuts={`${isMac ? "Meta" : "Control"}+${browserOnly ? "Alt+" : ""}N`}
            title={`${newLabel} (${formatShortcut("new-conversation")})`}
            disabled={blocked}
            onClick={() => { startNewThread(); onNavigate?.(); }}
          >
            {newLabel}
          </Button>
          <UnstyledButton
            ref={searchToggle}
            className="rail-item agent-sidebar-search-toggle"
            aria-label={searchLabel}
            aria-controls={searchId}
            aria-expanded={searchOpen}
            aria-keyshortcuts={browserOnly ? undefined : `${isMac ? "Meta" : "Control"}+Shift+H`}
            title={searchOpen ? "Закрыть поиск" : searchLabel}
            onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
          >
            <MagnifyingGlass size={17} aria-hidden="true" />{searchLabel}
            {!browserOnly && <kbd aria-hidden="true">{formatShortcut("toggle-history")}</kbd>}
          </UnstyledButton>
          <UnstyledButton className="rail-item" onClick={() => { onNavigate?.(); openPromptLibrary(); }}
            title={`Библиотека промптов (${formatShortcut("open-prompts")})`}>
            <BookOpen size={17} aria-hidden="true" />Библиотека промптов
          </UnstyledButton>
          {workspace && <UnstyledButton className="rail-item" onClick={() => { onNavigate?.(); openStudio("tasks"); }}>
            <Kanban size={17} aria-hidden="true" />Доска задач
          </UnstyledButton>}
        </div>

        <div
          hidden={!searchOpen}
          id={searchId}
          role="search"
          aria-label={searchLabel}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (filter) clearSearch();
            else closeSearch();
          }}
        >
          {searchOpen && (
            <TextInput
              ref={searchInput}
              size="xs"
              role="searchbox"
              aria-label={searchLabel}
              placeholder={browserOnly ? "Текст черновика" : "Название или сообщение"}
              autoComplete="off"
              autoFocus
              data-autofocus
              leftSection={<MagnifyingGlass size={14} aria-hidden="true" />}
              rightSectionPointerEvents="auto"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
              rightSection={filter ? (
                <ActionIcon
                  size={24}
                  aria-label="Очистить поиск"
                  title="Очистить поиск"
                  onClick={clearSearch}
                >
                  <X size={13} aria-hidden="true" />
                </ActionIcon>
              ) : undefined}
            />
          )}
        </div>
      </div>

      <ScrollArea className="agent-sidebar-scroll" type="auto" scrollbars="y">
        <Stack gap={4} px={12} pb={8}>
          {Boolean(query && results?.failed) && <Text size="xs" role="status" c="dimmed" px={8}>Поиск в сообщениях недоступен. Показаны совпадения по названию.</Text>}
          {(browserOnly || drafts.length > 0) && <div className="agent-sidebar-section-head">
            <h2 className="sidebar-section-heading">Черновики</h2>
            {draftCount > 0 && <span className="rail-count">{draftCount}</span>}
          </div>}
          {browserOnly && !query && <p className="draft-empty">{draftCount ? "Доступны до обновления вкладки." : "Сохранённые тексты появятся здесь и будут доступны до обновления вкладки."}</p>}
          {activeDraft && <div className="sidebar-thread-row draft-row active">
            <UnstyledButton className="sidebar-thread-btn" aria-current="true" title={activeDraft}
              onClick={() => { onNavigate?.(); document.getElementById("prompt-input")?.focus(); }}>
              <NotePencil size={16} aria-hidden="true" /><span><Text component="span" size="sm">{activeDraft}</Text></span>
            </UnstyledButton>
          </div>}
          {drafts.map((draft) => (
            <div key={conversationKey(draft.workspacePath, draft.id)} className="sidebar-thread-row draft-row">
              <UnstyledButton className="sidebar-thread-btn" disabled={blocked} title={draft.text.slice(0, 240)}
                onClick={() => { void openThread(draft); onNavigate?.(); }}>
                <FileText size={16} aria-hidden="true" />
                <span><Text component="span" truncate="end" size="sm">{draftTitle(draft.text)}</Text>
                  {draft.workspacePath && <small>{workspaceLabel(draft.workspacePath)}</small>}
                </span>
              </UnstyledButton>
              <ActionIcon className="sidebar-thread-more" color="red" aria-label="Удалить черновик"
                title="Удалить черновик" onClick={() => discardDraft(draft)}>
                <Trash size={14} />
              </ActionIcon>
            </div>
          ))}
          {!browserOnly && <div className="agent-sidebar-section-head">
            <h2 className="sidebar-section-heading">Проекты</h2>
            <ActionIcon className="quiet-icon-btn" size={26} disabled={!bridge || blocked}
              aria-label="Открыть папку проекта" title="Открыть папку проекта" onClick={() => void pickProject()}>
              <FolderPlus size={17} aria-hidden="true" />
            </ActionIcon>
          </div>}
          {query && !draftCount && !groups.length && (
            <Text size="xs" c="dimmed" px={8} py={6} role="status">{bridge && !results ? "Поиск…" : "Ничего не найдено"}</Text>
          )}
          {!browserOnly && !query && !groups.length && (
            <UnstyledButton className="rail-open-project" disabled={!bridge || blocked} onClick={() => void pickProject()}>
              <FolderOpen size={17} />Открыть проект
            </UnstyledButton>
          )}
          {groups.map((group) => {
            const key = group.path ?? "__none__";
            const expanded = Boolean(query || expandedProjects[key]);
            const folded = Boolean(!query && collapsed[key]);
            const visible = visibleSidebarChats(group.threads, expanded, group.isCurrent ? activeConversationId : undefined);
            const hiddenCount = group.threads.length - visible.length;

            return (
              <div key={key} className="sidebar-project-group">
                <div className={`sidebar-project-head${group.isCurrent ? " current" : ""}`}>
                  {group.threads.length > 0 && !query && <ActionIcon className="sidebar-project-fold" size={20}
                    aria-expanded={!folded} aria-label={`${folded ? "Развернуть" : "Свернуть"} ${group.label}`}
                    onClick={() => setCollapsed((prev) => ({ ...prev, [key]: !folded }))}>
                    <CaretRight size={12} weight="bold" />
                  </ActionIcon>}
                  <UnstyledButton
                    className="sidebar-project-row"
                    aria-current={group.isCurrent ? "location" : undefined}
                    onClick={() => {
                      if (group.isCurrent && group.threads.length && !query) {
                        setCollapsed((prev) => ({ ...prev, [key]: !folded }));
                        return;
                      }
                      if (group.path) {
                        if (!group.isCurrent) void pickProject(false, group.path);
                      } else if (!group.isCurrent) {
                        void closeProject();
                      }
                    }}
                    title={group.path ?? "Общие чаты без привязки к папке"}
                  >
                    {group.path === null ? (
                      <ChatCircle size={15} aria-hidden="true" />
                    ) : group.isCurrent ? (
                      <FolderOpen size={15} aria-hidden="true" />
                    ) : (
                      <Folder size={15} aria-hidden="true" />
                    )}
                    <Text size="sm" fw={500} truncate="end" className="safe-truncate">
                      {group.label}
                    </Text>
                  </UnstyledButton>

                  <ActionIcon
                    size={24}
                    className="sidebar-project-add"
                    aria-label={group.path ? `Новый чат в ${group.label}` : "Новый чат без проекта"}
                    title={group.path ? `Новый чат в ${group.label}` : "Новый чат без проекта"}
                    onClick={() => void startNewThreadInProject(group.path)}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </ActionIcon>
                </div>

                {!folded && visible.length > 0 ? (
                  <div className="sidebar-thread-list" role="group" aria-label={group.label}>
                    {visible.map((conv) => {
                      const rowKey = conversationKey(conv.workspacePath, conv.id);
                      const isActive = conv.id === activeConversationId && conv.workspacePath === (workspace?.path ?? null);
                      const isEditing = editingKey === rowKey;
                      const loadedIds = paneRuns[rowKey];
                      const loadedRuns = loadedIds?.map((id) => details[id]?.run).filter((r): r is NonNullable<typeof r> => Boolean(r));
                      const latestLoaded = loadedRuns?.reduce(
                        (latest, item) => (item.startedAt >= latest.startedAt ? item : latest),
                        loadedRuns[0],
                      );
                      const isRunning = latestLoaded && latestLoaded.startedAt >= conv.lastRunAt
                        ? loadedRuns!.some((item) => item.status === "running")
                        : conv.lastStatus === "running";
                      const waiting = isRunning && loadedIds?.some((id) => pendingInputsFor(details[id]).length) ? "Агент ждёт ответа"
                        : isRunning && loadedIds?.some((id) => pendingApprovalsFor(details[id]).length) ? "Нужно подтверждение" : "";
                      const commitRename = async () => {
                        const trimmed = editingTitle.trim();
                        if (!trimmed || trimmed === conv.title) {
                          setEditingKey(null);
                          return;
                        }
                        const ok = await renameConversation(conv.id, conv.workspacePath, trimmed);
                        if (ok) setEditingKey(null);
                      };
                      return (
                        <div key={rowKey} className={`sidebar-thread-row${isActive ? " active" : ""}`}>
                          {isEditing ? (
                            <TextInput
                              size="xs"
                              maxLength={120}
                              value={editingTitle}
                              onChange={(event) => setEditingTitle(event.currentTarget.value)}
                              onBlur={() => void commitRename()}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void commitRename();
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  setEditingKey(null);
                                }
                              }}
                              aria-label="Новое название чата"
                              className="sidebar-thread-rename-input"
                              autoFocus
                            />
                          ) : (
                            <>
                              <HintTooltip side="right" label={<span className="sidebar-chat-hint">
                                <strong>{conv.title}</strong>
                                <span>{[conv.providerName || conv.providerId, conv.model].filter(Boolean).join(" · ")}</span>
                                <span>{Number.isFinite(conv.lastRunAt) && chatTime.format(conv.lastRunAt)}{waiting ? " · " + waiting : isRunning ? " · В работе" : ""}</span>
                              </span>}>
                                <UnstyledButton
                                  className="sidebar-thread-btn"
                                  aria-current={isActive ? "page" : undefined}
                                  onClick={() => {
                                    if (query) setCollapsed((prev) => ({ ...prev, [key]: false }));
                                    void openThread(conv);
                                    onNavigate?.();
                                  }}
                                  onDoubleClick={() => {
                                    setEditingKey(rowKey);
                                    setEditingTitle(conv.title);
                                  }}
                                >
                                  <Group gap={6} wrap="nowrap" justify="space-between" style={{ width: "100%", minWidth: 0 }}>
                                    <Text size="sm" fw={isActive ? 550 : undefined} c="inherit" truncate="end" className="safe-truncate" style={{ flex: 1, minWidth: 0 }}>
                                      {conv.title}
                                    </Text>
                                    <Group gap={5} wrap="nowrap" style={{ flexShrink: 0 }}>
                                      {waiting ? (
                                        <ShieldCheck size={15} weight="duotone" color="var(--uya-warning)" role="img"
                                          aria-label={waiting} alt={waiting} />
                                      ) : isRunning && <span className="mini-dot running" title="Выполняется" />}
                                      <Text size="xs" c="dimmed" className="sidebar-thread-age">
                                        {formatRelativeAge(conv.lastRunAt)}
                                      </Text>
                                    </Group>
                                  </Group>
                                </UnstyledButton>
                              </HintTooltip>
                              <Menu position="bottom-end" width={224} withinPortal>
                                <Menu.Target>
                                  <ActionIcon
                                    size={24}
                                    variant="subtle"
                                    color="gray"
                                    className="sidebar-thread-more"
                                    aria-label={`Действия для чата ${conv.title}`}
                                    title="Действия с чатом"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <DotsThree size={14} weight="bold" />
                                  </ActionIcon>
                                </Menu.Target>
                                <Menu.Dropdown>
                                  <Menu.Item
                                    leftSection={<PencilSimple size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setEditingKey(rowKey);
                                      setEditingTitle(conv.title);
                                    }}
                                  >
                                    Переименовать
                                  </Menu.Item>
                                  {group.isCurrent && <Menu.Item leftSection={<Copy size={13} />}
                                    disabled={!bridge || clipboard.busy} onClick={() => void clipboard.copy(conv)}>
                                    Скопировать чат в Markdown
                                  </Menu.Item>}
                                  <Menu.Item
                                    color="red"
                                    leftSection={<Trash size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      confirmDeleteConversation(conv);
                                    }}
                                  >
                                    Удалить чат
                                  </Menu.Item>
                                </Menu.Dropdown>
                              </Menu>
                            </>
                          )}
                        </div>
                      );
                    })}
                    {hiddenCount > 0 && (
                      <UnstyledButton
                        className="sidebar-see-more"
                        onClick={() => setExpandedProjects((prev) => ({ ...prev, [key]: true }))}
                      >
                        Показать ещё ({hiddenCount})
                      </UnstyledButton>
                    )}
                    {!query && expanded && group.threads.length > SIDEBAR_CHAT_LIMIT && (
                      <UnstyledButton
                        className="sidebar-see-more"
                        onClick={() => setExpandedProjects((prev) => ({ ...prev, [key]: false }))}
                      >
                        Свернуть
                      </UnstyledButton>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </Stack>
      </ScrollArea>
      {clipboard.status && <Text size="xs" px="md" py={6} role="status">{clipboard.status}</Text>}

      <div className="agent-sidebar-footer">
        {browserOnly ? <>
          <div className="desktop-promo">
            <strong><Desktop size={17} />Uya для компьютера</strong>
            <p>Работайте с моделями, Git и файлами проекта.</p>
            <DesktopLink />
          </div>
          <UnstyledButton className="rail-item" onClick={() => { onNavigate?.(); openShortcuts(); }}>
            <Keyboard size={17} />Горячие клавиши
          </UnstyledButton>
        </> : <>
        <UnstyledButton className="rail-item" onClick={openProviders} title="Настроить подключения">
          <PlugsConnected size={17} />Подключения
          <span className="rail-count">{offline ? "Нет связи" : !providersReady ? "…" : providerCount}</span>
        </UnstyledButton>
        <Menu position="top-start" width={220} withinPortal>
          <Menu.Target>
            <NavLink component="button" label="Инструменты"
              leftSection={<SlidersHorizontal size={15} />} rightSection={<CaretUp size={12} />} />
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<UsersThree size={16} />} onClick={openTeamModal}>Команда моделей</Menu.Item>
            <Menu.Item leftSection={<Wrench size={16} />} onClick={() => openSynapse("capabilities")}>Инструменты и MCP</Menu.Item>
            <Menu.Item leftSection={<ChartBar size={16} />} onClick={() => openSynapse("matrix")}>Матрица и Elo</Menu.Item>
          </Menu.Dropdown>
        </Menu>
        </>}
        <Group gap={4} wrap="nowrap" align="center">
          <NavLink component="button" label="Настройки" flex={1} miw={0}
            leftSection={<GearSix size={15} />}
            rightSection={offline ? <span className="mini-dot error" title="Ядро не подключено" /> : undefined}
            onClick={() => { onNavigate?.(); openSettings(); }} />
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            className="quiet-icon-btn"
            aria-label={colorScheme === "dark" ? "Включить светлую тему" : "Включить тёмную тему"}
            title={colorScheme === "dark" ? "Светлая тема" : "Тёмная тема"}
            onClick={toggleTheme}
          >
            {colorScheme === "dark" ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
          </ActionIcon>
        </Group>
      </div>
    </aside>
  );
}
