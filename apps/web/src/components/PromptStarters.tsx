import { useState } from "react";
import { Button, Group, Modal, SegmentedControl, Text, TextInput } from "@mantine/core";
import {
  ArrowUpLeft, Bug, Code, FileText, Flask, GitDiff, ListChecks, MagnifyingGlass,
  PaintBrush, Path, RocketLaunch, TreeStructure, X,
} from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { PromptLibrary } from "../PromptLibrary";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

// These are editable instructions. Picking a starter never sends data, changes
// access, attaches anything or starts a command.
export const starters = [
  {
    title: "Составить план", icon: ListChecks, tone: "indigo",
    text: "Разбей задачу на небольшие шаги. Для каждого укажи ожидаемый результат, риски и способ проверки. Сначала предложи план без правок.\n\nЗадача: ",
  },
  {
    title: "Проверить код", icon: Code, tone: "teal",
    text: "Проведи ревью кода. Сначала перечисли ошибки и регрессии по важности. Для каждой укажи место, пример сбоя и минимальное исправление. Отдельно отметь недостающие тесты.\n\nЧто проверить: ",
  },
  {
    title: "Найти ошибку", icon: Bug, tone: "orange",
    text: "Помоги воспроизвести и локализовать ошибку. Отдели наблюдения от гипотез, предложи минимальную правку и тест, который поймает регрессию.\n\nОжидаемое поведение: \nЧто происходит: \nШаги воспроизведения: ",
  },
  {
    title: "Написать тесты", icon: Flask, tone: "violet",
    text: "Подбери тесты для основного сценария, граничных значений и сбоев. Используй принятый в проекте стиль, проверь результат и укажи команду запуска.\n\nЧто тестируем: ",
  },
  {
    title: "Разобраться в проекте", icon: TreeStructure, tone: "teal",
    text: "Составь короткий путеводитель по проекту. Найди точку входа, основные модули и связи между ними. Проследи один пользовательский сценарий от интерфейса до данных. Приведи ссылки на файлы и объясни, как запустить проект.",
  },
  {
    title: "Улучшить интерфейс", icon: PaintBrush, tone: "violet",
    text: "Пройди путь пользователя от первого действия до результата. Найди места, где непонятно, что делать дальше. Предложи конкретные изменения компоновки, текста и управления с клавиатуры. Учти загрузку, ошибки, пустые состояния и узкие окна.\n\nСценарий: ",
  },
  {
    title: "Сравнить решения", icon: Path, tone: "indigo",
    text: "Предложи два подхода к задаче и сравни их по сложности, стоимости поддержки и рискам. Объясни, что повлияет на выбор, и предложи минимальный эксперимент для проверки.\n\nЗадача: ",
  },
  {
    title: "Ускорить приложение", icon: RocketLaunch, tone: "orange",
    text: "Разберись, где приложение тратит больше всего времени. Опиши воспроизводимый замер, предложи одну оптимизацию и сравни результаты до и после в одинаковых условиях.\n\nМедленный сценарий: ",
  },
  {
    title: "Описать изменения", icon: GitDiff, tone: "teal",
    text: "Изучи изменения Git и составь описание для ревью. Укажи причину, поведение до и после, риски и шаги проверки. Отдельно отметь проверки, которые ещё нужно выполнить. Не создавай коммит.",
  },
  {
    title: "Обновить документацию", icon: FileText, tone: "indigo",
    text: "Сверь документацию с реализацией. Обнови инструкции и добавь короткий проверяемый пример. Отметь ограничения и частые ошибки.\n\nРаздел: ",
  },
] as const;

