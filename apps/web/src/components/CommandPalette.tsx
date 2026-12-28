import { useMemo, useState } from "react";
import { Badge, Group, Kbd } from "@mantine/core";
import { Spotlight, spotlight } from "@mantine/spotlight";
import type { SpotlightActionData, SpotlightActionGroupData } from "@mantine/spotlight";
import {
  ArrowBendUpRight, ArrowClockwise, ArrowCounterClockwise, BookOpen, Brain, Broadcast, ChartBar, ClockCounterClockwise,
  Columns, ColumnsPlusRight, Desktop, Export, FileMagnifyingGlass, FolderOpen, GearSix, GitBranch, GitDiff, Keyboard,
  MagnifyingGlass, Moon, NotePencil, Paperclip, Play, PlugsConnected, Robot, Scales, ShieldCheck, SidebarSimple,
  SlidersHorizontal, Sparkle, Stethoscope, Sun, TerminalWindow, UsersThree,
} from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { focusPaneInput, formatShortcut, isMac } from "../shortcuts";
import { setColorSchemePreference, toggleColorScheme } from "../theme";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  activeChatPane, conversationKey, paneDisplayTitle, providerForPane, resolveLeadProvider,
  resolveModel,
} from "../workbenchStore";
import type { WorkMode } from "../workbenchStore";
import { CHAT_MODE_META, useChatModes } from "./AccessModePicker";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { studioSections } from "../studio/navigation";
import { ProviderIcon } from "./ProviderIcon";
import { browserOnly } from "../bridge";
import { starters } from "./PromptStarters";

export function toggleCommandPalette() {
  spotlight.toggle();
}

export function openCommandPalette() {
  spotlight.open();
}

