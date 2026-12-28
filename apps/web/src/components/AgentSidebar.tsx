import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionIcon, Button, Group, Menu, NavLink, ScrollArea, Stack, Text, TextInput, UnstyledButton,
} from "@mantine/core";
import {
  CaretUp, ChartBar, ChatCircle, DotsThree, DownloadSimple, Export, Folder, FolderOpen, FolderPlus,
  GearSix, GitFork, MagnifyingGlass, Moon, PencilSimple, Plus, PushPin, PushPinSlash,
  SlidersHorizontal, Sun, Trash, UsersThree, Wrench, X,
} from "@phosphor-icons/react";
import type { ConversationSummary, RunDetail } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { formatRelativeAge } from "../formatters";
import { formatShortcut, isMac } from "../shortcuts";
import { useColorScheme } from "../theme";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  AGENT_SIDEBAR_DEFAULT_WIDTH, AGENT_SIDEBAR_MAX_WIDTH, AGENT_SIDEBAR_MIN_WIDTH,
  computeThreadAttentionState, conversationKey, isImeComposing, isSubagentConversation,
  sortSidebarProjects, workspaceLabel,
} from "../workbenchStore";
import type { ThreadAttentionState } from "../workbenchStore";

type SidebarFilterTab = "all" | "attention" | "pinned";

interface ProjectGroup {
  path: string | null;
  label: string;
  isCurrent: boolean;
  threads: ConversationSummary[];
}

