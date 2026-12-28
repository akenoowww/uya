import { useEffect, useState } from "react";
import type { ApprovalDecision, RunDetail } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { ApprovalCard } from "../components/ApprovalCard";
import { pendingApprovalsForRun } from "../runEvents";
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
  if (detail.run.status !== "running") return null;
  const approvals = pendingApprovalsForRun(detail.events, detail.run.status);
  if (compact) return approvals.length ? <span className="ut-warn">Нужно разрешение</span> : null;
  const latest = detail.events.findLast((e) => e.type === "tool" || e.type === "text");
  return <>
    {latest && "text" in latest && <pre>{latest.text.slice(-500)}</pre>}
    {approvals.map((request) => (
      <ApprovalCard
        key={request.requestId}
        request={request}
        variant="studio"
        onRespond={(requestId, decision) => respond(detail.run.id, requestId, decision)}
      />
    ))}
  </>;
}
