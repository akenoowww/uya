import { HintTooltip } from "./Tooltip";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ActionIcon, Button, Menu, Modal, Popover, Textarea, TextInput, UnstyledButton } from "@mantine/core";
import { ArrowSquareOut, Brain, CaretDown, Check, ClockCounterClockwise, Command, FileText,
  GitFork, ListChecks, MagnifyingGlass, NotePencil, PuzzlePiece, Robot, TerminalWindow, X } from "@phosphor-icons/react";
import type { Provider, RunDetail } from "@ide/protocol";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { compactTranscript, nativeCatalog, nativeCommandList } from "../agentActivity";
import { resumeIdFor } from "../nativeCli";
import { ContextUsage } from "./ContextUsage";
import { errorMessage } from "../bridge";
import { formatRelativeAge, isSubagentConversation, resolveAccessMode } from "../workbenchStore";
import type { WorkbenchState, estimateContextBudget } from "../workbenchStore";
import { parseSlashInvocation } from "../slashCommands";
import { chatAccess } from "../sessionControls";
import { ProviderIcon } from "./ProviderIcon";

type Panel = NonNullable<WorkbenchState["agentPanel"]>;
type ToolsProps = {
  lead?: Provider;
  runs: RunDetail[];
  budget: ReturnType<typeof estimateContextBudget>;
  compare: boolean;
};
type ToolPanel = Exclude<Panel, "context">;
const titles: Record<ToolPanel, string> = {
  sessions: "История чатов", commands: "Команды CLI", skills: "Навыки проекта и CLI",
  agents: "Агент CLI", compact: "Перенести контекст",
};
function focusComposer() {
  requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());
}

