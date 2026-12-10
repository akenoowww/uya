import { useId, useMemo, useRef, useState } from "react";
import { ActionIcon, Button, Group, Menu, NavLink, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import {
  CaretUp, ChartBar, ChatCircle, DotsThree, Folder, FolderOpen, FolderPlus, GearSix, MagnifyingGlass, Moon,
  PencilSimple, Plus, SlidersHorizontal, Sun, Trash, UsersThree, Wrench, X,
} from "@phosphor-icons/react";
import type { ConversationSummary } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { formatShortcut, isMac } from "../shortcuts";
import { useColorScheme } from "../theme";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  conversationKey, formatRelativeAge, isSubagentConversation, sortSidebarProjects, workspaceLabel,
} from "../workbenchStore";

interface ProjectGroup {
  path: string | null;
  label: string;
  isCurrent: boolean;
  threads: ConversationSummary[];
}

export function AgentSidebar({ hidden = false }: { hidden?: boolean }) {
  const {
    core, pickProject, closeProject, startNewThread, startNewThreadInProject, openThread,
    renameConversation, openTeamModal, openSynapse, openSettings,
  } = useWorkbench();
  const searchId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const { resolved: colorScheme, toggle: toggleTheme } = useColorScheme();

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
    workspace, recentWorkspaces, allConversations, activeConversationId, offline, details, paneRuns,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    allConversations: state.allConversations.length ? state.allConversations : state.conversations,
    activeConversationId: state.activeConversationId,
    offline: Boolean(state.connectionError),
    details: state.details,
    paneRuns: state.paneRuns,
  })));

  const groups = useMemo<ProjectGroup[]>(() => {
    const query = filter.trim().toLowerCase();
    const byPath = new Map<string, ConversationSummary[]>();
    const latestActivityByPath = new Map<string, number>();
    const general: ConversationSummary[] = [];

    for (const conv of allConversations) {
      if (isSubagentConversation(conv)) continue;
      if (conv.workspacePath) {
        const prev = latestActivityByPath.get(conv.workspacePath) ?? 0;
        if (conv.lastRunAt > prev) latestActivityByPath.set(conv.workspacePath, conv.lastRunAt);
      }
      if (query && !conv.title.toLowerCase().includes(query) && !(conv.workspacePath ?? "Без проекта").toLowerCase().includes(query)) {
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
  }, [allConversations, filter, recentWorkspaces, workspace]);

  return (
    <aside hidden={hidden} className="agent-sidebar" aria-label="Проекты и задачи">
      <div className="agent-sidebar-top">
        <div className="agent-sidebar-actions">
          <Button
            className="agent-sidebar-new-chat"
            justify="flex-start"
            variant="subtle"
            color="gray"
            size="sm"
            leftSection={<Plus size={15} aria-hidden="true" />}
            aria-keyshortcuts={isMac ? "Meta+N" : "Control+N"}
            title={`Новый чат (${formatShortcut("new-conversation")})`}
            onClick={startNewThread}
          >
            Новый чат
          </Button>
          <ActionIcon
            ref={searchToggle}
            className="quiet-icon-btn agent-sidebar-search-toggle"
            size={28}
            aria-label="Поиск по чатам"
            aria-controls={searchId}
            aria-expanded={searchOpen}
            title={searchOpen ? "Закрыть поиск по чатам" : "Поиск по чатам"}
            onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
          >
            <MagnifyingGlass size={15} aria-hidden="true" />
          </ActionIcon>
        </div>

        <div
          hidden={!searchOpen}
          id={searchId}
          role="search"
          aria-label="История чатов"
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
              aria-label="Поиск по чатам"
              placeholder="Поиск по чатам"
              autoComplete="off"
              autoFocus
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

      <div className="agent-sidebar-section-head">
        <h2 className="sidebar-section-heading">Проекты</h2>
        <ActionIcon
          className="quiet-icon-btn"
          size={26}
          aria-label="Открыть папку проекта"
          title="Открыть папку проекта"
          onClick={() => void pickProject()}
        >
          <FolderPlus size={16} aria-hidden="true" />
        </ActionIcon>
      </div>

      <ScrollArea className="agent-sidebar-scroll" type="auto">
        <Stack gap={8} px={8} pb={8}>
          {groups.length === 0 && filter.trim() ? (
            <Text size="xs" c="dimmed" px={10} py={6} role="status">Ничего не найдено</Text>
          ) : groups.length === 0 ? (
            <NavLink component="button" label="Открыть папку…" leftSection={<FolderOpen size={15} />}
              onClick={() => void pickProject()} />
          ) : groups.map((group) => {
            const key = group.path ?? "__none__";
            const expanded = Boolean(expandedProjects[key]);
            const visible = expanded ? group.threads : group.threads.slice(0, 6);
            const hiddenCount = group.threads.length - visible.length;

            return (
              <div key={key} className="sidebar-project-group">
                <div className={`sidebar-project-head${group.isCurrent ? " current" : ""}`}>
                  <UnstyledButton
                    className="sidebar-project-row"
                    aria-current={group.isCurrent ? "location" : undefined}
                    onClick={() => {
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

                {visible.length > 0 ? (
                  <div className="sidebar-thread-list" role="group" aria-label={group.label}>
                    {visible.map((conv) => {
                      const rowKey = `${conv.workspacePath ?? ""}:${conv.id}`;
                      const isActive = conv.id === activeConversationId && conv.workspacePath === (workspace?.path ?? null);
                      const isEditing = editingKey === rowKey;
                      const loadedIds = paneRuns[conversationKey(conv.workspacePath, conv.id)];
                      const loadedRuns = loadedIds?.map((id) => details[id]?.run).filter((r): r is NonNullable<typeof r> => Boolean(r));
                      const latestLoaded = loadedRuns?.reduce(
                        (latest, item) => (item.startedAt >= latest.startedAt ? item : latest),
                        loadedRuns[0],
                      );
                      const isRunning = latestLoaded && latestLoaded.startedAt >= conv.lastRunAt
                        ? loadedRuns!.some((item) => item.status === "running")
                        : conv.lastStatus === "running";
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
                              <UnstyledButton
                                className="sidebar-thread-btn"
                                aria-current={isActive ? "page" : undefined}
                                onClick={() => void openThread(conv)}
                                onDoubleClick={() => {
                                  setEditingKey(rowKey);
                                  setEditingTitle(conv.title);
                                }}
                                title={conv.title}
                              >
                                <Group gap={6} wrap="nowrap" justify="space-between" style={{ width: "100%", minWidth: 0 }}>
                                  <Text size="sm" fw={isActive ? 500 : undefined} c={isActive ? "var(--uya-text-primary)" : "var(--uya-text-secondary)"} truncate="end" className="safe-truncate" style={{ flex: 1, minWidth: 0 }}>
                                    {conv.title}
                                  </Text>
                                  <Group gap={5} wrap="nowrap" style={{ flexShrink: 0 }}>
                                    {isRunning && <span className="mini-dot running" />}
                                    <Text size="xs" c="dimmed" className="sidebar-thread-age">
                                      {formatRelativeAge(conv.lastRunAt)}
                                    </Text>
                                  </Group>
                                </Group>
                              </UnstyledButton>
                              <Menu position="bottom-end" width={170} withinPortal>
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
                                  <Menu.Item
                                    color="red"
                                    leftSection={<Trash size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void core.deleteConversation(conv.id, conv.workspacePath);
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
                    {expanded && group.threads.length > 6 && (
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

      <div className="agent-sidebar-footer">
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
        <Group gap={4} wrap="nowrap" align="center">
          <NavLink component="button" label="Настройки" flex={1} miw={0}
            leftSection={<GearSix size={15} />}
            rightSection={offline ? <span className="mini-dot error" title="Ядро не подключено" /> : undefined}
            onClick={openSettings} />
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
