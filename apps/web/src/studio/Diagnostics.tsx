import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Checkbox, Group, Progress, Stack, Text } from "@mantine/core";
import {
  ArrowClockwise, ArrowRight, CheckCircle, Copy, Cpu, FolderOpen, Info,
  PlugsConnected, Pulse, SignIn, TerminalWindow, Warning, XCircle,
} from "@phosphor-icons/react";
import type { CliDoctorEntry, CliDoctorReport, DiagnosticCheck, DiagnosticReport } from "@ide/protocol";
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

function doctorStatusMeta(entry: CliDoctorEntry): {
  state: DiagnosticCheck["status"];
  label: string;
  color: string;
} {
  if (!entry.installed || entry.authStatus === "not_installed") {
    return { state: "info", label: "Не установлен", color: "gray" };
  }
  if (!entry.loginCommand?.length) {
    return { state: "ok", label: "Установлен", color: "teal" };
  }
  if (entry.id === "ollama") {
    return entry.authStatus === "authenticated"
      ? { state: "ok", label: "Запущен", color: "teal" }
      : { state: "warning", label: "Не запущен", color: "yellow" };
  }
  switch (entry.authStatus) {
    case "authenticated":
      return { state: "ok", label: "Авторизован", color: "teal" };
    case "unauthenticated":
      return { state: "warning", label: "Нужен вход", color: "yellow" };
    case "limited":
      return { state: "error", label: "Лимит", color: "orange" };
    default:
      return { state: "info", label: "Установлен", color: "gray" };
  }
}

function quotaBarColor(pct?: number): string {
  if (pct === undefined) return "gray";
  if (pct <= 10) return "red";
  if (pct <= 35) return "yellow";
  return "teal";
}