export function SessionTools({ lead, runs, budget, compare }: ToolsProps) {
  const { store, openNativeCli, openProviders, startNewThread, forkAgentThread, setPlanMode } = useWorkbench();
  const panel = useWorkbenchState((s) => s.agentPanel);
  const providers = useWorkbenchState((s) => s.providers);
  const plan = useWorkbenchState((s) => s.planMode);
  const agent = useWorkbenchState((s) => s.cliAgent);
  const open = (agentPanel: Panel) => store.setState({ agentPanel });
  const cli = providers.filter((provider) => provider.available && provider.terminal && provider.command);
  const canLaunch = lead && cli.some((p) => p.id === lead.id) && !compare;
  const resumable = canLaunch && resumeIdFor(lead, runs);
  const picker = panel && panel !== "context" && panel !== "compact" ? panel : undefined;
  const menu = (
    <Menu position="top-end" withinPortal width={280} offset={7} onOpen={() => {
      if (picker) store.setState({ agentPanel: undefined });
    }}>
      <Menu.Target>
        <HintTooltip side="top" label="CLI, команды и сеансы" shortcut="/cli">
          <UnstyledButton type="button" className="composer-select-trigger native-trigger"
            aria-label="CLI, команды и сеансы">
            <TerminalWindow size={16} /><span>{agent && !compare ? agent : "CLI"}</span><CaretDown size={10} />
          </UnstyledButton>
        </HintTooltip>
      </Menu.Target>
      <Menu.Dropdown className="native-dropdown">
        <Menu.Label>Интерактивный терминал</Menu.Label>
        {canLaunch && <Menu.Item onClick={() => openNativeCli(lead.id)} leftSection={<ProviderIcon providerId={lead.id} size={16} framed={false} />}
          rightSection={<code>/cli</code>}>Открыть {lead.name}</Menu.Item>}
        {resumable && <Menu.Item onClick={() => openNativeCli(lead.id, "resume")} leftSection={<ClockCounterClockwise size={16} />}>
          Продолжить сеанс в CLI
        </Menu.Item>}
        {canLaunch && <Menu.Item leftSection={<TerminalWindow size={16} />} onClick={() => openNativeCli(lead.id, "new")}>Новый терминал {lead.name}</Menu.Item>}
        {cli.filter((p) => !canLaunch || p.id !== lead.id).map((p) => <Menu.Item key={p.id}
          leftSection={<ProviderIcon providerId={p.id} size={15} framed={false} />} onClick={() => openNativeCli(p.id)}>
          Открыть {p.name}</Menu.Item>)}
        {!cli.length && <Menu.Item leftSection={<ArrowSquareOut size={15} />} onClick={openProviders}>Подключить CLI…</Menu.Item>}
        <div className="permission-footnote">В терминале действуют настройки и права самого CLI.</div>
        <Menu.Divider />
        <Menu.Label>Инструменты чата</Menu.Label>
        {!compare && <Menu.Item leftSection={<Command size={16} />} rightSection={<code>/commands</code>} onClick={() => open("commands")}>Команды</Menu.Item>}
        {!compare && <Menu.Item leftSection={<Robot size={16} />} rightSection={<code>/agent</code>} onClick={() => open("agents")}>Выбор агента</Menu.Item>}
        <Menu.Item leftSection={<PuzzlePiece size={16} />} rightSection={<code>/skills</code>} onClick={() => open("skills")}>Навыки</Menu.Item>
        {!compare && <Menu.Item leftSection={<Brain size={16} />} rightSection={<code>/compact</code>}
          disabled={!runs.some(({ run }) => run.status === "succeeded") || runs.some(({ run }) => run.status === "running")}
          onClick={() => open("compact")}>Сжать контекст</Menu.Item>}
        <Menu.Item leftSection={<ListChecks size={16} />} rightSection={<code>/plan</code>} onClick={() => setPlanMode(!plan)}>
          {plan ? "Выйти из плана" : "Планирование"}</Menu.Item>
        <Menu.Divider />
        <Menu.Item leftSection={<ClockCounterClockwise size={16} />} rightSection={<code>/resume</code>} onClick={() => open("sessions")}>Открыть чат</Menu.Item>
        <Menu.Item leftSection={<NotePencil size={16} />} onClick={startNewThread}>Новый чат</Menu.Item>
        {!compare && runs.length > 0 && <Menu.Item leftSection={<GitFork size={16} />} onClick={() => void forkAgentThread()}>Создать ветку чата</Menu.Item>}
      </Menu.Dropdown>
    </Menu>
  );
  return <>
    <Popover position="top-end" withinPortal opened={!!picker} withRoles={false} width={410} offset={7} closeOnEscape={false}
      middlewares={{
        flip: { padding: 10 },
        shift: { padding: 10 },
        size: { padding: 10, apply({ availableHeight, elements }) {
          elements.floating.style.setProperty("--session-height", `${Math.max(0, availableHeight)}px`);
        } },
      }}
      preventPositionChangeWhenVisible={false} transitionProps={{ duration: 90 }}
      onDismiss={() => { if (picker) store.setState({ agentPanel: undefined }); }}>
      <Popover.Target><span className="session-trigger">{menu}</span></Popover.Target>
      {picker && <SessionPanel key={picker} panel={picker} lead={lead} runs={runs} compare={compare} />}
    </Popover>
    <ContextUsage providerId={lead?.id} runs={runs} budget={budget} compare={compare} fromCommand={panel === "context"} />
    {panel === "compact" && <SessionPanel panel="compact" lead={lead} runs={runs} compare={compare} />}
  </>;
}

