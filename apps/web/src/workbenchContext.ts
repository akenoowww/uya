import { createContext, useContext, useEffect } from "react";
import { useStore } from "zustand";
import type { Workbench } from "./workbench";
import type { WorkbenchState } from "./workbenchStore";

export const WorkbenchContext = createContext<Workbench | null>(null);

export function useWorkbench() {
  const value = useContext(WorkbenchContext);
  if (!value) throw new Error("Missing workbench.");
  return value;
}

export function useWorkbenchState<T>(selector: (state: WorkbenchState) => T): T {
  return useStore(useWorkbench().store, selector);
}

export function useTopModal(opened: boolean) {
  const { store } = useWorkbench();
  useEffect(() => {
    if (!opened) return;
    store.setState((state) => ({ topModalCount: state.topModalCount + 1 }));
    return () => {
      store.setState((state) => ({ topModalCount: Math.max(0, state.topModalCount - 1) }));
    };
  }, [opened, store]);
}
