import { useState } from "react";
import { CaretRight, Check, Circle, CircleHalf, ListChecks, ShieldCheck } from "@phosphor-icons/react";
import type { ApprovalRequest, RunDetail } from "@ide/protocol";
import { latestUpdate } from "../agentActivity";
import { approvalText, pendingApprovalsFor, pendingInputsFor } from "../approvals";

export function RunProgress({ detail }: { detail: RunDetail }) {
  const [expanded, setExpanded] = useState<boolean>();
  const plan = latestUpdate([detail], "agent_plan")?.entries ?? [];
  const limited = latestUpdate([detail], "access_update")?.accessMode === "read-only";
  const done = plan.filter((entry) => entry.status === "completed").length;
  const running = detail.run.status === "running";
  const open = expanded ?? (running && !pendingApprovalsFor(detail).length && !pendingInputsFor(detail).length);
  const requests = new Map<string, ApprovalRequest>();
  const approvals = detail.events.flatMap((event) => {
    if (event.type === "approval_request") requests.set(event.request.requestId, event.request);
    if (event.type !== "approval_resolved" || event.source === "cancel") return [];
    const item = requests.get(event.requestId);
    if (!item) return [];
    const { title, command } = approvalText(item);
    const choice = event.decision;
    const saved = typeof choice === "object" && item.options.find((o) => o.id === choice.optionId && o.kind === choice.kind);
    const decision = choice === "reject" ? "Отклонено" : choice === "allow_session" ? "Разрешено на сеанс"
      : choice === "allow_search" ? "Поиск разрешён до конца хода" : "Разрешено";
    const by = event.source === "agent" ? " агентом" : event.source === "policy" ? " автоматически"
      : event.source === "user" ? " вами" : "";
    const label = typeof choice === "object"
      ? choice.kind === "allow_always" ? "Вы разрешили и сохранили выбор" : "Вы отклонили и сохранили выбор"
      : decision + by;
    const value = command || item.detail || title;
    return [{ id: event.requestId, label, value: saved ? value + "\n" + saved.label : value }];
  });
  if (!plan.length && !approvals.length && !limited) return null;
  return <div className="run-progress">
    {limited && <div className="native-limit"><ShieldCheck size={15} />Песочница CLI доступна только для чтения</div>}
    {plan.length > 0 && <section className="run-plan" aria-label="План агента">
      <button type="button" onClick={() => setExpanded(!open)} aria-expanded={open}>
        <ListChecks size={17} />План работы
        <span>{done} из {plan.length}</span>
        <progress value={done} max={plan.length} aria-label="Выполнено шагов" />
        <CaretRight size={11} className={open ? "turn-caret-open" : ""} />
      </button>
      {open && <ol>{plan.map((entry, i) => (
        <li key={i} data-state={entry.status === "in_progress" && !running ? "unfinished" : entry.status}>
          {entry.status === "completed" ? <Check size={14} weight="bold" aria-label="Выполнено" />
            : entry.status === "in_progress" ? <CircleHalf size={14} weight="fill" aria-label={running ? "В работе" : "Не завершено"} />
            : <Circle size={12} aria-label="Ожидает" />}
          <span>{entry.text}</span>
        </li>
      ))}</ol>}
    </section>}
    {approvals.length > 0 && <details className="decisions-log">
      <summary><ShieldCheck size={14} />{approvals.length === 1 ? approvals[0].label : "Подтверждения · " + approvals.length}
        <CaretRight size={11} /></summary>
      {approvals.map((item) => <div key={item.id}>
        {approvals.length > 1 && <small>{item.label}</small>}
        <pre>{item.value}</pre>
      </div>)}
    </details>}
  </div>;
}
