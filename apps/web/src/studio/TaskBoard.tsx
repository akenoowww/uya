import { useCallback, useEffect, useRef, useState } from "react";
import { Checkbox } from "@mantine/core";
import {
  ArrowClockwise, ArrowLeft, ArrowSquareOut, Check, CheckCircle, Circle, CircleHalf,
  ChatCircle, ClipboardText, Eye, FloppyDisk, GitBranch, Lightning, Link, LockSimple, MagnifyingGlass,
  PencilSimple, Play, Plus, Robot, ShieldCheck, Stop, Trash, Wrench, X,
} from "@phosphor-icons/react";
import type {
  BoardTask, Provider, TaskBoardSnapshot, TaskColumn, TaskDraft, TaskPhase, TaskWorkflow,
} from "@ide/protocol";
import { errorMessage, type Bridge } from "../bridge";
import { formatCostUsd, formatDurationCompact } from "../formatters";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { isImeComposing } from "../workbenchStore";
import { TaskLive } from "./TaskLive";
import { RunTranscript } from "./Activity";
import { taskChatText, taskTextFields } from "./taskText";
import "./tasks.css";

const lanes = [
  { id: "todo", name: "В очереди", icon: Circle, hint: "Создайте задачу или выберите сценарий" },
  { id: "doing", name: "В работе", icon: CircleHalf, hint: "Перетащите задачу или запустите агента" },
  { id: "review", name: "На проверке", icon: Eye, hint: "Здесь появятся результаты автопилота" },
  { id: "done", name: "Готово", icon: CheckCircle, hint: "Перенесите сюда принятые задачи" },
] as const;
const phases: Record<TaskPhase, string> = {
  plan: "План", execute: "Выполнение", review: "Ревью", verify: "Проверка", repair: "Исправление",
};
const starters = [
  { mode: "read-only", icon: ClipboardText, name: "Разобрать задачу", note: "План и анализ без правок" },
  { mode: "agent", icon: Wrench, name: "Внести изменения", note: "Агент, ревью и проверка" },
  { mode: "review", icon: ShieldCheck, name: "Проверить код", note: "Независимое ревью Git diff" },
] as const;
type Mode = TaskWorkflow["mode"];
type Edit = { previous?: BoardTask; draft: TaskDraft };
type Panel = { onClose?: () => void; onDirty?: (dirty: boolean) => void };
type Actions = {
  busy: boolean;
  run: (action: () => Promise<void>) => void;
  update: (change: (board: TaskBoardSnapshot) => TaskBoardSnapshot) => void;
  root: string;
  bridge: Bridge;
};
const ref = (task: BoardTask) => ({ id: task.id, revision: task.revision });
const usable = (provider: Provider) => provider.structured && provider.available;
const names = (providers: Provider[], id?: string) => providers.find((p) => p.id === id)?.name ?? id ?? "Вручную";

function defaultModel(provider?: Provider) {
  return provider?.kind === "runtime" ? provider.models?.[0] : provider?.defaultModel;
}

function WorkflowModel({ label, provider, value, onChange }: {
  label: string; provider?: Provider; value?: string; onChange: (model?: string) => void;
}) {
  const fallback = defaultModel(provider);
  const hint = fallback ? "По умолчанию · " + fallback : "По умолчанию";
  const models = provider?.models;
  return <label>{label}
    {models?.length ? <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{hint}</option>
      {value && !models.includes(value) && <option value={value}>{value} · вне списка</option>}
      {models.map((model) => <option key={model} value={model}>{model}</option>)}
    </select> : <input value={value ?? ""} maxLength={256} placeholder={hint}
      onChange={(e) => onChange(e.target.value || undefined)} />}
  </label>;
}

function mergeTask(board: TaskBoardSnapshot, saved: BoardTask): TaskBoardSnapshot {
  const current = board.tasks.find((task) => task.id === saved.id);
  if (current && current.revision >= saved.revision) return board;
  const tasks = current ? board.tasks.map((task) => task.id === saved.id ? saved : task) : [saved, ...board.tasks];
  return { ...board, tasks };
}

