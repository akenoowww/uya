import { useState } from "react";
import {
  ArrowClockwise, ArrowRight, CheckCircle, Copy, Cpu, FolderOpen, Info,
  PlugsConnected, Pulse, Warning, XCircle,
} from "@phosphor-icons/react";
import type { DiagnosticCheck, DiagnosticReport } from "@ide/protocol";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { Failure, Loading, messageOf, openGit, Panel, type PanelProps } from "./IntegrationUI";

const actions = { providers: "Провайдеры", capabilities: "Настроить", git: "Открыть Git", terminal: "Терминал", project: "Открыть" };
const groups = {
  environment: { icon: Cpu, label: "Окружение", hint: "Версия ядра, платформа, наличие Git и GitHub CLI" },
  project: { icon: FolderOpen, label: "Проект", hint: "Рабочая ветка, локальные изменения и команды для сборки и тестов" },
  connections: { icon: PlugsConnected, label: "Подключения", hint: "Включённые расширения, недостающие ключи и доступные модели" },
};
const statuses = {
  ok: { icon: CheckCircle, label: "В порядке" }, info: { icon: Info, label: "Сведения" },
  warning: { icon: Warning, label: "Предупреждения" }, error: { icon: XCircle, label: "Ошибки" },
};
type Action = NonNullable<DiagnosticCheck["action"]>;

function Report({ workspacePath, onClose }: PanelProps & { workspacePath?: string }) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const [report, setReport] = useState<DiagnosticReport>();
  const [error, setError] = useState("");
  const [refreshProviders, setRefreshProviders] = useState(false);
  const [pending, setPending] = useState(false);
  const [copy, setCopy] = useState("");

  async function run() {
    if (!bridge || pending) return;
    setError("");
    setCopy("");
    setPending(true);
    try {
      setReport(await bridge.rpc("diagnostics.check", { workspacePath, refreshProviders }));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPending(false);
    }
  }

  function open(action: Action) {
    if (action === "git") return openGit(workbench, onClose);
    onClose();
    if (action === "providers") workbench.openProviders();
    if (action === "capabilities") workbench.openSynapse("capabilities");
    if (action === "terminal") workbench.openWorkspaceTerminal();
    if (action === "project") void workbench.pickProject();
  }

  async function copyReport(data: DiagnosticReport) {
    const title = "Uya · " + new Date(data.checkedAt).toLocaleString("ru");
    const lines = data.checks.map((item) => "[" + statuses[item.status].label + "] " + item.label + " — " + item.detail);
    try {
      await navigator.clipboard.writeText([title, ...lines].join("\n"));
      setCopy("Скопировано");
    } catch {
      setCopy("Буфер недоступен");
    }
  }

  return <>
    <div className="ui-toolbar ui-review">
      <label className="ui-copy ui-checkbox">
        <input type="checkbox" disabled={pending} checked={refreshProviders}
          onChange={(event) => setRefreshProviders(event.target.checked)} />
        <span>Обновить список моделей<small>Провайдеры могут запустить CLI и обратиться к сети.</small></span>
      </label>
      <button type="button" className="ui-primary" disabled={pending} onClick={() => void run()}>
        {report ? <ArrowClockwise size={16} /> : <Pulse size={16} />}
        {pending ? "Проверяем…" : report ? "Проверить снова" : "Запустить проверку"}
      </button>
    </div>
    {error && <Failure message={error} />}
    {pending ? <Loading>Проверяем окружение и подключения…</Loading>
      : !report ? <>
        <h3>Что проверит Uya</h3>
        <div className="ui-list">
          {Object.entries(groups).map(([key, group]) => <div key={key} className="ui-row">
            <div className="ui-emblem"><group.icon size={21} /></div>
            <div className="ui-copy">{group.label}<small>{key === "project" && !workspacePath
              ? "Откройте папку проекта, чтобы проверить Git и инструменты сборки." : group.hint}</small></div>
            {key === "project" && !workspacePath && <button type="button" onClick={() => open("project")}>Открыть</button>}
          </div>)}
        </div>
        <p>Проверка не запускает сборку и тесты, не меняет файлы и не отправляет отчёт.</p>
      </> : <>
        <div className="ui-toolbar">
          <p className="ui-copy" role="status">Проверено в {new Date(report.checkedAt).toLocaleTimeString("ru")}</p>
          <button type="button" onClick={() => void copyReport(report)}><Copy size={15} /> {copy || "Копировать отчёт"}</button>
        </div>
        <div className="ui-metrics">
          {(Object.keys(statuses) as DiagnosticCheck["status"][]).map((key) => {
            const status = statuses[key];
            return <div data-state={key} key={key}>
              <status.icon size={19} weight="duotone" />
              <strong>{report.checks.filter(({ status }) => status === key).length}</strong>
              <small>{status.label}</small>
            </div>;
          })}
        </div>
        {(Object.keys(groups) as DiagnosticCheck["group"][]).map((key) => <section key={key}>
          <h3>{groups[key].label}</h3>
          <div className="ui-list">
            {report.checks.filter(({ group }) => group === key).map((check) => {
              const status = statuses[check.status];
              const action = check.action;
              return <div key={check.label} className="ui-row">
                <span data-state={check.status} title={status.label} role="img" aria-label={status.label}>
                  <status.icon size={18} weight="duotone" />
                </span>
                <div className="ui-copy">{check.label}<small>{check.detail}</small></div>
                {action && <button type="button" className="ui-link" onClick={() => open(action)}>
                  {actions[action]} <ArrowRight size={13} />
                </button>}
              </div>;
            })}
          </div>
        </section>)}
      </>}
  </>;
}

export function Diagnostics({ onClose }: PanelProps) {
  const workspace = useWorkbenchState((s) => s.workspace);
  return <Panel title="Диагностика" subtitle={workspace ? workspace.name + " · Проверка окружения проекта" : "Локальная проверка Uya"}>
    <Report key={workspace?.path} workspacePath={workspace?.path} onClose={onClose} />
  </Panel>;
}
