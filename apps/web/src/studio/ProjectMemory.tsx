import { useEffect, useState } from "react";
import { Alert, Button, Group, Loader, Switch } from "@mantine/core";
import { ArrowClockwise, Blueprint, Check, FloppyDisk, ListChecks, Target, WarningDiamond } from "@phosphor-icons/react";
import type { ProjectMemory as Memory } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

const sections = [
  { id: "architecture", label: "Архитектура", icon: Blueprint, hint: "Где лежат ключевые модули? Какие решения уже приняты?" },
  { id: "conventions", label: "Соглашения", icon: ListChecks, hint: "Стиль кода, команды для сборки и проверки, правила ревью…" },
  { id: "pitfalls", label: "Известные проблемы", icon: WarningDiamond, hint: "Что ломалось раньше и как это исправить?" },
  { id: "focus", label: "Текущие задачи", icon: Target, hint: "Что важно закончить сейчас? Что отложено?" },
] as const;

export function ProjectMemory({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const { store } = useWorkbench();
  const bridge = useWorkbenchState((state) => state.bridge)!;
  const workspacePath = useWorkbenchState((state) => state.workspace!.path);
  const [saved, setSaved] = useState<Memory>();
  const [draft, setDraft] = useState<Memory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  useEffect(() => {
    let ignore = false;
    setBusy(true);
    setError("");
    void bridge.rpc("memory.get", { workspacePath }).then((value) => {
      if (!ignore) {
        setSaved(value);
        setDraft(value);
        store.setState({
          projectMemoryShared: Boolean(value.share && Object.values(value.notes).some((text) => text.trim().length > 0)),
        });
      }
    }).catch((reason) => { if (!ignore) setError(errorMessage(reason)); })
      .finally(() => { if (!ignore) setBusy(false); });
    return () => { ignore = true; };
  }, [bridge, store, workspacePath, reload]);

  async function save() {
    if (!draft || busy || !dirty) return;
    setBusy(true);
    setError("");
    try {
      const { revision, share, notes } = draft;
      const value = await bridge.rpc("memory.save", { workspacePath, revision, share, notes });
      setDraft(value);
      setSaved(value);
      store.setState({
        projectMemoryShared: Boolean(value.share && Object.values(value.notes).some((text) => text.trim().length > 0)),
      });
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }
  const count = draft ? Object.values(draft.notes).reduce((size, text) => size + text.length, 0) : 0;
  return <section className="us-page" onKeyDown={(event) => {
    if ((event.metaKey || event.ctrlKey) && event.code === "KeyS") { event.preventDefault(); void save(); }
  }}>
    <header className="us-head">
      <div><h2>Память проекта</h2><p>Заметки хранятся локально для этой папки. Не добавляйте пароли и ключи.</p></div>
      <div className="uya-studio-actions">
        {dirty && <Button size="xs" variant="subtle" color="gray" disabled={busy} onClick={() => setDraft(saved)}>Отменить</Button>}
        <Button size="xs" color="ink" leftSection={<FloppyDisk size={15} />} onClick={() => void save()} loading={busy && dirty} disabled={!dirty || busy}>Сохранить</Button>
      </div>
    </header>
    <div className="us-scroll">
      {error && (
        <Alert color="red" variant="light" radius="md" role="alert" mb="sm">
          <Group justify="space-between" align="center" gap="sm" wrap="wrap">
            <span>{error}</span>
            <Button size="compact-xs" color="red" variant="subtle" leftSection={<ArrowClockwise size={13} />}
              onClick={() => setReload((v) => v + 1)}>{dirty ? "Сбросить правки и загрузить заново" : "Повторить"}</Button>
          </Group>
        </Alert>
      )}
      {!draft && busy && <Loader size="sm" />}
      {draft && <>
        <div className="us-memory">{sections.map(({ id, label, icon: Icon, hint }) => <label key={id}>
          <span><Icon size={18} weight="duotone" />{label}<small>{draft.notes[id].length} / 3000</small></span>
          <textarea placeholder={hint} value={draft.notes[id]} maxLength={3000} disabled={busy}
            onChange={(event) => setDraft({ ...draft, notes: { ...draft.notes, [id]: event.currentTarget.value } })} />
        </label>)}</div>
        <div className="us-option">
          <div><h3>Передавать агентам</h3><p>Заметки получат провайдеры с доступом к папке. Если отключены правила проекта или маршрут включает изолированную модель, заметки не передаются.</p></div>
          <Switch checked={draft.share} aria-label="Передавать агентам" disabled={busy}
            onChange={(event) => setDraft({ ...draft, share: event.currentTarget.checked })} />
        </div>
        <div className="us-foot"><span>{count.toLocaleString("ru")} из 12 000 символов</span>
          <span>{dirty ? "Есть несохранённые правки" : saved?.updatedAt ? <><Check size={14} /> Сохранено {new Date(saved.updatedAt).toLocaleString("ru")}</> : "Заметок пока нет"}</span>
        </div>
      </>}
    </div>
  </section>;
}
