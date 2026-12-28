import { useCallback, useEffect, useMemo, useState } from "react";
import { HoverCard } from "@mantine/core";
import type { ConversationUsage, RunDetail } from "@ide/protocol";
import { latestUpdate, sessionUsage } from "../agentActivity";
import { formatBytesCompact } from "../fileAttachments";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import type { estimateContextBudget } from "../workbenchStore";

const numbers = new Intl.NumberFormat("ru-RU");
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const concise = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 1 });
const plural = new Intl.PluralRules("ru-RU");

function tokens(count: number) {
  const form = plural.select(count);
  return numbers.format(count) + (form === "one" ? " токен" : form === "few" ? " токена" : " токенов");
}

interface Props {
  providerId?: string;
  runs: RunDetail[];
  budget: ReturnType<typeof estimateContextBudget>;
  compare: boolean;
  fromCommand: boolean;
}

export function ContextUsage({ providerId, runs, budget, compare, fromCommand }: Props) {
  const { store } = useWorkbench();
  const active = useWorkbenchState((s) => s.activeConversationId);
  const workspacePath = useWorkbenchState((s) => s.workspace?.path ?? null);
  const bridge = useWorkbenchState((s) => s.bridge);
  const last = runs.at(-1)?.run;
  const scope = JSON.stringify([active, workspacePath, last?.id, last?.status]);
  const [total, setTotal] = useState<{ scope: string; value: ConversationUsage }>();
  const local = useMemo(() => sessionUsage(runs), [runs]);
  useEffect(() => {
    if (!bridge || compare || !active || !last || last.id.startsWith("pending-")) return;
    let current = true;
    void bridge.rpc("runs.conversationUsage", { id: active, workspacePath }).then((value) => {
      if (current && typeof value?.runs === "number") setTotal({ scope, value });
    }).catch(() => { /* Loaded turns still provide a local estimate. */ });
    return () => { current = false; };
  }, [active, workspacePath, bridge, compare, scope, last?.id]);
  const full = !compare && total?.scope === scope && total.value.runs >= local.runs;
  const usage = full ? total.value : local;
  const reported = !compare ? latestUpdate(runs, "usage_update", providerId) : undefined;
  const live = reported && Number.isFinite(reported.size) && reported.size > 0
    && Number.isFinite(reported.used) && reported.used >= 0 ? reported : undefined;
  const percent = Math.max(0, Math.min(100, Math.round(100 * (live ? live.used / live.size : budget.ratio))));
  const label = live ? `Занято ${percent}% контекста` : usage.measured
    ? `${tokens(usage.total)} ${full ? "за чат" : "в загруженных ответах"}`
    : `Вложения занимают ${percent}% лимита`;
  const dismissCommand = useCallback(() => {
    if (store.getState().agentPanel === "context") store.setState({ agentPanel: undefined });
  }, [store]);
  // A slash command opens the same non-modal popup as the pointer, leaving focus in the editor.
  useEffect(() => {
    if (!fromCommand) return;
    document.addEventListener("input", dismissCommand, { once: true });
    return () => document.removeEventListener("input", dismissCommand);
  }, [fromCommand, dismissCommand]);

  return (
    <HoverCard key={fromCommand ? "command" : "hover"} initiallyOpened={fromCommand}
      role="tooltip" position="top" width={306} withinPortal offset={8} openDelay={170} closeDelay={120}
      interactive events={{ touch: true }} onClose={dismissCommand} transitionProps={{ duration: 110 }}>
      <HoverCard.Target>
        <button type="button" className="context-trigger" aria-label={`Контекст и расход. ${label}`}>
          <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="2.3" opacity=".25" />
            {percent > 0 && <circle cx="10" cy="10" r="7.5" pathLength="100" strokeWidth="2.3" strokeLinecap="round"
              strokeDasharray={`${percent} 100`} transform="rotate(-90 10 10)" stroke={percent >= 90 ? "var(--uya-warning)" : "currentColor"} />}
          </svg>
          {(live || usage.measured > 0) && <span>{live ? percent + "%" : concise.format(usage.total)}</span>}
        </button>
      </HoverCard.Target>
      <HoverCard.Dropdown className="context-card">
        <div className="context-meter">
          <strong>Окно контекста</strong>
          {live ? <>
            <b data-warning={percent >= 90}>{percent}%</b>
            <progress value={live.used} max={live.size} aria-label="Занято токенов" data-warning={percent >= 90} />
            <small>Токены · {numbers.format(live.used)} из {numbers.format(live.size)} · свободно {100 - percent}%</small>
            {live.cost && <small>По данным CLI · {live.cost.amount} {live.cost.currency}</small>}
          </> : <small>{compare ? "У каждой модели своё окно контекста." : "Провайдер пока не передал размер окна."}</small>}
        </div>
        <div className="context-meter">
          <strong>Вложения</strong>
          <span>{formatBytesCompact(budget.bytes)} из {formatBytesCompact(budget.limitBytes)}</span>
          {!!budget.bytes && <>
            <progress value={budget.bytes} max={budget.limitBytes} aria-label="Объём вложений" />
            <small>≈ {tokens(budget.approxTokens)} в файлах, выделении и правилах проекта</small>
          </>}
        </div>
        {usage.measured > 0 || usage.priced > 0 ? <div>
          <strong>{compare ? "Расход в сравнении" : full ? "Расход за чат" : "Расход в загруженных ответах"}</strong>
          <dl className="token-totals">
            {usage.measured > 0 && <>
              <dt>Вход</dt><dd>{numbers.format(usage.input)}</dd>
              <dt>Из кеша</dt><dd>{numbers.format(usage.cached)}</dd>
              <dt>Ответы</dt><dd>{numbers.format(usage.output)}</dd>
              <dt>Всего токенов</dt><dd>{numbers.format(usage.total)}</dd>
            </>}
            {usage.priced > 0 && <><dt>Примерная стоимость</dt><dd>{money.format(usage.amount)}</dd></>}
          </dl>
          {usage.measured < usage.runs && <small>Токены учтены для {usage.measured} из {usage.runs} запусков.</small>}
          {usage.priced > 0 && usage.priced < usage.runs && <small>Цена известна только для части ответов.</small>}
        </div> : <small>Расход токенов появится, когда провайдер передаст статистику.</small>}
      </HoverCard.Dropdown>
    </HoverCard>
  );
}