function preset(mode: Mode, providers: Provider[], command?: string): TaskWorkflow {
  const provider = providers.find((p) => usable(p) && (mode !== "agent" || p.supportedModes?.includes("agent")));
  const reviewer = mode === "agent" && provider ? providers.find((p) => usable(p) && p.id !== provider.id) : undefined;
  return {
    mode, providerId: provider?.id, reviewerId: reviewer?.id, plan: mode !== "review",
    verifyCommand: mode === "agent" ? command : undefined,
    maxRepairs: mode === "agent" && (reviewer || command) ? 1 : 0, minutes: 15,
  };
}

function blockedBy(task: TaskDraft, board: TaskBoardSnapshot) {
  return board.tasks.filter((t) => task.dependsOn.includes(t.id) && t.column !== "done");
}

function TaskEditor({ edit, board, actions, onSave, back, onDirty }: Panel & {
  edit: Edit; board: TaskBoardSnapshot; actions: Actions; onSave: (task: BoardTask) => void; back: () => void;
}) {
  const providers = useWorkbenchState((s) => s.providers).filter(usable);
  const presets = useWorkbenchState((s) => s.verifyPresets);
  const arena = useWorkbenchState((s) => s.activeArena);
  const slots = arena?.status === "active" && arena.workspacePath === actions.root
    ? arena.slots.filter((slot) => !["discarded", "applied"].includes(slot.status)) : [];
  const [draft, setDraft] = useState(edit.draft);
  const [discard, setDiscard] = useState(false);
  const [template, setTemplate] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState("");
  const [name, setName] = useState("");
  const dirty = draft !== edit.draft || !!name.trim();
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [onDirty, dirty]);
  const selectedSlot = draft.arena && draft.arena.arenaId !== arena?.id ? "unavailable" : draft.arena?.arenaSlotId ?? "";
  const { root: workspacePath, bridge, busy, run, update } = actions;
  const w = draft.workflow;
  const change = (patch: Partial<TaskDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const configure = (patch: Partial<TaskWorkflow>) => {
    setTemplate("");
    const next = { ...w, ...patch };
    if (next.reviewerId === next.providerId) next.reviewerId = undefined;
    if (next.providerId !== w.providerId) next.model = undefined;
    if (next.reviewerId !== w.reviewerId) next.reviewerModel = undefined;
    if (!next.reviewerId && !next.verifyCommand?.trim()) next.maxRepairs = 0;
    change({ workflow: next });
  };
  const workflow = { ...w, verifyCommand: w.verifyCommand?.trim() || undefined };
  const candidates = providers.filter((p) => w.mode !== "agent" || p.supportedModes?.includes("agent"));
  const other = board.tasks.filter((t) => t.id !== edit.previous?.id);
  const saved = board.templates.find((t) => t.id === template);
  function saveTemplate() {
    if (!name.trim()) return;
    run(async () => {
      const result = await bridge.rpc("tasks.saveTemplate", { workspacePath, name, workflow });
      update((current) => current.templates.some((item) => item.id === result.id)
        ? current : { ...current, templates: [...current.templates, result] });
      setSaving(false);
      setName("");
      setTemplate(result.id);
    });
  }
  return <form className="ut-form" onKeyDown={(e) => {
    if (e.key === "Enter" && isImeComposing(e)) e.preventDefault();
  }} onSubmit={(e) => {
    e.preventDefault();
    run(async () => onSave(await bridge.rpc("tasks.save", {
      workspacePath, task: { ...draft, workflow }, previous: edit.previous && ref(edit.previous),
    })));
  }}>
    <div className="ut-head">
      <button type="button" aria-label="Назад" disabled={busy} onClick={() => dirty ? setDiscard(true) : back()}><ArrowLeft /></button>
      <h2>{edit.previous ? "Редактирование" : "Новая задача"}</h2>
      <button className="ut-primary" disabled={busy || !draft.title.trim() || draft.description.length > 8000}><Check />Сохранить</button>
    </div>
    {discard && <div className="ut-row" role="alert">
      Отменить несохранённые правки?
      <button type="button" onClick={() => setDiscard(false)}>Вернуться</button>
      <button type="button" onClick={back}>Не сохранять</button>
    </div>}
    <div className="ut-split" inert={busy}>
      <section>
        <label>Название<input required maxLength={140} autoFocus placeholder="Что нужно сделать?" value={draft.title}
          onFocus={(event) => { if (!edit.previous && !dirty) event.currentTarget.select(); }}
          onChange={(e) => change({ title: e.target.value })} /></label>
        <label>Описание<textarea rows={7} maxLength={8000} placeholder="Контекст, ограничения и критерии готовности"
          value={draft.description} onChange={(e) => change({ description: e.target.value })} /></label>
        {draft.description.length > 8000 && <small className="ut-warn" role="alert">Сократите описание до 8 000 символов. Сейчас их {draft.description.length.toLocaleString("ru")}.</small>}
        {(!!slots.length || draft.arena) && <label>Рабочая папка<select value={selectedSlot} onChange={(e) => {
          change({ arena: arena && e.target.value ? { arenaId: arena.id, arenaSlotId: e.target.value } : undefined });
        }}>
          <option value="">Основной проект</option>
          {draft.arena && !slots.some((s) => s.id === selectedSlot) &&
            <option disabled value={selectedSlot}>Другая арена · {draft.arena.arenaId}/{draft.arena.arenaSlotId}</option>}
          {slots.map((slot) => <option key={slot.id} value={slot.id}>{slot.branch}</option>)}
        </select></label>}
        {!!other.length && <details className="ut-deps" open={draft.dependsOn.length > 0 || undefined}>
          <summary>Зависимости · {draft.dependsOn.length}</summary>
          {other.map((t) => (
            <Checkbox
              key={t.id}
              size="xs"
              className="ut-check"
              checked={draft.dependsOn.includes(t.id)}
              onChange={(e) => change({ dependsOn: e.currentTarget.checked ? [...draft.dependsOn, t.id] : draft.dependsOn.filter((id) => id !== t.id) })}
              label={<span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>{t.title}{t.column === "done" && <CheckCircle />}</span>}
            />
          ))}
        </details>}
      </section>
      <section>
        <div className="ut-row"><strong><Lightning /> Автопилот</strong>
          <select aria-label="Сценарий" value={template} onChange={(e) => {
            const selected = board.templates.find((t) => t.id === e.target.value);
            setTemplate(e.target.value);
            setDeleting("");
            if (selected) change({ workflow: selected.workflow });
            else if (e.target.value) change({ workflow: preset(e.target.value as Mode, providers, presets[0]?.command) });
          }}>
            <option value="">Сценарии</option>
            {starters.map((s) => <option key={s.mode} value={s.mode}>{s.name}</option>)}
            {board.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {saved && <button type="button" aria-label="Удалить сценарий" title="Удалить сценарий" disabled={busy}
            onClick={() => setDeleting(saved.id)}><Trash /></button>}
          <button type="button" title="Сохранить сценарий" aria-label="Сохранить сценарий" onClick={() => setSaving(!saving)}><FloppyDisk /></button>
        </div>
        {saved && saved.id === deleting && <div className="ut-row" role="alert">
          Удалить сценарий «{saved.name}»?
          <button type="button" onClick={() => setDeleting("")}>Отмена</button>
          <button type="button" className="ut-danger" disabled={busy} onClick={() => run(async () => {
            await bridge.rpc("tasks.deleteTemplate", { workspacePath, id: saved.id });
            update((current) => ({ ...current, templates: current.templates.filter((item) => item.id !== saved.id) }));
            setTemplate("");
            setDeleting("");
          })}>Удалить</button>
        </div>}
        {saving && <div className="ut-row">
          <input placeholder="Название сценария" aria-label="Название сценария" maxLength={64} value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || isImeComposing(e)) return;
              e.preventDefault();
              saveTemplate();
            }} />
          <button type="button" disabled={busy || !name.trim()} onClick={saveTemplate}>Сохранить сценарий</button>
        </div>}
        <div className="ut-options">
          <label>Режим<select value={w.mode} onChange={(e) => {
            const mode = e.target.value as Mode;
            // Changing access alone must not silently switch providers or remove a budget.
            configure({
              mode, plan: mode !== "review" && (w.mode === "review" || w.plan),
              reviewerId: mode === "review" ? undefined : w.reviewerId,
              verifyCommand: undefined, maxRepairs: 0,
            });
          }}>
            <option value="read-only">Только чтение</option>
            <option value="agent">С правками</option>
            <option value="review">Ревью Git diff</option>
          </select></label>
          <label>Исполнитель<select value={w.providerId ?? ""} onChange={(e) => configure({ providerId: e.target.value || undefined })}>
            <option value="">Без агента</option>
            {w.providerId && !candidates.some((p) => p.id === w.providerId) && <option value={w.providerId} disabled>{w.providerId} · недоступен</option>}
            {candidates.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        </div>
        {!candidates.length && <small>Нет доступных исполнителей для этого режима. Задачу можно вести вручную.</small>}
        {w.providerId && <WorkflowModel label={w.mode === "review" ? "Модель для ревью" : "Модель исполнителя"}
          provider={candidates.find((p) => p.id === w.providerId)} value={w.model}
          onChange={(model) => configure({ model })} />}
        {w.mode !== "review" && <div className="ut-options">
          <Checkbox
            size="xs"
            className="ut-check"
            label="Начать с плана"
            checked={w.plan}
            onChange={(e) => configure({ plan: e.currentTarget.checked })}
          />
          <label>Второе мнение<select value={w.reviewerId ?? ""} onChange={(e) => configure({ reviewerId: e.target.value || undefined })}>
            <option value="">Без ревью</option>
            {w.reviewerId && !providers.some((p) => p.id === w.reviewerId) && <option value={w.reviewerId} disabled>{w.reviewerId} · недоступен</option>}
            {providers.filter((p) => p.id !== w.providerId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        </div>}
        {w.reviewerId && <WorkflowModel label="Модель для ревью" provider={providers.find((p) => p.id === w.reviewerId)}
          value={w.reviewerModel} onChange={(reviewerModel) => configure({ reviewerModel })} />}
        {w.mode === "agent" && <label>Команда проверки
          <input list="ut-presets" value={w.verifyCommand ?? ""} maxLength={1024} placeholder="Оставьте пустым, чтобы пропустить"
            onChange={(e) => configure({ verifyCommand: e.target.value })} />
          <datalist id="ut-presets">{presets.map((p) => <option key={p.id} value={p.command} />)}</datalist>
        </label>}
        <div className="ut-options">
          {w.mode === "agent" && <label>Исправления<select disabled={!workflow.verifyCommand && !w.reviewerId}
            value={w.maxRepairs} onChange={(e) => configure({ maxRepairs: Number(e.target.value) })}>
            {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n || "Выкл."}</option>)}
          </select></label>}
          <label>Минут<input type="number" min={1} max={120} required value={w.minutes || ""} onChange={(e) => configure({ minutes: Number(e.target.value) })} /></label>
          <label>Бюджет, $<input type="number" placeholder="Без лимита" min={0.01} max={1000} step="0.01" value={w.budgetUsd ?? ""}
            onChange={(e) => configure({ budgetUsd: e.target.value ? Number(e.target.value) : undefined })} /></label>
        </div>
        <small>Сохранение не запускает агента. Бюджет проверяется после каждого ответа, поэтому возможен перерасход.</small>
      </section>
    </div>
  </form>;
}