function SessionPanel({ panel, lead, runs, compare }: Omit<ToolsProps, "budget"> & { panel: ToolPanel }) {
  const workbench = useWorkbench();
  const { store, attachFile, openFileInApp, openNativeCli, refreshCliCatalog, setCliAgent, openThread } = workbench;
  const root = useWorkbenchState((s) => s.workspace?.path);
  const bridge = useWorkbenchState((s) => s.bridge);
  const cliAgent = useWorkbenchState((s) => s.cliAgent);
  const history = useWorkbenchState((s) => s.allConversations.length ? s.allConversations : s.conversations);
  const active = useWorkbenchState((s) => s.activeConversationId);
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<string[]>();
  const [error, setError] = useState("");
  const [entry, setEntry] = useState(cliAgent ?? "");
  const [handoff, setHandoff] = useState(() => panel === "compact" ? compactTranscript(runs) : "");
  const close = () => store.setState({ agentPanel: undefined });
  const cached = useWorkbenchState((s) => s.cliCatalog);
  const isolated = useWorkbenchState((s) => resolveAccessMode(lead, chatAccess(s), !!root) === "isolated");
  const [discovering, setDiscovering] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel === "compact") return;
    const frame = requestAnimationFrame(() => {
      const node = picker.current;
      (node?.querySelector<HTMLInputElement>("input") ?? node)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [panel]);
  const info = !compare && !isolated && lead && root ? nativeCatalog(runs, lead.id, root, cached) : undefined;
  const canChoose = !compare && !!lead && ["antigravity", "claude"].includes(lead.id);
  const filter = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const list = history.filter((row) => row.workspacePath === (root ?? null) && !isSubagentConversation(row)
    && filter(row.title + " " + (row.providerName ?? row.providerId)));
  const commands = nativeCommandList(info).filter((item) => filter(item.name + " " + (item.description ?? "")));
  useEffect(() => {
    const providerId = lead?.id;
    if (!["commands", "skills", "agents"].includes(panel) || !bridge || !root || !providerId || isolated || compare ||
      !["codex", "claude", "antigravity"].includes(providerId)) return;
    let current = true;
    setDiscovering(true);
    void refreshCliCatalog().catch((reason) => { if (current) setError(errorMessage(reason)); })
      .finally(() => { if (current) setDiscovering(false); });
    return () => { current = false; };
  }, [panel, lead?.id, bridge, root, isolated, compare, refreshCliCatalog]);
  useEffect(() => {
    if (panel !== "skills" || !root || !bridge) return;
    let current = true;
    void bridge.rpc("workspace.files", { workspacePath: root, query: "SKILL.md", limit: 200 })
      .then((paths) => { if (current) setFiles(paths.filter((p) => /(^|\/)SKILL\.md$/i.test(p))); })
      .catch((reason) => { if (current) { setError(errorMessage(reason)); setFiles([]); } });
    return () => { current = false; };
  }, [panel, bridge, root]);
  function chooseAgent(value: string) {
    if (!workbench.setCliAgent(value)) { setError("Проверьте имя агента CLI."); return; }
    close();
    focusComposer();
  }
  function insertNative(name: string) {
    if (parseSlashInvocation("/" + name)) {
      setError("Эта команда занята в Uya. Откройте интерактивный CLI, чтобы вызвать её там.");
      return;
    }
    const text = store.getState().composer;
    store.setState({ composer: "/" + name + " " + text, template: null, agentPanel: undefined });
    focusComposer();
  }
  const openButton = !compare && lead?.terminal && lead.command && (
    <Button variant="light" leftSection={<TerminalWindow size={16} />} onClick={() => { if (openNativeCli(lead.id)) close(); }}>
      Открыть {lead.name}
    </Button>
  );
  function onPickerKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      focusComposer();
      return;
    }
    if (panel === "agents" || !["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".session-rows button:enabled"));
    const input = event.currentTarget.querySelector("input");
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (!buttons.length || (event.target !== input && index < 0)) return;
    if (event.key === "Enter") {
      if (event.target !== input) return;
      event.preventDefault();
      buttons[0].click();
      return;
    }
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
    (buttons[next] ?? input)?.focus();
  }
  const search = <TextInput className="session-search" placeholder="Поиск" aria-label="Поиск" value={query}
    leftSection={<MagnifyingGlass size={16} />} onChange={(e) => {
      // Keep the search field still when filtering a bottom-anchored picker.
      const node = picker.current;
      if (!query && node) node.style.minHeight = `min(${node.offsetHeight}px, var(--session-height))`;
      setQuery(e.currentTarget.value);
    }} />;
  const content = (
    <div className="session-body">
      {error && <div role="alert" className="uya-approval-error">{error}</div>}
      {discovering && <p role="status">Запрашиваю список у {lead?.name}…</p>}
      {panel === "sessions" && <>
        <div className="session-rows">{list.map((row) => <button key={row.id} type="button" onClick={() => {
          close();
          void openThread(row);
        }}>
          <ProviderIcon providerId={row.providerId} size={17} framed={false} />
          <span>{row.title}<small>{row.providerName ?? row.providerId} · {formatRelativeAge(row.lastRunAt)}</small></span>
          {row.id === active && <Check size={15} />}
        </button>)}</div>
        {!list.length && <p>Подходящих чатов в проекте нет.</p>}
      </>}
      {panel === "agents" && <>
        {canChoose ? <>
          <p>{lead.name} запустит выбранного агента со следующего сообщения. Используйте точное имя из CLI. В изоляции агент проекта отключён.</p>
          <TextInput data-autofocus label="Имя агента" placeholder="По умолчанию" value={entry} maxLength={96}
            onChange={(e) => setEntry(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); chooseAgent(entry); } }} />
          <div className="session-rows">{info?.agents?.map((name) =>
            <button key={name} type="button" onClick={() => chooseAgent(name)}><Robot size={16} /><span>{name}</span>{cliAgent === name && <Check size={15} />}</button>)}</div>
          <div className="session-buttons"><Button variant="subtle" onClick={() => { setCliAgent(); close(); }}>По умолчанию</Button>
            <Button onClick={() => chooseAgent(entry)}>Применить</Button></div>
        </> : <><p>Выбор по имени в чате доступен для Claude Code и Antigravity. У других провайдеров используйте собственное меню CLI.</p>{openButton}</>}
      </>}
      {panel === "commands" && <>
        <div className="session-rows">{commands.map((item) => <button key={item.name} type="button" onClick={() => insertNative(item.name)}>
          <Command size={15} /><span>/{item.name} {item.hint}<small>{item.description}</small></span></button>)}</div>
        {!discovering && !commands.length && <p>{query ? "Совпадений нет." : "CLI пока не передал список команд. Собственное меню провайдера доступно в терминале."}</p>}
        {openButton}
      </>}
      {panel === "skills" && <>
        {info?.skills?.length ? <div className="session-rows">{info.skills.filter(filter).map((skill) =>
          <button type="button" key={skill} onClick={() => insertNative(skill)}><PuzzlePiece size={16} /><span>/{skill}<small>Навык CLI</small></span></button>)}</div> : null}
        {!root ? <p>Выберите проект для поиска SKILL.md.</p> : !files ? <p>Ищу навыки проекта…</p>
          : files.length ? <>
            <p>Откройте инструкцию для просмотра или добавьте её в контекст следующего сообщения.</p>
            <div className="session-rows">{files.filter(filter).map((path) => <div className="skill-row" key={path}>
              <button type="button" onClick={() => { close(); openFileInApp(path); }}>
                <FileText size={16} /><span>{path.split("/").at(-2) ?? path}<small>{path}</small></span>
              </button>
              <Button size="compact-xs" variant="light" onClick={() => { attachFile(path); close(); focusComposer(); }}>В контекст</Button>
            </div>)}</div>
          </> : <p>В доступных файлах проекта нет SKILL.md. Личные навыки можно вызвать из CLI.</p>}
        {openButton}
      </>}
      {panel === "compact" && <>
        <p>Новый чат получит эту локальную выжимку как вложение. Исходная переписка останется в истории. Проверьте текст перед переносом.</p>
        <Textarea label="Контекст нового чата" autosize minRows={5} maxRows={12} value={handoff} maxLength={16000}
          onChange={(e) => setHandoff(e.currentTarget.value)} />
        <div className="session-buttons">
          <Button variant="subtle" onClick={close}>Отмена</Button>
          <Button disabled={!handoff.trim() || compare || runs.some(({ run }) => run.status === "running")} onClick={() => {
            const before = store.getState();
            if (before.activeConversationId !== active || before.workspace?.path !== root) return;
            if (before.attachments.length || before.fileAttachments.length || before.mediaAttachments.length || before.selection || before.contextPaths.length) {
              setError("Сначала отправьте или уберите текущие вложения, чтобы не потерять их."); return;
            }
            workbench.startNewThread();
            if (store.getState().activeConversationId !== active) {
              store.setState({ agentPanel: undefined, attachments: [{ path: "Контекст предыдущего чата", text: handoff.trim() }] });
            }
          }}>Перенести в новый чат</Button>
        </div>
      </>}
    </div>
  );
  if (panel === "compact") {
    return <Modal opened centered title={titles[panel]} onClose={close} size={480} className="session-dialog"
      closeButtonProps={{ "aria-label": "Закрыть" }}>{content}</Modal>;
  }
  return <Popover.Dropdown className="session-picker" role="region" aria-label={titles[panel]}
    ref={picker} tabIndex={-1} onKeyDown={onPickerKeyDown}>
    <header>
      <strong>{titles[panel]}</strong>
      <ActionIcon size="sm" aria-label="Закрыть" variant="subtle" color="gray"
        onClick={() => { close(); focusComposer(); }}><X size={14} /></ActionIcon>
    </header>
    {panel !== "agents" && search}
    {content}
  </Popover.Dropdown>;
}
