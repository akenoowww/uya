import { useMemo, useState } from "react";
import { ActionIcon, Group, Kbd, Menu, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import {
  ChatCircle, DotsThree, Folder, FolderOpen, GearSix, MagnifyingGlass, Moon, PencilSimple,
  Plus, Sparkle, Sun, Trash, UsersThree, Wrench,
} from "@phosphor-icons/react";
import type { ConversationSummary } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { formatShortcut } from "../shortcuts";
import { useColorScheme } from "../theme";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  formatRelativeAge, resolveTeamProviders, sortSidebarProjects, workspaceLabel,
} from "../workbenchStore";

interface ProjectGroup {
  path: string | null;
  label: string;
  isCurrent: boolean;
  threads: ConversationSummary[];
}

export function AgentSidebar() {
  const {
    core, pickProject, closeProject, startNewThread, startNewThreadInProject, openThread,
    renameConversation, openTeamModal, openSynapse, openProviders,
  } = useWorkbench();
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const { resolved: colorScheme, toggle: toggleTheme } = useColorScheme();

  const {
    workspace, recentWorkspaces, allConversations, activeConversationId, providers, teamProviderIds,
    connected, offline,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    allConversations: state.allConversations.length ? state.allConversations : state.conversations,
    activeConversationId: state.activeConversationId,
    providers: state.providers,
    teamProviderIds: state.teamProviderIds,
    connected: Boolean(state.bridge),
    offline: Boolean(state.connectionError),
  })));

  const teamCount = useMemo(
    () => resolveTeamProviders(providers, teamProviderIds).length,
    [providers, teamProviderIds],
  );

  const groups = useMemo<ProjectGroup[]>(() => {
    const query = filter.trim().toLowerCase();
    const byPath = new Map<string, ConversationSummary[]>();
    const latestActivityByPath = new Map<string, number>();
    const general: ConversationSummary[] = [];

    for (const conv of allConversations) {
      if (conv.workspacePath) {
        const prev = latestActivityByPath.get(conv.workspacePath) ?? 0;
        if (conv.lastRunAt > prev) latestActivityByPath.set(conv.workspacePath, conv.lastRunAt);
      }
      if (query && !conv.title.toLowerCase().includes(query) && !(conv.workspacePath ?? "").toLowerCase().includes(query)) {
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
      if (query && threads.length === 0 && !workspaceLabel(path).toLowerCase().includes(query)) continue;
      result.push({
        path,
        label: workspaceLabel(path),
        isCurrent: workspace?.path === path,
        threads,
      });
    }

    if (general.length > 0 || !query || "без проекта".includes(query)) {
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
    <aside className="agent-sidebar" aria-label="Проекты и задачи">
      <div className="agent-sidebar-top">
        <UnstyledButton className="sidebar-new-chat" onClick={startNewThread}>
          <Group gap={8} justify="space-between" wrap="nowrap" style={{ width: "100%" }}>
            <Group gap={8} wrap="nowrap">
              <Plus size={14} weight="bold" color="var(--uya-text-muted)" />
              <Text size="sm" fw={500}>Новый чат</Text>
            </Group>
            <Kbd>{formatShortcut("new-conversation")}</Kbd>
          </Group>
        </UnstyledButton>

        <UnstyledButton className="sidebar-nav-item" onClick={openTeamModal}>
          <Group gap={8} justify="space-between" wrap="nowrap" style={{ width: "100%" }}>
            <Group gap={8} wrap="nowrap">
              <UsersThree size={14} weight="regular" />
              <Text size="sm">Команда моделей</Text>
            </Group>
            <Group gap={5} wrap="nowrap">
              <span className={`mini-dot ${teamCount > 0 ? "online" : ""}`} />
              <Text size="xs" c="dimmed">{teamCount}</Text>
            </Group>
          </Group>
        </UnstyledButton>

        <UnstyledButton className="sidebar-nav-item" onClick={() => openSynapse("capabilities")}>
          <Group gap={8} wrap="nowrap">
            <Wrench size={14} weight="regular" />
            <Text size="sm">Инструменты и MCP</Text>
          </Group>
        </UnstyledButton>
      </div>

      <div className="agent-sidebar-section-head">
        <h2 className="sidebar-section-heading">Проекты</h2>
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            aria-label="Поиск по чатам"
            onClick={() => setFilterOpen((v) => !v)}
          >
            <MagnifyingGlass size={13} />
          </ActionIcon>
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            aria-label="Открыть папку проекта"
            title="Открыть папку проекта"
            onClick={() => void pickProject()}
          >
            <Plus size={13} />
          </ActionIcon>
        </Group>
      </div>

      {filterOpen && (
        <div className="agent-sidebar-filter">
          <TextInput
            size="xs"
            placeholder="Фильтр задач…"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            autoFocus
          />
        </div>
      )}

      <ScrollArea className="agent-sidebar-scroll" type="auto">
        <Stack gap={12} px={8} pb={12}>
          {groups.length === 0 ? (
            <Stack gap={6} px={6} py={10}>
              <Text size="11px" c="dimmed">Проекты появятся здесь после открытия папки.</Text>
              <UnstyledButton className="sidebar-nav-item" onClick={() => void pickProject()}>
                <Group gap={7} wrap="nowrap">
                  <FolderOpen size={14} />
                  <Text size="12px">Открыть папку…</Text>
                </Group>
              </UnstyledButton>
            </Stack>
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
                    onClick={() => {
                      if (group.path) {
                        if (!group.isCurrent) void pickProject(false, group.path);
                      } else if (!group.isCurrent) {
                        void closeProject();
                      }
                    }}
                    title={group.path ?? "Общие чаты без привязки к папке"}
                  >
                    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                      {group.path === null ? (
                        <ChatCircle size={14} weight="regular" color={group.isCurrent ? "var(--uya-text-muted)" : "var(--uya-text-subtle)"} />
                      ) : group.isCurrent ? (
                        <FolderOpen size={14} weight="regular" color="var(--uya-text-muted)" />
                      ) : (
                        <Folder size={14} weight="regular" color="var(--uya-text-subtle)" />
                      )}
                      <Text size="sm" fw={group.isCurrent ? 500 : 400} c={group.isCurrent ? "var(--uya-text-primary)" : "dimmed"} truncate="end" className="safe-truncate">
                        {group.label}
                      </Text>
                    </Group>
                  </UnstyledButton>

                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    className="sidebar-project-add"
                    aria-label={group.path ? `Новый чат в ${group.label}` : "Новый чат без проекта"}
                    title={group.path ? `Новый чат в ${group.label}` : "Новый чат без проекта"}
                    onClick={(event) => {
                      event.stopPropagation();
                      void startNewThreadInProject(group.path);
                    }}
                  >
                    <Plus size={13} />
                  </ActionIcon>
                </div>

                {visible.length > 0 ? (
                  <div className="sidebar-thread-list">
                    {visible.map((conv) => {
                      const rowKey = `${conv.workspacePath ?? ""}:${conv.id}`;
                      const isActive = conv.id === activeConversationId && conv.workspacePath === (workspace?.path ?? null);
                      const isEditing = editingKey === rowKey;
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
                                onClick={() => void openThread(conv)}
                                onDoubleClick={() => {
                                  setEditingKey(rowKey);
                                  setEditingTitle(conv.title);
                                }}
                                title={conv.title}
                              >
                                <Group gap={6} wrap="nowrap" justify="space-between" style={{ width: "100%", minWidth: 0 }}>
                                  <Text size="sm" c={isActive ? "var(--uya-text-primary)" : "var(--uya-text-secondary)"} truncate="end" className="safe-truncate" style={{ flex: 1, minWidth: 0 }}>
                                    {conv.title}
                                  </Text>
                                  <Group gap={5} wrap="nowrap" style={{ flexShrink: 0 }}>
                                    {conv.lastStatus === "running" && <span className="mini-dot running" />}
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
                ) : group.isCurrent ? (
                  <Text size="xs" c="dimmed" pl={22} py={3} style={{ opacity: 0.7 }}>
                    Пока нет задач
                  </Text>
                ) : null}
              </div>
            );
          })}
        </Stack>
      </ScrollArea>

      <div className="agent-sidebar-footer">
        <Group gap={4} wrap="nowrap" align="center">
          <UnstyledButton className="sidebar-nav-item" style={{ flex: 1, minWidth: 0 }} onClick={openProviders}>
            <Group gap={8} justify="space-between" wrap="nowrap" style={{ width: "100%" }}>
              <Group gap={8} wrap="nowrap">
                <GearSix size={14} weight="regular" />
                <Text size="sm">Настройки</Text>
              </Group>
              <span
                className={`mini-dot ${connected ? "online" : offline ? "error" : ""}`}
                title={connected ? "Локальное ядро подключено" : offline ? "Ядро не подключено" : "Подключение…"}
              />
            </Group>
          </UnstyledButton>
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
        <UnstyledButton className="sidebar-nav-item" onClick={() => openSynapse("matrix")} title="Рейтинг моделей и статистика">
          <Group gap={8} wrap="nowrap">
            <Sparkle size={14} weight="regular" />
            <Text size="sm">Матрица и Elo</Text>
          </Group>
        </UnstyledButton>
      </div>
    </aside>
  );
}
