import { useEffect, useState } from "react";
import type { ApprovalDecision, RunDetail } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

export function TaskLive({ id, compact }: { id: string; compact?: boolean }) {
  const { core } = useWorkbench();
  const detail = useWorkbenchState((s) => s.details[id]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    void core.readRun(id).catch((e) => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, [core, id]);
  return <>
    {error && !compact && <div role="alert">{error}</div>}
    {detail && <TaskRunOutput detail={detail} compact={compact} respond={core.respondApproval} />}
  </>;
}

export function TaskRunOutput({ detail, compact, respond }: {
  detail: RunDetail;
  compact?: boolean;
  respond: (id: string, requestId: string, decision: ApprovalDecision) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (detail.run.status !== "running") return null;
  const resolved = new Set(detail.events.flatMap((e) => e.type === "approval_resolved" ? [e.requestId] : []));
  const approvals = detail.events.flatMap((e) => e.type === "approval_request" && !resolved.has(e.request.requestId) ? [e.request] : []);
  if (compact) return approvals.length ? <span className="ut-warn">Нужно разрешение</span> : null;
  async function decide(requestId: string, decision: ApprovalDecision) {
    setBusy(true);
    try {
      await respond(detail.run.id, requestId, decision);
    } finally {
      setBusy(false);
    }
  }
  const latest = detail.events.findLast((e) => e.type === "tool" || e.type === "text");
  return <>
    {latest && "text" in latest && <pre>{latest.text.slice(-500)}</pre>}
    {approvals.map((a) => <div key={a.requestId} className="ut-callout" role="alert">
      <strong>{a.title || a.toolName}</strong>
      <pre>{[a.path, a.command, a.detail].filter(Boolean).join("\n")}</pre>
      <div className="ut-row">
        {a.options.some((option) => option.kind === "allow_once") &&
          <button className="ut-primary" disabled={busy} onClick={() => void decide(a.requestId, "allow_once")}>Разрешить один раз</button>}
        <button disabled={busy} onClick={() => void decide(a.requestId, "reject")}>Отклонить</button>
      </div>
    </div>)}
  </>;
}
