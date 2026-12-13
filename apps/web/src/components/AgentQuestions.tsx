import { useId, useRef, useState } from "react";
import { ArrowUp, ChatCircleDots, CircleNotch } from "@phosphor-icons/react";
import type { AgentInputRequest } from "@ide/protocol";
import { useWorkbench } from "../workbenchContext";
import { errorMessage } from "../bridge";

export function AgentQuestions({ request, refresh }: { request: AgentInputRequest; refresh?: () => void }) {
  const { core } = useWorkbench();
  const id = useId();
  const lock = useRef(false);
  const [answers, setAnswers] = useState<string[][]>(() => request.questions.map(() => []));
  const [other, setOther] = useState<string[]>(() => request.questions.map(() => ""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const complete = answers.every((a) => a.length > 0);

  function change(i: number, value: string, custom = false) {
    const multiple = request.questions[i].multiple;
    const prev = answers[i];
    const text = custom ? value.trim() : value;
    const kept = custom ? prev.filter((s) => s !== other[i].trim()) : prev;
    const next = !text ? kept : !multiple ? [text]
      : kept.includes(text) ? (custom ? kept : kept.filter((s) => s !== text)) : [...kept, text];
    if (next.length > 12) return;
    if (custom || !multiple) setOther(other.map((s, j) => i !== j ? s : custom ? value : ""));
    setAnswers(answers.map((a, j) => i === j ? next : a));
  }

  async function send(skip: boolean) {
    if (lock.current || (!skip && !complete)) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await core.respondInput(request.runId, request.requestId, skip ? null : answers);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      lock.current = false;
      setPending(false);
      refresh?.();
    }
  }

  return <section className="uya-approval agent-questions" aria-labelledby={id} aria-busy={pending} data-request={request.requestId}>
    <header><ChatCircleDots weight="duotone" size={19} /><strong id={id}>Вопрос от агента</strong></header>
    {request.questions.map((q, i) => <fieldset key={i} disabled={pending}>
      <legend>{q.question}</legend>
      {q.multiple && <small>Можно выбрать несколько вариантов</small>}
      {q.options?.map((option, j) => (
        <label className="question-option" key={j}>
          <input type={q.multiple ? "checkbox" : "radio"} name={id + i}
            checked={answers[i].includes(option.label)} onChange={() => change(i, option.label)} />
          <span>{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>
      ))}
      {(!q.options?.length || q.allowCustom) && <textarea rows={2} value={other[i]} maxLength={4096}
        onChange={(e) => change(i, e.currentTarget.value, true)} aria-label={q.question} placeholder="Свой ответ…" />}
    </fieldset>)}
    {error && <div role="alert" className="uya-approval-error">{error}</div>}
    <div className="uya-approval-actions">
      <button type="button" data-decision="allow_once" disabled={!complete || pending} onClick={() => void send(false)}>
        {pending ? <CircleNotch size={14} className="uya-wait" /> : <ArrowUp size={14} />}
        {pending ? "Отправляю…" : "Ответить"}
      </button>
      <button type="button" data-decision="reject" disabled={pending} onClick={() => void send(true)}>Пропустить</button>
    </div>
  </section>;
}
