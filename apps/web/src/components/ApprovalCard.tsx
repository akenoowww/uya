import { useId, useRef, useState } from "react";
import { Check, CircleNotch, Copy, ShieldCheck, Terminal, X } from "@phosphor-icons/react";
import type { ApprovalDecision, ApprovalRequest, RememberedDecision, RunDetail } from "@ide/protocol";
import { AgentQuestions } from "./AgentQuestions";
import { approvalText, pendingApprovalsFor, pendingInputsFor } from "../approvals";
import { errorMessage } from "../bridge";

const TOOL_KIND_LABELS: Record<ApprovalRequest["toolKind"], string> = {
  shell: "Терминал",
  edit: "Правка",
  write: "Запись",
  read: "Чтение",
  search: "Поиск",
  fetch: "Сеть",
  other: "Инструмент",
};

export function ApprovalCard({ request, onRespond }: {
  request: ApprovalRequest;
  onRespond: (requestId: string, decision: ApprovalDecision) => Promise<void> | void;
}) {
  const lock = useRef(false);
  const heading = useId();
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [remember, setRemember] = useState<RememberedDecision | null>(null);
  const { title, details, command } = approvalText(request);
  const kindLabel = TOOL_KIND_LABELS[request.toolKind] ?? request.toolKind;
  const once = request.options.some((o) => o.kind === "allow_once");
  const session = request.options.some((o) => o.kind === "allow_session");
  const saved = request.options.flatMap(({ kind, id, label }) =>
    kind === "allow_always" || kind === "reject_always" ? [{ kind, id, label }] : []);

  async function decide(decision: ApprovalDecision) {
    if (lock.current) return;
    lock.current = true;
    setBusy(decision);
    setError("");
    try {
      await onRespond(request.requestId, decision);
    } catch (reason) {
      setError(errorMessage(reason) + " Если запрос ещё актуален, выберите действие снова.");
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  function action(decision: Extract<ApprovalDecision, string>, label: string) {
    return (
      <button
        type="button"
        key={decision}
        data-decision={decision}
        disabled={!!busy}
        onClick={() => void decide(decision)}
      >
        {busy === decision ? <CircleNotch className="uya-wait" size={14} />
          : decision === "allow_once" ? <Check size={14} />
          : decision === "reject" ? <X size={13} /> : null}
        {busy === decision ? "Отправляю…" : label}
      </button>
    );
  }

  return (
    <section
      role="group"
      className="uya-approval"
      aria-labelledby={heading}
      data-request={request.requestId}
      aria-busy={!!busy}
    >
      <header>
        <ShieldCheck weight="duotone" size={18} />
        <strong id={heading}>{title}</strong>
        {kindLabel && (
          <span style={{ marginInlineStart: "auto", fontSize: "11px", color: "var(--uya-text-muted)", flexShrink: 0 }}>
            {kindLabel}
          </span>
        )}
      </header>
      {details.map((value) => <div className="uya-approval-detail" key={value}>{value}</div>)}
      {command && (
        <div className="uya-approval-code">
          <Terminal size={15} aria-hidden />
          <pre dir="ltr" tabIndex={0}>{command}</pre>
          <button
            type="button"
            title={copied ? "Скопировано" : "Копировать команду"}
            aria-label={copied ? "Скопировано" : "Копировать команду"}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(command);
                setCopied(true);
              } catch {
                setError("Скопируйте команду вручную из блока выше.");
              }
            }}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
        </div>
      )}
      {!once && !session && (
        <div className="uya-approval-detail">
          {saved.some((o) => o.kind === "allow_always")
            ? "CLI предлагает разрешить действие только с сохранением выбора."
            : "Провайдер не предложил вариант разрешения."}
        </div>
      )}
      {error && <div className="uya-approval-error" role="alert">{error}</div>}
      <div className="uya-approval-actions" aria-live="polite">
        {once && action("allow_once", "Разрешить один раз")}
        {request.options.some((o) => o.kind === "allow_search")
          && action("allow_search", "Разрешить поиск до конца хода")}
        {session && action("allow_session", "Разрешить на сеанс")}
        {action("reject", "Отклонить")}
      </div>
      {saved.length > 0 && (
        <details
          className="approval-remember"
          onToggle={(event) => { if (!event.currentTarget.open) setRemember(null); }}
        >
          <summary>Запомнить выбор в CLI</summary>
          <p>CLI может применять это правило и после закрытия чата. Проверьте, на что оно распространяется.</p>
          {saved.map(({ kind, id, label }) => (
            <label key={id}>
              <input
                type="radio"
                name={heading}
                disabled={!!busy}
                checked={remember?.optionId === id}
                onChange={() => setRemember({ kind, optionId: id })}
              />
              <span>{kind === "allow_always" ? "Разрешить" : "Отклонить"} · <bdi>{label}</bdi></span>
            </label>
          ))}
          <button
            type="button"
            disabled={!!busy || !remember}
            onClick={() => { if (remember) void decide(remember); }}
          >
            {busy && typeof busy === "object" ? "Отправляю…" : "Подтвердить и запомнить"}
          </button>
        </details>
      )}
    </section>
  );
}

export function ApprovalList({ detail, respond }: {
  detail: RunDetail;
  respond: (id: string, requestId: string, decision: ApprovalDecision) => Promise<void>;
}) {
  return (
    <>
      {pendingApprovalsFor(detail).map((request) => (
        <ApprovalCard
          key={request.requestId}
          request={request}
          onRespond={(id, decision) => respond(detail.run.id, id, decision)}
        />
      ))}
      {pendingInputsFor(detail).map((request) => (
        <AgentQuestions key={request.requestId} request={request} />
      ))}
    </>
  );
}