function TaskDetail({ task, board, actions, edit, back, move, onClose }: {
  task: BoardTask; board: TaskBoardSnapshot; actions: Actions; edit: () => void; back: () => void;
  move: (task: BoardTask, column: TaskColumn) => void; onClose?: () => void;
}) {
  const { openHistory, insertInComposer } = useWorkbench();
  const agentLayout = useWorkbenchState((s) => s.uiMode === "agent");
  const providers = useWorkbenchState((s) => s.providers);
  const arena = useWorkbenchState((s) => s.activeArena);
  const [intent, setIntent] = useState<{ action: "delete" | "start"; revision: number } | null>(null);
  const confirm = intent?.revision === task.revision ? intent.action : null;
  const { root: workspacePath, bridge, busy, run, update } = actions;
  const active = task.outcome === "running";
  const w = task.workflow;
  const actor = (id?: string, model?: string) => {
    const fallback = defaultModel(providers.find((p) => p.id === id));
    return [names(providers, id), model || (fallback && fallback + " (по умолчанию)")].filter(Boolean).join(" · ");
  };
  const blocked = blockedBy(task, board);
  const costs = task.steps.flatMap((s) => s.estimatedCostUsd !== undefined ? [s.estimatedCostUsd] : []);
  const branch = arena?.slots.find((s) => s.arenaId === task.arena?.arenaId && s.id === task.arena?.arenaSlotId)?.branch;
  const steps = [w.plan && "План", w.mode === "review" ? "Ревью" : "Выполнение", w.reviewerId && "Ревью",
    w.verifyCommand && "Проверка", w.maxRepairs ? "Исправления × " + w.maxRepairs : "", "Приёмка"].filter(Boolean);
  const launch = () => run(async () => {
    const started = await bridge.rpc("tasks.start", { workspacePath, ...ref(task), approved: true });
    update((current) => mergeTask(current, started));
    setIntent(null);
  });
  return <>
    <div className="ut-head">
      <button aria-label="К доске" disabled={busy} onClick={back}><ArrowLeft /></button>
      <h2>Задача</h2>
      <select aria-label="Статус" disabled={active || busy || !!confirm} value={task.column} onChange={(e) => move(task, e.target.value as TaskColumn)}>
        {lanes.map((lane) => <option key={lane.id} value={lane.id}>{lane.name}</option>)}
      </select>
      {!active && <>
        <button aria-label="Редактировать" title="Редактировать" disabled={busy} onClick={edit}><PencilSimple /></button>
        <button aria-label="Удалить" title="Удалить" disabled={busy} onClick={() => setIntent({ action: "delete", revision: task.revision })}><Trash /></button>
      </>}
    </div>
    <div className="ut-split">
      <section>
        <h3>{task.title}</h3>
        {task.description && <p>{task.description}</p>}
        {agentLayout && <div className="ut-row">
          <button type="button" onClick={() => {
            onClose?.();
            insertInComposer(taskChatText(task));
          }}><ChatCircle />Добавить в чат</button>
        </div>}
        {!!task.dependsOn.length && <div className="ut-links">{task.dependsOn.map((id) => {
          const dependency = board.tasks.find((t) => t.id === id);
          return <div key={id}>{dependency?.column === "done" ? <CheckCircle /> : <LockSimple />}{dependency?.title}</div>;
        })}</div>}
        <div className="ut-box">
          <strong><Robot /> {actor(w.providerId, w.model)}</strong>
          {w.reviewerId && <span>Ревью · {actor(w.reviewerId, w.reviewerModel)}</span>}
          <small><GitBranch /> {task.arena ? branch ?? task.arena.arenaId + "/" + task.arena.arenaSlotId : "Основной проект"} · {w.mode === "agent" ? "С правками" : "Только чтение"}</small>
          <span>{steps.join(" → ")}</span>
          {w.verifyCommand && <pre>{w.verifyCommand}</pre>}
          <small>До {w.minutes} мин{w.budgetUsd ? " · бюджет $" + w.budgetUsd + " по оценке после ответа" : ""}</small>
        </div>
        {confirm && <div className="ut-callout" role="alert">
          {confirm === "delete" ? "Удалить задачу с доски? История запусков сохранится." : <>
            <strong>Разрешить автопилот?</strong>
            {w.mode === "agent" && <span>Агент сможет менять файлы в выбранной папке.</span>}
            {w.verifyCommand && <span>Команда проверки выполнится в оболочке до {1 + w.maxRepairs} раз.</span>}
            {(w.reviewerId || w.mode === "review") && <span>Рецензент получит текущий Git diff проекта, включая другие правки.</span>}
            <span>После выполнения проверьте результат вручную.</span>
          </>}
          <div className="ut-row">
            <button disabled={busy} onClick={() => setIntent(null)}>Отмена</button>
            <button className={confirm === "delete" ? "ut-danger" : "ut-primary"} disabled={busy} onClick={confirm === "start" ? launch : () => run(async () => {
              await bridge.rpc("tasks.delete", { workspacePath, ...ref(task) });
              update((current) => ({ ...current, tasks: current.tasks.filter((t) => t.id !== task.id) }));
              back();
            })}>{confirm === "delete" ? "Удалить" : "Разрешить и запустить"}</button>
          </div>
        </div>}
        {!confirm && <div className="ut-row">
          {active ? <button disabled={busy} onClick={() => run(async () => {
            await bridge.rpc("tasks.cancel", { workspacePath, id: task.id });
          })}><Stop />Остановить</button> : task.column !== "done" && <>
            {w.providerId ? <button className={task.column === "review" ? "" : "ut-primary"} disabled={busy || !!blocked.length}
              onClick={() => setIntent({ action: "start", revision: task.revision })}><Play />{task.steps.length ? "Повторить" : "Запустить"}</button>
              : <button onClick={edit}>Выбрать агента</button>}
            <button disabled={busy || !!blocked.length} className={task.column === "review" ? "ut-primary" : ""}
              onClick={() => move(task, "done")}><Check />Завершить</button>
          </>}
        </div>}
        {!!blocked.length && <small>Сначала завершите связанные задачи.</small>}
      </section>
      <section>
        <div className="ut-row"><strong>Последний запуск</strong>{!!costs.length && <small>≈ {formatCostUsd(costs.reduce((a, b) => a + b, 0))}</small>}</div>
        {task.message && <span className={task.outcome === "failed" || task.outcome === "changes" ? "ut-warn" : ""}>{task.message}</span>}
        {!task.steps.length && <small>{active ? "Подключаем исполнителя…" : "Здесь появятся ответы агентов и результаты проверок."}</small>}
        {task.steps.map((s, i) => <div key={i} className="ut-step" data-status={s.status}>
          <div className="ut-row">
            <strong>{phases[s.phase]}</strong>
            <small>{s.providerId && names(providers, s.providerId)} {s.finishedAt && " · " + formatDurationCompact(s.finishedAt - s.startedAt)}</small>
            {s.runId && <button title="Открыть историю" aria-label="Открыть историю" onClick={() => {
              void openHistory(s.runId!);
              if (!agentLayout) onClose?.();
            }}><ArrowSquareOut /></button>}
          </div>
          {s.status === "running" && s.runId && <TaskLive id={s.runId} />}
          {agentLayout && s.runId && <RunTranscript id={s.runId} />}
          {s.summary && <details open={i === task.steps.length - 1 || undefined}><summary>Отчёт</summary><pre>{s.summary}</pre></details>}
        </div>)}
      </section>
    </div>
  </>;
}