function formatReset(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return undefined;
  const date = new Date(ts);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function Report({ workspacePath, onClose }: PanelProps & { workspacePath?: string }) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const [report, setReport] = useState<DiagnosticReport>();
  const [error, setError] = useState("");
  const [refreshProviders, setRefreshProviders] = useState(false);
  const [pending, setPending] = useState(false);
  const [copy, setCopy] = useState("");

  const [doctor, setDoctor] = useState<CliDoctorReport>();
  const [doctorPending, setDoctorPending] = useState(false);
  const [doctorError, setDoctorError] = useState("");
  const doctorSeq = useRef(0);

  const runDoctor = useCallback(async () => {
    if (!bridge) return;
    const seq = ++doctorSeq.current;
    setDoctorError("");
    setDoctorPending(true);
    try {
      const result = await bridge.rpc("diagnostics.cliDoctor", {});
      if (doctorSeq.current === seq) setDoctor(result);
    } catch (reason) {
      if (doctorSeq.current === seq) setDoctorError(messageOf(reason));
    } finally {
      if (doctorSeq.current === seq) setDoctorPending(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    void runDoctor();
    return () => { doctorSeq.current += 1; };
  }, [bridge, runDoctor]);

  async function run() {
    if (!bridge || pending) return;
    setError("");
    setCopy("");
    setPending(true);
    void runDoctor();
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

  function launchCliLogin(entry: CliDoctorEntry) {
    if (!entry.loginCommand?.length) return;
    const [binary, ...args] = entry.loginCommand;
    const executable = entry.command ?? binary;
    const title = entry.id === "ollama" ? `${entry.name} · сервер` : `${entry.name} · вход`;
    if (workbench.openInteractiveTerminal(title, [executable, ...args], `login:${entry.id}`)) {
      onClose();
    }
  }

  async function copyReport(data: DiagnosticReport) {
    const title = "Uya · " + new Date(data.checkedAt).toLocaleString("ru");
    const lines = data.checks.map((item) => "[" + statuses[item.status].label + "] " + item.label + " — " + item.detail);
    if (doctor?.entries.length) {
      lines.push("", "CLI и квоты:");
      for (const entry of doctor.entries) {
        const meta = doctorStatusMeta(entry);
        const ver = entry.version ? ` v${entry.version}` : "";
        const acct = entry.account ? ` · ${entry.account}` : "";
        const quotas = entry.quotas?.length
          ? " · " + entry.quotas.map((q) => `${q.label} ${q.remainingPct ?? "?"}%`).join(", ")
          : "";
        lines.push(`[${meta.label}] ${entry.name}${ver}${acct}${quotas}`);
      }
    }
    try {
      await navigator.clipboard.writeText([title, ...lines].join("\n"));
      setCopy("Скопировано");
    } catch {
      setCopy("Буфер недоступен");
    }
  }

  return <>
    <section>
      <div className="ui-toolbar" style={{ marginBottom: 8 }}>
        <div className="ui-copy">
          <h3>Статус CLI и квоты</h3>
          <small>
            {doctor
              ? `Проверено в ${new Date(doctor.checkedAt).toLocaleTimeString("ru")} · установлено ${doctor.entries.filter((e) => e.installed).length} из ${doctor.entries.length}`
              : "Живая проверка версий, авторизации и квот установленных CLI"}
          </small>
        </div>
        <button type="button" disabled={doctorPending} onClick={() => void runDoctor()}>
          <ArrowClockwise size={15} /> {doctorPending ? "Проверяем…" : "Проверить заново"}
        </button>
      </div>
      {doctorError && <Failure message={doctorError} retry={() => void runDoctor()} />}
      {doctorPending && !doctor ? (
        <Loading>Проверяем установленные CLI и квоты…</Loading>
      ) : doctor ? (
        <div className="ui-list">
          {doctor.entries.map((entry) => {
            const meta = doctorStatusMeta(entry);
            const StatusIcon = statuses[meta.state].icon;
            const infoParts = [entry.account, entry.detail].filter(Boolean);
            const subtitle = infoParts.length > 1 && entry.detail?.includes(entry.account ?? "")
              ? entry.detail
              : infoParts.join(" · ");
            return (
              <div key={entry.id} className="ui-row" style={{ alignItems: "flex-start" }}>
                <span data-state={meta.state} title={meta.label} role="img" aria-label={meta.label} style={{ marginTop: 2 }}>
                  <StatusIcon size={18} weight="duotone" />
                </span>
                <div className="ui-copy">
                  <Group gap={6} wrap="wrap" align="center">
                    <span>{entry.name}</span>
                    {entry.version && (
                      <Badge size="xs" variant="outline" color="gray" ff="monospace">v{entry.version}</Badge>
                    )}
                    <Badge size="xs" variant="light" color={meta.color}>{meta.label}</Badge>
                  </Group>
                  {subtitle && <small>{subtitle}</small>}
                  {entry.quotas && entry.quotas.length > 0 && (
                    <Stack gap={5} mt={8} maw={420}>
                      {entry.quotas.map((quota) => {
                        const reset = formatReset(quota.resetAt);
                        return (
                          <Stack key={quota.label} gap={2}>
                            <Group justify="space-between" gap="xs" wrap="nowrap">
                              <Text size="xs" c="dimmed">
                                {quota.label}{reset ? ` · сброс ${reset}` : ""}
                              </Text>
                              <Text size="xs" fw={600} ff="monospace">
                                {quota.remainingPct !== undefined ? `${quota.remainingPct}%` : "—"}
                              </Text>
                            </Group>
                            {quota.remainingPct !== undefined && (
                              <Progress value={quota.remainingPct} color={quotaBarColor(quota.remainingPct)} size="xs" radius="sm" />
                            )}
                          </Stack>
                        );
                      })}
                    </Stack>
                  )}
                </div>
                {entry.installed && entry.loginCommand?.length ? (
                  <button
                    type="button"
                    className={entry.authStatus === "unauthenticated" ? "ui-primary" : undefined}
                    onClick={() => launchCliLogin(entry)}
                  >
                    {entry.id === "ollama" ? (
                      <><SignIn size={14} /> Запустить</>
                    ) : entry.authStatus === "authenticated" ? (
                      <><TerminalWindow size={14} /> Терминал</>
                    ) : (
                      <><SignIn size={14} /> Войти</>
                    )}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>

    <div className="ui-toolbar ui-review">
      <Checkbox
        className="ui-copy"
        size="xs"
        disabled={pending}
        checked={refreshProviders}
        onChange={(event) => setRefreshProviders(event.currentTarget.checked)}
        label="Обновить список моделей"
        description="Провайдеры могут запустить CLI и обратиться к сети."
      />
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
