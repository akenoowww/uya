import { useEffect, useState } from "react";
import type { ApprovalDecision, RunDetail } from "@ide/protocol";
import { ApprovalList } from "../components/ApprovalCard";
import { RunProgress } from "../components/RunProgress";
import { pendingApprovalsFor, pendingInputsFor } from "../approvals";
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
  if (detail.run.status !== "running") return null;
  if (compact && pendingInputsFor(detail).length) return <span className="ut-warn">Агент ждёт ответа</span>;
  if (compact) return pendingApprovalsFor(detail).length ? <span className="ut-warn">Нужно разрешение</span> : null;
  const latest = detail.events.findLast((e) => e.type === "tool" || e.type === "text");
  return <>
    {latest && "text" in latest && <pre>{latest.text.slice(-500)}</pre>}
    <RunProgress detail={detail} />
    <ApprovalList detail={detail} respond={respond} />
  </>;
}