export function CommandPalette({
  onOpenQuickOpen,
  onCheckForUpdates,
}: {
  onOpenQuickOpen?: () => void;
  onCheckForUpdates?: () => Promise<void>;
}) {
  const workbench = useWorkbench();
  const [opened, setOpened] = useState(false);
  useTopModal(opened);
  const dirtyPatches = useWorkbenchState((state) => state.dirtyPatches);
  const canFindInChat = useWorkbenchState((state) => {
    const pane = state.uiMode === "classic" ? activeChatPane(state.dock) : undefined;
    if (state.uiMode === "classic" && (!pane || pane.config.mode === "terminal")) return false;
    if (state.uiMode === "agent" && state.workMode === "race" &&
      (state.raceRunIds.length || state.activeArena?.status === "active")) return true;
    const id = pane ? pane.config.conversationId : state.activeConversationId;
    return !!state.paneRuns[conversationKey(state.workspace?.path ?? null, id)]?.length;
  });
  const {
    uiMode, workMode, leadProviderId, leadModel, leadEffort,
    dock, providers, workspace, gitBranch, verifyPresets, checkpoints, chatPanes, activePane, activeProvider,
  } = useWorkbenchState(useShallow((state) => {
    const active = activeChatPane(state.dock);
    const activeIndex = active ? state.dock.chatPanes.findIndex((entry) => entry.id === active.id) : -1;
    return {
      uiMode: state.uiMode,
      workMode: state.workMode,
      leadProviderId: state.leadProviderId,
      leadModel: state.leadModel,
      leadEffort: state.leadEffort,
      dock: state.dock,
      providers: state.providers,
      workspace: state.workspace,
      gitBranch: state.gitBranch,
      verifyPresets: state.verifyPresets,
      checkpoints: state.checkpoints,
      chatPanes: state.dock.chatPanes,
      activePane: active,
      activeProvider: active ? providerForPane(state.providers, active.config, activeIndex) : undefined,
    };
  }));

  const modePaneId = uiMode === "classic" ? activePane?.id : undefined;
  const { current: chatMode, choices: chatModes } = useChatModes(modePaneId);
  const actions = useMemo<SpotlightActionGroupData[]>(() => {
    const groups: SpotlightActionGroupData[] = [];
    if (dirtyPatches.size) groups.push({
      group: "Несохранённые патчи",
      actions: Array.from(dirtyPatches, ([id, target]) => ({
        id: "patch-" + id, label: "Вернуться к патчу · " + target.path,
        keywords: ["patch", "diff", "черновик", "правки"],
        leftSection: <NotePencil size={15} />,
        onClick: () => workbench.openDiffInApp(target),
      })),
    });
    groups.push({
      group: "Студия",
      actions: studioSections.filter((section) => workspace || !section.project).map(({ id, label, icon: Icon, keywords }) => ({
        id: "studio-" + id, label, keywords: ["студия", "studio", ...keywords],
        leftSection: <Icon size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openStudio(id),
      })),
    });
    const isAgent = uiMode === "agent";
    const lead = resolveLeadProvider(providers, leadProviderId);
    const availableStructured = providers.filter((entry) => entry.available && entry.structured);

    if (isAgent) {
      groups.push({
        group: "Режим работы",
        actions: ([
          { id: "team" as WorkMode, label: "Режим: Команда (Оркестратор)", desc: "Лид распределяет шаги и зовёт ревью", kw: ["team", "команда", "оркестратор"] },
          { id: "race" as WorkMode, label: "Режим: Сравнить (Арена)", desc: "2–4 модели параллельно + Судья", kw: ["race", "arena", "арена", "сравнить"] },
          { id: "single" as WorkMode, label: "Режим: Один чат", desc: "Прямой диалог 1-на-1 с выбранной моделью", kw: ["single", "один", "чат"] },
        ]).map((mode) => ({
          id: `work-mode-${mode.id}`,
          label: mode.label,
          description: mode.desc,
          keywords: mode.kw,
          leftSection: <UsersThree size={15} weight="duotone" color="var(--uya-accent-text)" />,
          rightSection: workMode === mode.id ? <Badge size="xs" variant="light" color="brand">Текущий</Badge> : undefined,
          onClick: () => workbench.setWorkMode(mode.id),
        })),
      });

      if (lead) {
        const currentLeadModel = resolveModel(lead, lead.id === leadProviderId ? leadModel : undefined);
        const leadModels = lead.models ?? [];
        if (lead.id !== "antigravity" && leadModels.length > 0) {
          const modelActions: SpotlightActionData[] = [];
          if (lead.kind === "cli") {
            modelActions.push({
              id: "agent-model-default",
              label: `Модель ${lead.name}: Авто`,
              description: lead.defaultModel ? `По умолчанию (${lead.defaultModel})` : `Модель по умолчанию для ${lead.name}`,
              keywords: ["model", "модель", "default", "auto", "авто", lead.name],
              leftSection: <Sparkle size={15} weight="duotone" color="var(--uya-accent-text)" />,
              rightSection: !currentLeadModel ? <Badge size="xs" variant="light" color="brand">Текущая</Badge> : undefined,
              onClick: () => workbench.setLeadProvider(lead.id, undefined, leadEffort),
            });
          }
          for (const model of leadModels) {
            modelActions.push({
              id: `agent-model-${model}`,
              label: model,
              description: `Модель для ${lead.name}`,
              keywords: ["model", "модель", model, lead.name],
              leftSection: <Sparkle size={15} weight="duotone" color="var(--uya-accent-text)" />,
              rightSection: currentLeadModel === model ? <Badge size="xs" variant="light" color="brand">Текущая</Badge> : undefined,
              onClick: () => workbench.setLeadProvider(lead.id, model, leadEffort),
            });
          }
          groups.push({ group: `Модель (${lead.name})`, actions: modelActions });
        }

        const supportedEfforts = resolveSupportedEfforts(lead, currentLeadModel ?? lead.defaultModel);
        if (supportedEfforts.length > 0) {
          groups.push({
            group: `Усилие (${lead.name})`,
            actions: [
              {
                id: "agent-effort-auto",
                label: "Усилие: Авто",
                description: "Использовать уровень рассуждения по умолчанию",
                keywords: ["effort", "усилие", "reasoning", "auto", "авто"],
                leftSection: <Brain size={15} weight="duotone" color="var(--uya-accent-text)" />,
                rightSection: !leadEffort ? <Badge size="xs" variant="light" color="brand">Текущее</Badge> : undefined,
                onClick: () => workbench.setLeadProvider(lead.id, currentLeadModel, undefined),
              },
              ...supportedEfforts.map((level) => ({
                id: `agent-effort-${level}`,
                label: `Усилие: ${EFFORT_META[level].label}`,
                description: EFFORT_META[level].hint,
                keywords: ["effort", "усилие", "reasoning", level, EFFORT_META[level].label],
                leftSection: <Brain size={15} weight="duotone" color="var(--uya-accent-text)" />,
                rightSection: leadEffort === level ? <Badge size="xs" variant="light" color="brand">Текущее</Badge> : undefined,
                onClick: () => workbench.setLeadProvider(lead.id, currentLeadModel, level),
              })),
            ],
          });
        }
      }

      if (availableStructured.some((provider) => provider.id !== lead?.id)) {
        groups.push({
          group: "Основной агент (Лид)",
          actions: availableStructured.map((provider) => ({
            id: `agent-provider-${provider.id}`,
            label: `Выбрать ${provider.name}`,
            description: provider.defaultModel ? `По умолчанию: ${provider.defaultModel}` : "Структурированный агент",
            keywords: ["provider", "провайдер", "лид", provider.name, provider.id],
            leftSection: <ProviderIcon providerId={provider.id} size={14} framed={false} />,
            rightSection: lead?.id === provider.id ? <Badge size="xs" variant="light" color="brand">Лид</Badge> : undefined,
            onClick: () => workbench.setLeadProvider(provider.id),
          })),
        });
      }
    } else {
      if (chatPanes.length > 0) {
        const splitActions: SpotlightActionData[] = chatPanes.map((pane, index) => {
          const provider = providerForPane(providers, pane.config, index);
          const title = paneDisplayTitle(provider, pane.config, index);
          const shortcut = index < 9 ? `${isMac ? "⌘" : "Ctrl+"}${index + 1}` : undefined;
          return {
            id: `split-${pane.id}`,
            label: title,
            description: `Перейти к сплиту ${index + 1}`,
            keywords: ["split", "сплит", `${index + 1}`, title, provider?.id ?? ""],
            leftSection: <ProviderIcon providerId={provider?.id} size={14} framed={false} />,
            rightSection: (
              <Group gap={6}>
                {dock.activePaneId === pane.id && <Badge size="xs" variant="light" color="brand">Активный</Badge>}
                {shortcut && <Kbd>{shortcut}</Kbd>}
              </Group>
            ),
            onClick: () => {
              workbench.dock.activate(pane.id);
              requestAnimationFrame(() => focusPaneInput(pane.id));
            },
          };
        });
        groups.push({ group: "Перейти к сплиту", actions: splitActions });
      }

      const activeModels = activeProvider?.models ?? [];
      const currentModel = resolveModel(activeProvider, activePane?.config.model);
      if (activePane && activeProvider && activeProvider.id !== "antigravity" && activeModels.length > 0) {
        const modelActions: SpotlightActionData[] = [];
        if (activeProvider.kind === "cli") {
          modelActions.push({
            id: "model-default",
            label: "Модель CLI по умолчанию",
            description: activeProvider.defaultModel ? `Используется ${activeProvider.defaultModel}` : `Модель по умолчанию для ${activeProvider.name}`,
            keywords: ["model", "модель", "default", "auto", activeProvider.name],
            leftSection: <Sparkle size={15} weight="duotone" color="var(--uya-accent-text)" />,
            rightSection: !currentModel ? <Badge size="xs" variant="light" color="brand">Текущая</Badge> : undefined,
            onClick: () => workbench.dock.configure(activePane.id, { model: undefined }),
          });
        }
        for (const model of activeModels) {
          modelActions.push({
            id: `model-${model}`,
            label: model,
            description: `Версия модели ${activeProvider.name}`,
            keywords: ["model", "модель", model, activeProvider.name],
            leftSection: <Sparkle size={15} weight="duotone" color="var(--uya-accent-text)" />,
            rightSection: currentModel === model ? <Badge size="xs" variant="light" color="brand">Текущая</Badge> : undefined,
            onClick: () => workbench.dock.configure(activePane.id, { model }),
          });
        }
        groups.push({ group: `Модель (${activeProvider.name})`, actions: modelActions });
      }

      const supportedEfforts = resolveSupportedEfforts(activeProvider, currentModel);
      if (activePane && activeProvider && supportedEfforts.length > 0) {
        const currentEffort = activePane.config.effort;
        groups.push({
          group: `Усилие (${activeProvider.name})`,
          actions: [
            {
              id: "effort-auto",
              label: "Усилие: Авто",
              description: "Уровень рассуждения по умолчанию",
              keywords: ["effort", "усилие", "reasoning", "auto", "авто"],
              leftSection: <Brain size={15} weight="duotone" color="var(--uya-accent-text)" />,
              rightSection: !currentEffort ? <Badge size="xs" variant="light" color="brand">Текущее</Badge> : undefined,
              onClick: () => workbench.dock.configure(activePane.id, { effort: undefined }),
            },
            ...supportedEfforts.map((level) => ({
              id: `effort-${level}`,
              label: `Усилие: ${EFFORT_META[level].label}`,
              description: EFFORT_META[level].hint,
              keywords: ["effort", "усилие", "reasoning", level, EFFORT_META[level].label],
              leftSection: <Brain size={15} weight="duotone" color="var(--uya-accent-text)" />,
              rightSection: currentEffort === level ? <Badge size="xs" variant="light" color="brand">Текущее</Badge> : undefined,
              onClick: () => workbench.dock.configure(activePane.id, { effort: level }),
            })),
          ],
        });
      }

      const availableProviders = providers.filter((entry) => entry.available);
      if (activePane && availableProviders.length > 1) {
        groups.push({
          group: "Провайдер активного сплита",
          actions: availableProviders.map((provider) => ({
            id: `provider-${provider.id}`,
            label: `Выбрать ${provider.name}`,
            description: provider.structured ? "Структурированный чат и терминал" : "Интерактивный терминал",
            keywords: ["provider", "провайдер", provider.name, provider.id],
            leftSection: <ProviderIcon providerId={provider.id} size={14} framed={false} />,
            onClick: () => workbench.dock.configure(activePane.id, {
              providerId: provider.id,
              model: undefined,
              effort: undefined,
              mode: provider.structured ? "structured" : "terminal",
            }),
          })),
        });
      }
    }

    if (isAgent || (activePane && activePane.config.mode !== "terminal" && activeProvider?.structured)) {
      groups.push({
        group: "Режим чата",
        actions: chatModes.map((mode) => {
          const { icon: Icon, label, hint } = CHAT_MODE_META[mode];
          return {
            id: `chat-mode-${mode}`,
            label: `Режим чата · ${label}`,
            description: hint,
            keywords: ["mode", "permissions", "доступ", "подтверждения", mode, label],
            leftSection: <Icon size={15} color={mode === "allow-all" ? "var(--uya-warning)" : undefined} />,
            rightSection: chatMode === mode ? <Badge size="xs" variant="light" color="brand">Текущий</Badge> : undefined,
            onClick: () => workbench.setChatMode(mode, modePaneId),
          };
        }),
      });
    }

    const actionItems: SpotlightActionData[] = [
      {
        id: "handoff-thread",
        label: "Передать контекст в новый чат",
        description: "Собрать сжатую выжимку и продолжить работу с чистого контекста (/handoff)",
        keywords: ["handoff", "transfer", "контекст", "передать", "новый чат"],
        leftSection: <ArrowBendUpRight size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openHandoff(),
      },
      {
        id: "export-markdown",
        label: "Экспортировать чат в Markdown",
        description: "Скопировать текущий диалог в буфер обмена с очисткой секретов (/export)",
        keywords: ["export", "markdown", "md", "экспорт", "копировать", "чат"],
        leftSection: <Export size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => void workbench.exportActiveConversationMarkdown(),
      },
      {
        id: "prepare-review",
        label: "Код-ревью по @git-diff (/review)",
        description: "Прикрепить текущие правки Git и подготовить структурированный ревью-промпт",
        keywords: ["review", "git", "diff", "ревью", "код-ревью"],
        leftSection: <GitDiff size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => void workbench.prepareCodeReview(),
      },
      {
        id: "studio-doctor",
        label: "Диагностика среды и подключений (/doctor)",
        description: "Открыть диагностику CLI-агентов, окружения и ошибок",
        keywords: ["doctor", "diagnostics", "диагностика", "cli", "проверка"],
        leftSection: <Stethoscope size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openStudio("diagnostics"),
      },
      {
        id: "cycle-access-mode",
        label: "Переключить режим доступа",
        description: "Переключать по кругу: Агент → Только чтение → Изолированно",
        keywords: ["access", "mode", "permission", "доступ", "режим", "cycle"],
        leftSection: <ShieldCheck size={15} weight="duotone" color="var(--uya-accent-text)" />,
        rightSection: <Kbd>{formatShortcut("cycle-access-mode")}</Kbd>,
        onClick: () => workbench.cycleAccessMode(),
      },
      {
        id: "attach-files",
        label: browserOnly ? "Вставить текст из файла" : "Прикрепить файлы или изображения…",
        description: browserOnly ? "Добавить код или текст к черновику" : "Выбрать код, PDF или изображения с диска",
        keywords: ["attach", "file", "image", "photo", "pdf", "файл", "фото", "прикрепить", "вложение"],
        leftSection: <Paperclip size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => void workbench.attachNativeFiles(),
      },
      ...(canFindInChat ? [{
        id: "find-in-chat",
        label: "Найти в чате",
        description: "Искать текст в загруженных сообщениях и блоках кода",
        keywords: ["find", "search", "чат", "найти", "переписка"],
        leftSection: <MagnifyingGlass size={15} />,
        rightSection: <Kbd>{formatShortcut("find-in-chat")}</Kbd>,
        onClick: () => void workbench.openThreadFind(),
      }] : []),
      ...(onOpenQuickOpen ? [{
        id: "quick-open",
        label: "Быстро открыть файл",
        description: "Перейти к любому файлу в открытом проекте",
        keywords: ["file", "open", "quick", "файл", "открыть"],
        leftSection: <FileMagnifyingGlass size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("quick-open")}</Kbd>,
        onClick: onOpenQuickOpen,
      }] : []),
      ...(isAgent ? [
        {
          id: "new-thread",
          label: browserOnly ? "Новый черновик" : "Новый чат",
          description: browserOnly ? "Отложить текст и начать заново" : "Начать новый диалог в текущем проекте",
          keywords: ["new", "chat", "thread", "новый", "чат"],
          leftSection: <NotePencil size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("new-conversation")}</Kbd>,
          onClick: () => workbench.startNewThread(),
        },
        {
          id: "toggle-left-sidebar",
          label: "Показать / скрыть левую панель",
          description: browserOnly ? "Список черновиков" : "Проекты и список чатов",
          keywords: ["sidebar", "projects", "панель", "проекты"],
          leftSection: <SidebarSimple size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-explorer")}</Kbd>,
          onClick: () => workbench.toggleLeftSidebar(),
        },
        {
          id: "search-chat-history",
          label: "Поиск по чатам",
          description: "Найти диалог по названию или тексту сообщения",
          keywords: ["chats", "history", "find", "история", "диалоги"],
          leftSection: <ClockCounterClockwise size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-history")}</Kbd>,
          onClick: workbench.openChatSearch,
        },
        {
          id: "toggle-right-inspector",
          label: "Показать / скрыть правую панель",
          description: "Субагенты, изменения Git, файлы и обзор",
          keywords: ["inspector", "right", "subagents", "субагенты", "детали"],
          leftSection: <Robot size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("new-split")}</Kbd>,
          onClick: () => workbench.toggleRightPanel(),
        },
        {
          id: "open-right-git",
          label: "Открыть Git и изменения",
          description: "Просмотр diff, индексация и коммит",
          keywords: ["git", "diff", "изменения", "коммит"],
          leftSection: <GitBranch size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-git")}</Kbd>,
          onClick: () => workbench.setRightPanelView("git"),
        },
      ] : [
        {
          id: "new-split",
          label: "Новый сплит модели",
          description: "Открыть дополнительную панель сравнения",
          keywords: ["split", "сплит", "новый"],
          leftSection: <ColumnsPlusRight size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("new-split")}</Kbd>,
          onClick: () => {
            const created = workbench.dock.newSplit();
            if (created) requestAnimationFrame(() => focusPaneInput(created));
          },
        },
        ...(activePane ? [{
          id: "new-conversation",
          label: "Новый чат в активном сплите",
          description: "Начать свежий диалог в текущей панели",
          leftSection: <NotePencil size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("new-conversation")}</Kbd>,
          onClick: () => {
            workbench.startNewConversation(activePane.id);
            requestAnimationFrame(() => focusPaneInput(activePane.id));
          },
        }] : []),
        {
          id: "toggle-broadcast",
          label: "Переключить панель рассылки",
          description: "Отправить один запрос сразу в несколько сплитов",
          leftSection: <Broadcast size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-broadcast")}</Kbd>,
          onClick: () => workbench.toggleBroadcast(),
        },
        ...(workspace && gitBranch ? [{
          id: "toggle-arena",
          label: "Переключить Арену веток",
          description: "Запустить модели в изолированных ветках Git",
          keywords: ["arena", "worktree", "арена", "ветки"],
          leftSection: <GitBranch size={15} weight="duotone" color="var(--uya-positive)" />,
          onClick: () => workbench.toggleArena(),
        }] : []),
        ...(activePane ? [{
          id: "toggle-terminal",
          label: "Переключить TUI / Структурированный режим сплита",
          description: "Смена режима отображения активного сплита",
          leftSection: <TerminalWindow size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-terminal")}</Kbd>,
          onClick: () => workbench.dock.configure(activePane.id, {
            mode: activePane.config.mode === "terminal" ? "structured" : "terminal",
          }),
        }] : []),
        {
          id: "toggle-explorer",
          label: "Показать / скрыть Проводник",
          description: "Дерево файлов проекта",
          leftSection: <Columns size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-explorer")}</Kbd>,
          onClick: () => workbench.toggleSidebar("explorer"),
        },
        {
          id: "toggle-git",
          label: "Показать / скрыть панель Git",
          description: "Статус репозитория, diff и вложение правок",
          leftSection: <GitBranch size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-git")}</Kbd>,
          onClick: () => workbench.toggleSidebar("git"),
        },
        {
          id: "toggle-history",
          label: "Показать / скрыть Историю чатов",
          description: "Просмотр, продолжение и ответвление диалогов",
          leftSection: <ClockCounterClockwise size={15} weight="duotone" />,
          rightSection: <Kbd>{formatShortcut("toggle-history")}</Kbd>,
          onClick: () => workbench.toggleSidebar("history"),
        },
      ]),
      {
        id: "open-prompts",
        label: "Библиотека промптов",
        description: browserOnly ? "Выбрать готовый шаблон" : "Шаблоны и сохранённые инструкции",
        keywords: ["prompts", "шаблоны", "промпты"],
        leftSection: <BookOpen size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("open-prompts")}</Kbd>,
        onClick: workbench.openPromptLibrary,
      },
      {
        id: "toggle-search",
        label: "Поиск по коду проекта",
        description: "Полнотекстовый поиск ripgrep по рабочей области",
        keywords: ["search", "find", "ripgrep", "поиск"],
        leftSection: <MagnifyingGlass size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("toggle-search")}</Kbd>,
        onClick: () => workbench.openSearch(),
      },
      ...verifyPresets.slice(0, 3).map((preset) => ({
        id: `verify-${preset.id}`,
        label: `Проверка: ${preset.label}`,
        description: preset.command,
        keywords: ["verify", "test", "build", "lint", "проверка", "тесты", preset.label, preset.command],
        leftSection: <Play size={15} weight="fill" color="var(--uya-positive)" />,
        onClick: () => void workbench.core.startVerify(preset.command),
      })),
      ...(checkpoints.length > 0 ? [{
        id: "restore-checkpoint",
        label: "Откатить последний шаг агента",
        description: `Восстановить чекпоинт «${checkpoints[0].label}»`,
        keywords: ["undo", "checkpoint", "rollback", "restore", "откат", "чекпоинт"],
        leftSection: <ArrowCounterClockwise size={15} weight="bold" />,
        onClick: () => void workbench.core.restoreCheckpoint(checkpoints[0].id),
      }] : []),
      {
        id: "open-team",
        label: "Настроить команду моделей",
        description: "Выбрать ведущую модель и специалистов",
        keywords: ["team", "команда", "оркестратор", "модели"],
        leftSection: <UsersThree size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openTeamModal(),
      },
      {
        id: "open-race",
        label: "Настроить сравнение",
        description: "Выбрать подключения и модели для параллельных ответов",
        keywords: ["race", "arena", "сравнение", "модели"],
        leftSection: <UsersThree size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openRaceModal(),
      },
      {
        id: "synapse-matrix",
        label: "Матрица способностей и рейтинг Elo",
        description: "Результаты Арены, локальные проверки и специализации моделей",
        keywords: ["synapse", "matrix", "arena", "elo", "матрица", "рейтинг"],
        leftSection: <Brain size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openSynapse("matrix"),
      },
      {
        id: "synapse-capabilities",
        label: "Инструменты, MCP и хранилище ключей",
        description: "Настройка MCP-серверов, пользовательских API и навыков",
        keywords: ["synapse", "capabilities", "vault", "mcp", "инструменты", "навыки"],
        leftSection: <PlugsConnected size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openSynapse("capabilities"),
      },
      {
        id: "synapse-missions",
        label: "Миссии и многоагентные планы",
        description: "Просмотр, утверждение и контроль активных миссий",
        keywords: ["synapse", "mission", "missions", "миссии", "план"],
        leftSection: <Sparkle size={15} weight="duotone" color="var(--uya-accent-text)" />,
        onClick: () => workbench.openSynapse("missions"),
      },
      {
        id: "judge-broadcast",
        label: "Спросить судью / Синтезировать ответы",
        description: "Сравнить результаты моделей и выбрать лучшее решение",
        keywords: ["judge", "synthesize", "судья", "синтез", "сравнить"],
        leftSection: <Scales size={15} weight="duotone" />,
        onClick: () => workbench.judgeDialog.current?.(),
      },
      {
        id: "open-project",
        label: "Открыть папку проекта",
        description: "Переключить активную рабочую директорию",
        keywords: ["project", "folder", "workspace", "проект", "папка"],
        leftSection: <FolderOpen size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("open-project")}</Kbd>,
        onClick: () => void workbench.pickProject(),
      },
      {
        id: "open-terminal",
        label: "Открыть встроенный терминал",
        description: "Показать или скрыть интерактивную оболочку",
        keywords: ["terminal", "shell", "терминал"],
        leftSection: <TerminalWindow size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("open-terminal")}</Kbd>,
        onClick: () => {
          workbench.toggleTerminalDrawer();
        },
      },
      {
        id: "toggle-ui-layout",
        label: "Переключить вид: Единый / Классические сплиты",
        description: "Смена между режимом агента и многооконным Dockview",
        keywords: ["layout", "classic", "agent", "вид", "сплиты"],
        leftSection: <Columns size={15} weight="duotone" />,
        onClick: () => {
          const cur = workbench.store.getState().uiMode;
          workbench.setUiMode(cur === "agent" ? "classic" : "agent");
        },
      },
      {
        id: "toggle-theme",
        label: "Переключить тему: Светлая / Тёмная",
        description: "Быстрое переключение оформления интерфейса",
        keywords: ["theme", "dark", "light", "тема", "тёмная", "светлая"],
        leftSection: <Sun size={15} weight="duotone" />,
        onClick: () => toggleColorScheme(),
      },
      {
        id: "theme-light",
        label: "Тема: Светлая",
        description: "Закрепить светлую тему оформления",
        leftSection: <Sun size={15} weight="regular" />,
        onClick: () => setColorSchemePreference("light"),
      },
      {
        id: "theme-dark",
        label: "Тема: Тёмная",
        description: "Закрепить тёмную тему оформления",
        leftSection: <Moon size={15} weight="regular" />,
        onClick: () => setColorSchemePreference("dark"),
      },
      {
        id: "theme-system",
        label: "Тема: Как в системе",
        description: "Автоматически подстраиваться под тему macOS / Windows",
        leftSection: <Desktop size={15} weight="regular" />,
        onClick: () => setColorSchemePreference("auto"),
      },
      {
        id: "open-settings",
        label: "Настройки",
        description: "Внешний вид и рабочий интерфейс",
        keywords: ["preferences", "settings", "параметры"],
        leftSection: <GearSix size={15} />,
        rightSection: <Kbd>{formatShortcut("open-settings")}</Kbd>,
        onClick: () => workbench.openSettings(),
      },
      {
        id: "open-providers",
        label: "Подключения",
        description: "Управление CLI-агентами, Ollama, LM Studio и своими командами",
        keywords: ["providers", "connections", "модели", "провайдеры"],
        leftSection: <PlugsConnected size={15} weight="duotone" />,
        onClick: () => workbench.openProviders(),
      },
      {
        id: "open-rules",
        label: "Правила маршрутизации",
        description: "Выбор провайдера по тегу, расширению файла или объёму контекста",
        keywords: ["rules", "routing", "правила", "маршрутизация"],
        leftSection: <SlidersHorizontal size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("open-rules")}</Kbd>,
        onClick: () => workbench.openRules(),
      },
      {
        id: "open-usage",
        label: "Статистика и скорость моделей",
        description: "Первый ответ, токены, стоимость и распределение по усилиям",
        keywords: ["usage", "stats", "tokens", "ttft", "статистика", "токены"],
        leftSection: <ChartBar size={15} weight="duotone" />,
        onClick: () => workbench.openUsage(),
      },
      {
        id: "open-shortcuts",
        label: "Горячие клавиши и команды через /",
        description: "Справка по всем сочетаниям клавиш",
        keywords: ["shortcuts", "slash", "keys", "клавиши", "справка", "команды"],
        leftSection: <Keyboard size={15} weight="duotone" />,
        rightSection: <Kbd>{formatShortcut("shortcuts")}</Kbd>,
        onClick: () => workbench.openShortcuts(),
      },
      ...(onCheckForUpdates ? [{
        id: "check-for-updates",
        label: "Проверить обновления",
        description: "Проверить наличие новой версии Uya",
        keywords: ["update", "обновления"],
        leftSection: <ArrowClockwise size={15} weight="duotone" />,
        onClick: () => void onCheckForUpdates(),
      }] : []),
    ];
    const draftActions = new Set(["attach-files", "new-thread", "open-prompts", "toggle-left-sidebar",
      "toggle-theme", "theme-light", "theme-dark", "theme-system", "open-settings", "open-shortcuts"]);
    if (browserOnly) groups.length = 0;
    groups.unshift({ group: "Действия", actions: browserOnly ? actionItems.filter((item) => draftActions.has(item.id)) : actionItems });
    if (isAgent) groups.push({
      group: "Быстрые шаблоны",
      actions: starters.map(({ title, text, icon: Icon }, index) => ({
        id: "starter-" + index, label: title, description: "Добавить шаблон в черновик", keywords: ["шаблон", "prompt"],
        leftSection: <Icon size={16} weight="duotone" />, onClick: () => workbench.insertInComposer(text),
      })),
    });
    return groups;
  }, [
    uiMode, workMode, leadProviderId, leadModel, leadEffort, modePaneId, chatMode, chatModes,
    activePane, activeProvider, chatPanes, checkpoints, dock.activePaneId, gitBranch,
    canFindInChat, onCheckForUpdates, onOpenQuickOpen, providers, verifyPresets, workbench, workspace, dirtyPatches,
  ]);

  return (
    <Spotlight
      actions={actions}
      shortcut={null}
      nothingFound="Команды не найдены."
      highlightQuery
      scrollable
      maxHeight={400}
      onSpotlightOpen={() => setOpened(true)}
      onSpotlightClose={() => setOpened(false)}
      searchProps={{
        leftSection: <MagnifyingGlass size={15} />,
        placeholder: browserOnly ? "Найти действие или шаблон…" : "Введите команду, модель или шаблон…",
      }}
    />
  );
}