export function AgentSidebar({ hidden = false }: { hidden?: boolean }) {
  const {
    core, confirmAction, pickProject, closeProject, startNewThread, startNewThreadInProject, openThread,
    renameConversation, openTeamModal, openSynapse, openSettings,
    setAgentSidebarWidth, togglePinConversation, forkConversationBySummary, exportConversationMarkdown,
  } = useWorkbench();
  const searchInput = useRef<HTMLInputElement>(null);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [filter, setFilter] = useState("");
  const [filterTab, setFilterTab] = useState<SidebarFilterTab>("all");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const { resolved: colorScheme, toggle: toggleTheme } = useColorScheme();

  function clearSearch() {
    setFilter("");
    searchInput.current?.focus();
  }

  const {
    workspace, recentWorkspaces, allConversations, activeConversationId, offline, details, paneRuns,
    agentSidebarWidth, pinnedConversations,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    allConversations: state.allConversations.length ? state.allConversations : state.conversations,
    activeConversationId: state.activeConversationId,
    offline: Boolean(state.connectionError),
    details: state.details,
    paneRuns: state.paneRuns,
    agentSidebarWidth: state.agentSidebarWidth,
    pinnedConversations: state.pinnedConversations,
  })));

  useEffect(() => {
    function onPointerMove(event: PointerEvent) {
      const drag = dragStateRef.current;
      if (!drag) return;
      const delta = event.clientX - drag.startX;
      setAgentSidebarWidth(drag.startWidth + delta);
    }
    function onPointerUp() {
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      document.body.style.cursor = "";
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [setAgentSidebarWidth]);

  const pinnedSet = useMemo(() => new Set(pinnedConversations), [pinnedConversations]);

  const { attentionByKey, attentionCount, pinnedCount } = useMemo(() => {
    const map = new Map<string, ThreadAttentionState>();
    let attn = 0;
    let pins = 0;
    for (const conv of allConversations) {
      if (isSubagentConversation(conv)) continue;
      const key = conversationKey(conv.workspacePath, conv.id);
      const loadedIds = paneRuns[key] ?? [];
      const loadedDetails = loadedIds
        .map((id) => details[id])
        .filter((item): item is RunDetail => Boolean(item));
      const status = computeThreadAttentionState(conv, loadedDetails);
      map.set(key, status);
      if (status === "approval" || status === "running") attn += 1;
      if (pinnedSet.has(key)) pins += 1;
    }
    return { attentionByKey: map, attentionCount: attn, pinnedCount: pins };
  }, [allConversations, details, paneRuns, pinnedSet]);

  const groups = useMemo<ProjectGroup[]>(() => {
    const query = filter.trim().toLowerCase();
    const byPath = new Map<string, ConversationSummary[]>();
    const latestActivityByPath = new Map<string, number>();
    const general: ConversationSummary[] = [];

    const sortThreads = (list: ConversationSummary[]) => [...list].sort((a, b) => {
      const aPinned = pinnedSet.has(conversationKey(a.workspacePath, a.id)) ? 1 : 0;
      const bPinned = pinnedSet.has(conversationKey(b.workspacePath, b.id)) ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      return b.lastRunAt - a.lastRunAt;
    });

    for (const conv of allConversations) {
      if (isSubagentConversation(conv)) continue;
      if (conv.workspacePath) {
        const prev = latestActivityByPath.get(conv.workspacePath) ?? 0;
        if (conv.lastRunAt > prev) latestActivityByPath.set(conv.workspacePath, conv.lastRunAt);
      }
      const key = conversationKey(conv.workspacePath, conv.id);
      const attention = attentionByKey.get(key) ?? "idle";
      if (filterTab === "attention" && attention !== "approval" && attention !== "running") {
        continue;
      }
      if (filterTab === "pinned" && !pinnedSet.has(key)) {
        continue;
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
      const threads = sortThreads(byPath.get(path) ?? []);
      if (filterTab !== "all" && threads.length === 0) continue;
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
        threads: sortThreads(general),
      });
    }
    return result;
  }, [allConversations, attentionByKey, filter, filterTab, pinnedSet, recentWorkspaces, workspace]);

  return (
    <aside
      hidden={hidden}
      className="agent-sidebar"
      aria-label="Проекты и задачи"
      style={{ position: "relative" }}
    >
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
        </div>

        <div
          className="sidebar-filter-search"
          role="search"
          aria-label="Фильтр чатов"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || isImeComposing(event)) return;
            if (!filter) return;
            event.preventDefault();
            event.stopPropagation();
            clearSearch();
          }}
        >
          <TextInput
            ref={searchInput}
            size="xs"
            role="searchbox"
            aria-label="Фильтр чатов"
            placeholder="Фильтр чатов…"
            autoComplete="off"
            leftSection={<MagnifyingGlass size={13} aria-hidden="true" />}
            rightSectionPointerEvents="auto"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            rightSection={filter ? (
              <ActionIcon
                size={22}
                variant="subtle"
                color="gray"
                aria-label="Очистить фильтр чатов"
                title="Очистить фильтр"
                onClick={clearSearch}
              >
                <X size={12} aria-hidden="true" />
              </ActionIcon>
            ) : undefined}
          />
        </div>

        <div
          className="sidebar-filter-tabs"
          role="group"
          aria-label="Фильтр списка чатов"
          style={{
            display: "grid",
            gridTemplateColumns: "auto minmax(0, 1fr) minmax(0, 1fr)",
            gap: 2,
            padding: 2,
            borderRadius: "var(--uya-radius-sm)",
          }}
        >
          {([
            { id: "all", label: "Все", title: "Все чаты", count: 0 },
            { id: "attention", label: "Внимание", title: "Активные чаты и запросы подтверждения", count: attentionCount },
            { id: "pinned", label: "Важные", title: "Закреплённые чаты", count: pinnedCount },
          ] as const).map((tab) => {
            const active = filterTab === tab.id;
            return (
              <UnstyledButton
                key={tab.id}
                type="button"
                className={`sidebar-filter-tab${active ? " active" : ""}`}
                aria-pressed={active}
                title={tab.title}
                onClick={() => setFilterTab(tab.id)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  minInlineSize: 0,
                  minBlockSize: 24,
                  padding: "2px 6px",
                  borderRadius: "calc(var(--uya-radius-sm) - 2px)",
                  fontSize: "var(--uya-text-xs)",
                  fontWeight: active ? 600 : 500,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {tab.label}
                </span>
                {tab.id === "attention" && tab.count > 0 && (
                  <span
                    className="sidebar-filter-count"
                    style={{
                      fontSize: "var(--uya-text-2xs)",
                      fontWeight: 600,
                      color: "var(--uya-warning)",
                      fontVariantNumeric: "tabular-nums",
                      flexShrink: 0,
                    }}
                  >
                    {tab.count}
                  </span>
                )}
              </UnstyledButton>
            );
          })}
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
          {groups.length === 0 && (filter.trim() || filterTab !== "all") ? (
            <Text size="xs" c="dimmed" px={10} py={6} role="status">
              {filter.trim()
                ? "Ничего не найдено"
                : filterTab === "attention"
                  ? "Нет активных задач и ожидающих подтверждений"
                  : "Нет закреплённых чатов"}
            </Text>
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
                      const convKey = conversationKey(conv.workspacePath, conv.id);
                      const isActive = conv.id === activeConversationId && conv.workspacePath === (workspace?.path ?? null);
                      const isPinned = pinnedSet.has(convKey);
                      const isEditing = editingKey === rowKey;
                      const attention = attentionByKey.get(convKey) ?? "idle";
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
                        <div key={rowKey} className={`sidebar-thread-row${isActive ? " active" : ""}${isPinned ? " pinned" : ""}`}>
                          {isEditing ? (
                            <TextInput
                              size="xs"
                              maxLength={120}
                              value={editingTitle}
                              onChange={(event) => setEditingTitle(event.currentTarget.value)}
                              onBlur={() => void commitRename()}
                              onKeyDown={(event) => {
                                if (isImeComposing(event)) return;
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
                                  <Group gap={5} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
                                    {isPinned && (
                                      <PushPin
                                        size={11}
                                        weight="fill"
                                        color="var(--uya-text-subtle)"
                                        aria-hidden="true"
                                        style={{ flexShrink: 0 }}
                                      />
                                    )}
                                    <Text
                                      size="sm"
                                      fw={isActive ? 500 : undefined}
                                      c={isActive ? "var(--uya-text-primary)" : "var(--uya-text-secondary)"}
                                      truncate="end"
                                      className="safe-truncate"
                                      style={{ flex: 1, minWidth: 0 }}
                                    >
                                      {conv.title}
                                    </Text>
                                  </Group>
                                  <span
                                    className="sidebar-thread-age sidebar-thread-status-trail"
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      justifyContent: "flex-end",
                                      gap: 5,
                                      flexShrink: 0,
                                      transition: "opacity 110ms ease",
                                    }}
                                  >
                                    {attention === "approval" && (
                                      <span
                                        className="mini-dot approval"
                                        title="Ожидает подтверждения"
                                        aria-label="Ожидает подтверждения"
                                      />
                                    )}
                                    {attention === "running" && (
                                      <span
                                        className="mini-dot running"
                                        title="Выполняется"
                                        aria-label="Выполняется"
                                      />
                                    )}
                                    {attention === "error" && (
                                      <span
                                        className="mini-dot error"
                                        title="Ошибка"
                                        aria-label="Ошибка"
                                      />
                                    )}
                                    <Text span size="xs" c="dimmed">
                                      {formatRelativeAge(conv.lastRunAt)}
                                    </Text>
                                  </span>
                                </Group>
                              </UnstyledButton>
                              <Menu position="bottom-end" width={204} withinPortal>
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
                                    leftSection={isPinned ? <PushPinSlash size={13} /> : <PushPin size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      togglePinConversation(conv.workspacePath, conv.id);
                                    }}
                                  >
                                    {isPinned ? "Открепить" : "Закрепить"}
                                  </Menu.Item>
                                  <Menu.Item
                                    leftSection={<GitFork size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void forkConversationBySummary(conv);
                                    }}
                                  >
                                    Ответвить чат
                                  </Menu.Item>
                                  <Menu.Item
                                    leftSection={<Export size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void exportConversationMarkdown(conv);
                                    }}
                                  >
                                    Экспорт в Markdown
                                  </Menu.Item>
                                  <Menu.Item
                                    leftSection={<DownloadSimple size={13} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void exportConversationMarkdown(conv, { download: true });
                                    }}
                                  >
                                    Скачать .md
                                  </Menu.Item>
                                  <Menu.Divider />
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
                                      confirmAction({
                                        title: "Удалить чат?",
                                        description: `Чат «${conv.title}» и вся его история будут удалены безвозвратно.`,
                                        confirmLabel: "Удалить чат",
                                        cancelLabel: "Отмена",
                                        confirmColor: "red",
                                        onConfirm: () => { void core.deleteConversation(conv.id, conv.workspacePath); },
                                      });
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

      <div
        className="sidebar-resizer agent-sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Изменить ширину боковой панели"
        aria-valuemin={AGENT_SIDEBAR_MIN_WIDTH}
        aria-valuemax={AGENT_SIDEBAR_MAX_WIDTH}
        aria-valuenow={agentSidebarWidth}
        tabIndex={0}
        title="Потяните, чтобы изменить ширину (двойной клик — сброс)"
        onPointerDown={(event) => {
          event.preventDefault();
          dragStateRef.current = { startX: event.clientX, startWidth: agentSidebarWidth };
          document.body.style.cursor = "col-resize";
        }}
        onDoubleClick={() => setAgentSidebarWidth(AGENT_SIDEBAR_DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            setAgentSidebarWidth(agentSidebarWidth - 16);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            setAgentSidebarWidth(agentSidebarWidth + 16);
          } else if (event.key === "Home") {
            event.preventDefault();
            setAgentSidebarWidth(AGENT_SIDEBAR_DEFAULT_WIDTH);
          }
        }}
      />
    </aside>
  );
}