export function TaskBoard({ onClose, onDirty }: Panel) {
  const root = useWorkbenchState((s) => s.workspace?.path);
  const bridge = useWorkbenchState((s) => s.bridge);
  return root && bridge ? <Board key={root} root={root} bridge={bridge} onClose={onClose} onDirty={onDirty} /> : <div className="ut-board">Откройте папку проекта.</div>;
}

function Board({ root, bridge, onClose, onDirty }: Panel & { root: string; bridge: Bridge }) {
  const { store } = useWorkbench();
  const providers = useWorkbenchState((s) => s.providers);
  const command = useWorkbenchState((s) => s.verifyPresets[0]?.command);
  const [board, setBoard] = useState<TaskBoardSnapshot>({ tasks: [], templates: [], revision: -1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const pending = useRef(false);
  const generation = useRef(0);
  const [editing, setEditing] = useState<Edit | null>(() => {
    const seed = store.getState().taskSeed;
    if (!seed || seed.workspacePath !== root) return null;
    return { draft: {
      ...taskTextFields(seed.text), dependsOn: [], workflow: preset("read-only", providers),
    } };
  });
  useEffect(() => {
    if (store.getState().taskSeed) store.setState({ taskSeed: null });
  }, [store]);
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const pointer = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [drag, setDrag] = useState<{ card: BoardTask; target?: string; x: number; y: number }>();
  const task = board.tasks.find((t) => t.id === selected);
  const active = board.tasks.some((t) => t.outcome === "running");
  // Apply acknowledged mutations immediately. Older polls must not overwrite a saved card.
  const update: Actions["update"] = (change) => {
    generation.current++;
    setBoard(change);
  };
  const refresh = useCallback(async () => {
    const expected = generation.current;
    try {
      const result = await bridge.rpc("tasks.list", { workspacePath: root });
      if (expected !== generation.current) return;
      setBoard((previous) => previous.revision < result.revision ? result : previous);
      setReadError("");
    } catch (e) {
      if (expected === generation.current) setReadError(errorMessage(e));
    }
  }, [bridge, root]);
  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function reload() {
      await refresh();
      if (!stopped && active) timer = window.setTimeout(reload, 900);
    }
    void reload();
    return () => { stopped = true; clearTimeout(timer); };
  }, [refresh, active]);

  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try { await action(); } catch (e) { setError(errorMessage(e)); }
    await refresh();
    pending.current = false;
    setBusy(false);
  }
  const actions = { root, bridge, busy, run, update };
  const create = (mode: Mode) => setEditing({ draft: {
    title: mode === "review" ? "Проверить изменения проекта" : "", description: "", dependsOn: [],
    workflow: preset(mode, providers, command),
  } });
  function move(task: BoardTask, column: TaskColumn) {
    if (task.column !== column) void run(async () => {
      const saved = await bridge.rpc("tasks.move", { workspacePath: root, ...ref(task), column });
      update((current) => mergeTask(current, saved));
    });
  }
  const query = search.toLowerCase().trim();
  const tasks = board.tasks.filter((t) => (t.title + " " + t.description).toLowerCase().includes(query));
  const done = board.tasks.filter((t) => t.column === "done").length;
  return <div className="ut-board">
    {error && <div className="ut-error" role="alert">{error}<button aria-label="Скрыть" onClick={() => setError("")}><X /></button></div>}
    {readError && <div className="ut-error" role="alert">Не удалось обновить доску. {readError}
      <button disabled={busy} onClick={() => void refresh()}>Обновить</button>
    </div>}
    {editing ? <TaskEditor edit={editing} board={board} actions={actions} onDirty={onDirty} back={() => setEditing(null)}
      onSave={(saved) => {
        update((current) => mergeTask(current, saved));
        setEditing(null);
        setSelected(saved.id);
        setSearch("");
      }} />
    : task ? <TaskDetail key={task.id} task={task} board={board} actions={actions} move={move} onClose={onClose}
      edit={() => {
        const { title, description, workflow, arena, dependsOn } = task;
        setEditing({ previous: task, draft: { title, description, workflow, arena, dependsOn } });
      }} back={() => setSelected("")} />
    : <>
      <div className="ut-head">
        <h2>Задачи</h2>
        <label className="ut-search"><MagnifyingGlass /><input aria-label="Поиск задач" type="search" value={search}
          onChange={(e) => setSearch(e.target.value)} placeholder="Поиск задач" /></label>
        <button aria-label="Обновить" title="Обновить" disabled={busy} onClick={() => void run(async () => {})}><ArrowClockwise /></button>
        <button className="ut-primary" disabled={busy || board.revision < 0} onClick={() => create("read-only")}><Plus />Новая задача</button>
      </div>
      {board.revision < 0 ? <div className="ut-empty">{readError ? "Доска недоступна" : "Загрузка…"}</div> : <>
        {!board.tasks.length ? <div className="ut-starters">{starters.map(({ mode, name, note, icon: Icon }) =>
          <button key={mode} onClick={() => create(mode)}><Icon weight="duotone" /><span><strong>{name}</strong><small>{note}</small></span></button>)}
        </div> : <div className="ut-progress"><span>Готово {done} из {board.tasks.length}</span>
          <progress value={done} max={board.tasks.length} />
          <span>{active ? "Автопилот работает" : "Перетаскивайте карточки между колонками"}</span>
        </div>}
        <div className="ut-lanes">
          {lanes.map(({ id, name, icon: Icon, hint }) => {
            const cards = tasks.filter((t) => t.column === id);
            return <section key={id} data-lane={id} className={drag?.target === id ? "ut-target" : ""}>
              <div className="ut-lane-title"><Icon weight="bold" /><strong>{name}</strong><span>{cards.length}</span></div>
              <div className="ut-cards">
                {cards.map((card) => {
                  const locked = blockedBy(card, board).length;
                  const live = card.outcome === "running";
                  const step = card.steps.at(-1);
                  return <button className="ut-card" key={card.id} data-movable={!live && !busy} data-dragging={drag?.card.id === card.id}
                    onPointerDown={(e) => {
                      pointer.current = null;
                      if (live || busy || e.button !== 0 || !e.isPrimary) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      pointer.current = { x: e.clientX, y: e.clientY, moved: false };
                    }}
                    onPointerMove={(e) => {
                      const start = pointer.current;
                      if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                      if (!start.moved && Math.hypot(start.x - e.clientX, start.y - e.clientY) < 6) return;
                      start.moved = true;
                      const bounds = e.currentTarget.closest(".ut-board")!.getBoundingClientRect();
                      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-lane]")?.dataset.lane;
                      setDrag({ card, target, x: e.clientX - bounds.left, y: e.clientY - bounds.top });
                    }}
                    onPointerUp={(e) => {
                      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-lane]")?.dataset.lane;
                      if (pointer.current?.moved && target && lanes.some((lane) => lane.id === target)) move(card, target as TaskColumn);
                      setDrag(undefined);
                    }}
                    onLostPointerCapture={() => setDrag(undefined)}
                    onClick={(e) => { if (!e.detail || !pointer.current?.moved) setSelected(card.id); }}>
                    <strong>{card.title}</strong>
                    {card.description && <span>{card.description}</span>}
                    {!!locked && <small><LockSimple />Ожидает · {locked}</small>}
                    {!!card.dependsOn.length && !locked && <small><Link />Связей · {card.dependsOn.length}</small>}
                    {live && <small><Lightning />{step ? phases[step.phase] : "Подготовка"}</small>}
                    {live && step?.runId && <TaskLive id={step.runId} compact />}
                    {card.column === "review" && card.outcome && card.outcome !== "ready" && <small className="ut-warn">
                      {card.outcome === "failed" ? "Ошибка" : card.outcome === "changes" ? "Есть замечания" : "Остановлено"}
                    </small>}
                    <small><Robot />{names(providers, card.workflow.providerId)}{card.arena && <GitBranch />}</small>
                  </button>;
                })}
                {!cards.length && <div className="ut-empty">{query ? "Нет совпадений" : hint}</div>}
                {id === "todo" && <button className="ut-add" onClick={() => create("read-only")}><Plus />Добавить</button>}
              </div>
            </section>;
          })}
        </div>
        {drag && <div className="ut-ghost" style={{ left: drag.x, top: drag.y }}>{drag.card.title}</div>}
      </>}
    </>}
  </div>;
}
