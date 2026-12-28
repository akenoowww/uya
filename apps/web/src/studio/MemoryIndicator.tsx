import { useEffect, useState } from "react";
import { BookOpenText } from "@phosphor-icons/react";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

export function MemoryIndicator({ isolated = false }: { isolated?: boolean }) {
  const { store, openStudio } = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const workspacePath = useWorkbenchState((s) => s.workspace?.path);
  const editing = useWorkbenchState((s) => s.studioPage === "memory");
  const excluded = useWorkbenchState((s) => !s.includeProjectRules);
  const [saved, setSaved] = useState<{ path: string; size: number }>();
  useEffect(() => {
    if (!bridge || !workspacePath || editing) return;
    let active = true;
    void bridge.rpc("memory.get", { workspacePath }).then((memory) => {
      if (!active) return;
      const size = Object.values(memory.notes).reduce((sum, text) => sum + text.trim().length, 0);
      const shared = Boolean(memory.share && size > 0);
      setSaved(shared ? { path: workspacePath, size } : undefined);
      if (store.getState().workspace?.path === workspacePath) {
        store.setState({ projectMemoryShared: shared });
      }
    }).catch(() => { if (active) setSaved(undefined); });
    return () => { active = false; };
  }, [workspacePath, bridge, editing, store]);
  if (!saved?.size || !bridge || saved.path !== workspacePath) return null;
  const muted = isolated || excluded;
  return <button type="button" className="us-memory-chip" data-muted={muted}
    title={muted ? "Заметки исключены из этого запроса" : "Доступно агентам с доступом к папке. Изменить настройки памяти"}
    onClick={() => openStudio("memory")}>
    <BookOpenText size={14} />Память проекта · {muted ? "не передаётся" : saved.size.toLocaleString("ru") + " зн."}
  </button>;
}