export function PromptStarters() {
  const { insertInComposer } = useWorkbench();
  const workMode = useWorkbenchState((state) => state.workMode);
  const hasChanges = useWorkbenchState((state) => state.gitChangeCount > 0);
  const items = [workMode === "race" ? starters[6] : starters[0], hasChanges ? starters[8] : starters[1], starters[2], starters[3]];
  return (
    <div className="starter-row" role="group" aria-label="Быстрые шаблоны">
      {items.map(({ title, icon: Icon, text, tone }) => (
        <button type="button" key={title} title={text.trim()} onClick={() => insertInComposer(text)}>
          <Icon size={17} weight="duotone" data-tone={tone} aria-hidden="true" />
          {title}
        </button>
      ))}
    </div>
  );
}

function StarterList() {
  const { insertInComposer } = useWorkbench();
  const hasText = useWorkbenchState((state) => Boolean(state.composer.trim()));
  const [query, setQuery] = useState("");
  const filter = query.toLocaleLowerCase().trim();
  const items = starters.filter((item) => (item.title + " " + item.text).toLocaleLowerCase().includes(filter));
  return <>
    <TextInput
      data-autofocus aria-label="Поиск шаблонов" placeholder="Поиск по названию и тексту"
      leftSection={<MagnifyingGlass size={16} />} size="sm" value={query}
      onChange={(event) => setQuery(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && items.length === 1) insertInComposer(items[0].text);
        if (event.key === "Escape" && query) {
          event.stopPropagation();
          setQuery("");
        }
      }}
      rightSectionPointerEvents="auto"
      rightSection={query && <button type="button" className="starter-clear" aria-label="Очистить поиск"
        onClick={() => setQuery("")}><X size={15} /></button>}
    />
    <div className="starter-grid">
      {items.map(({ title, icon: Icon, text, tone }) => (
        <button key={title} type="button" onClick={() => insertInComposer(text)}>
          <Icon size={20} weight="duotone" data-tone={tone} aria-hidden="true" />
          <strong>{title}</strong>
          <ArrowUpLeft size={14} aria-hidden="true" />
          <span>{text}</span>
        </button>
      ))}
      {!items.length && <Text size="sm" c="dimmed" role="status" py="xl">Такого шаблона нет. Попробуйте другое слово.</Text>}
    </div>
    <Text size="xs" c="dimmed">{hasText ? "Шаблон добавится в конец черновика." : "Шаблон можно отредактировать в поле ввода."}</Text>
  </>;
}

export function AgentPromptLibrary() {
  const { store, applyPrompt } = useWorkbench();
  const { open, rpc, root, refreshKey } = useWorkbenchState(useShallow((state) => ({
    open: state.promptLibraryOpen, rpc: state.bridge?.rpc, root: state.workspace?.path ?? null, refreshKey: state.refreshKey,
  })));
  const [section, setSection] = useState("built-in");
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const close = () => {
    setConfirm(false);
    setEditing(false);
    store.setState({ promptLibraryOpen: false });
  };
  return (
    <Modal opened={open} title="Библиотека промптов" size="44rem" returnFocus={false}
      onClose={() => editing ? setConfirm(true) : close()}
      closeButtonProps={{ "aria-label": "Закрыть библиотеку" }}>
      <div className="starter-dialog">
        {rpc && <SegmentedControl value={section} onChange={setSection} disabled={editing}
          data={[{ value: "built-in", label: "Готовые шаблоны" }, { value: "saved", label: "Мои промпты" }]} />}
        {confirm && <Group justify="space-between" role="alert">
          <Text size="sm">Отменить правки шаблона?</Text>
          <Group gap="xs">
            <Button variant="default" onClick={() => setConfirm(false)}>Вернуться</Button>
            <Button color="red" onClick={close}>Не сохранять</Button>
          </Group>
        </Group>}
        {!rpc || section === "built-in" ? <StarterList /> : <>
          <Text size="xs" c="dimmed">В чат добавится только текст. Модель, режим и доступ останутся прежними.</Text>
          <PromptLibrary root={root} api={rpc} refreshKey={refreshKey} onUse={applyPrompt} onEditing={setEditing} />
        </>}
      </div>
    </Modal>
  );
}
