import type { ReactNode } from "react";
import { CircleNotch, Plug, WarningCircle } from "@phosphor-icons/react";
import type { Workbench } from "../workbench";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import "./integrations.css";

export interface PanelProps { onClose: () => void }

export function openGit(workbench: Workbench, onClose: () => void) {
  const state = workbench.store.getState();
  onClose();
  if (state.uiMode === "agent") workbench.setRightPanelView("git");
  else if (state.sidebar !== "git") workbench.toggleSidebar("git");
}

export function messageOf(reason: unknown) {
  if (reason instanceof Error && reason.name === "TimeoutError") return "Истекло время ожидания ответа от ядра.";
  return reason instanceof Error ? reason.message : "Операция не выполнена. Повторите попытку.";
}

export function Panel({ title, subtitle, actions, children }: {
  title: string; subtitle: string; actions?: ReactNode; children: ReactNode;
}) {
  const connected = useWorkbenchState((state) => !!state.bridge);
  const workbench = useWorkbench();
  return (
    <div className="ui-integration">
      <header>
        <div className="ui-copy">
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        {connected && actions}
      </header>
      <div className="ui-body">
        {connected ? children : <div className="ui-placeholder">
          <Plug size={32} />
          <strong>Нет соединения с ядром</strong>
          <button type="button" onClick={() => workbench.retryConnection()}>Подключиться</button>
        </div>}
      </div>
    </div>
  );
}

export function Failure({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="ui-notice" role="alert">
    <WarningCircle size={18} />
    <div className="ui-copy">{message}</div>
    {retry && <button type="button" onClick={retry}>Повторить</button>}
  </div>;
}

export function Loading({ children }: { children: ReactNode }) {
  return <div role="status" className="ui-loading"><CircleNotch size={18} /> {children}</div>;
}
