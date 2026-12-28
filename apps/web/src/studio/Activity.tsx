import { useState } from "react";
import { ActionIcon, Alert, Button, Loader, SegmentedControl } from "@mantine/core";
import { ArrowClockwise, Bell, CheckCircle, Clock, Pulse, StopCircle, WarningCircle } from "@phosphor-icons/react";
import type { AgentActivity, ApprovalDecision } from "@ide/protocol";
import { modelFailureText } from "../modelRecovery";
import { errorMessage } from "../bridge";
import { formatCostUsd, formatDurationCompact } from "../formatters";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import type { Feed } from "./runtime";

const states = {
  running: ["В работе", Pulse, "var(--uya-accent-text)"],
  succeeded: ["Готово", CheckCircle, "var(--uya-positive)"],
  failed: ["Ошибка", WarningCircle, "var(--uya-danger)"],
  cancelled: ["Остановлен", StopCircle, "var(--uya-text-muted)"],
} as const;

function RunTranscript({ id }: { id: string }) {
  const { core } = useWorkbench();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const detail = useWorkbenchState((s) => s.details[id]);
  const answer = expanded && detail ? detail.events
    .map((event) => event.type === "text" ? event.text : "").join("").slice(-8000) : "";
  return <details className="us-transcript" onToggle={(event) => {
    const open = event.currentTarget.open;
    setExpanded(open);
    if (!open) return;
    setError("");
    void core.readRun(id).catch((reason) => setError(errorMessage(reason)));
  }}>
    <summary>Ответ агента</summary>
    {expanded && <pre>{error || (detail ? answer || "Пока нет текста ответа" : "Загрузка…")}</pre>}
  </details>;
}

function Run({ row, refresh }: { row: AgentActivity; refresh: () => void }) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((state) => state.bridge)!;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, Icon, color] = states[row.status];
  async function act(requestId?: string, decision?: ApprovalDecision) {
    setPending(true);
    setError("");
    try {
      if (requestId && decision) await bridge.rpc("runs.respondApproval", { runId: row.id, requestId, decision });
      else await bridge.rpc("runs.cancel", { id: row.id });
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setPending(false); refresh(); }
  }
  const open = async () => {
    const { workspace, uiMode, composer, allConversations } = workbench.store.getState();
    const target = allConversations.find((item) => item.id === row.conversationId && item.workspacePath === workspace?.path);
    if (uiMode === "agent" && target && !composer) await workbench.openThread(target);
    else return;
    workbench.closeStudio();
  };
  const navigable = useWorkbenchState((state) => state.uiMode === "agent" && !state.composer && !state.attachments.length
    && !state.contextPaths.length && !state.selection && !state.fileAttachments.length && !state.mediaAttachments.length
    && state.allConversations.some((item) => item.id === row.conversationId && item.workspacePath === state.workspace?.path));
  return <article className="us-run">
    <div className="us-run-line">
      <Icon size={19} color={color} weight="duotone" /><strong>{row.provider}</strong>
      <span>{row.model}</span><span style={{ color }}>{status}</span>
      <time>{new Date(row.startedAt).toLocaleString("ru", { dateStyle: "short", timeStyle: "short" })}</time>
    </div>
    <p>{row.prompt}</p>
    {row.tool && <code>{row.tool}</code>}
    {row.approvals.map((approval) => <div key={approval.requestId} className="us-approval">
      <strong>{approval.title}</strong>
      {[...new Set([approval.detail, approval.path, approval.command].filter(Boolean))].map((text) => <pre key={text}>{text}</pre>)}
      <div className="uya-studio-actions">
        <Button disabled={pending} size="compact-xs" color="red" variant="light" onClick={() => void act(approval.requestId, "reject")}>Отклонить</Button>
        {approval.options.some((item) => item.kind === "allow_once") &&
          <Button disabled={pending} size="compact-xs" color="ink" onClick={() => void act(approval.requestId, "allow_once")}>Разрешить один раз</Button>}
      </div>
    </div>)}
    <RunTranscript id={row.id} />
    {(error || row.error) && <Alert color="red" variant="light" radius="md" role="alert">{error || modelFailureText(row)}</Alert>}
    <div className="us-foot"><span><Clock size={13} />{formatDurationCompact((row.finishedAt ?? Date.now()) - row.startedAt)}
      {row.cost !== undefined && " · " + formatCostUsd(row.cost)}</span>
      <div className="uya-studio-actions">
        <Button size="compact-xs" variant="subtle" color="gray" onClick={() => void workbench.openHistory(row.id)}>Весь запуск</Button>
        {navigable && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => void open()}>Перейти в чат</Button>}
        {row.status === "running" && <Button disabled={pending} size="compact-xs" color="red" variant="subtle" onClick={() => void act()}>Остановить</Button>}
      </div>
    </div>
  </article>;
}

export function Activity({ feed }: { feed: Feed }) {
  const { openStudio } = useWorkbench();
  const [filter, setFilter] = useState("all");
  const running = feed.rows?.filter((row) => row.status === "running") ?? [];
  const waiting = running.filter((row) => row.approvals.length);
  const rows = filter === "waiting" ? waiting : filter === "running" ? running : feed.rows;
  return <section className="us-page">
    <header className="us-head">
      <div><h2>Активность агентов</h2><p>До 50 последних запусков в проекте. Обновляется каждые 2,5 секунды.</p></div>
      <div className="uya-studio-actions">
        <ActionIcon size={28} variant="default" onClick={feed.refresh} aria-label="Обновить активность" title="Обновить активность">
          <ArrowClockwise size={15} />
        </ActionIcon>
        <Button size="xs" variant="default" leftSection={<Bell size={14} />} onClick={() => openStudio("preferences")}>Уведомления</Button>
      </div>
    </header>
    <div className="us-scroll">
      <SegmentedControl size="xs" value={filter} onChange={setFilter} data={[
        { label: "Все", value: "all" }, { label: `В работе · ${running.length}`, value: "running" },
        { label: `Ждут ответа · ${waiting.length}`, value: "waiting" },
      ]} />
      {feed.error ? <Alert color="red">{feed.error}</Alert> : !feed.rows ? <div className="uya-studio-center"><Loader size="sm" /></div>
        : !rows?.length ? <div className="uya-studio-center"><Pulse size={34} weight="duotone" />
          {filter === "all" ? "Здесь появятся запуски агентов из чата и с доски задач" : "В этом списке пока нет запусков"}</div>
        : rows.map((row) => <Run key={row.id} row={row} refresh={feed.refresh} />)}
    </div>
  </section>;
}
