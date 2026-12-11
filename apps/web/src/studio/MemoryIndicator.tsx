import { useEffect, useState } from "react";
import { BookOpenText } from "@phosphor-icons/react";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

export function MemoryIndicator({ isolated = false }: { isolated?: boolean }) {
  const { openStudio } = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const workspacePath = useWorkbenchState((s) => s.workspace?.path);
  const editing = useWorkbenchState((s) => s.studioPage === "memory");
  const excluded = useWorkbenchState((s) => s.projectRules.length > 0 && !s.includeProjectRules);
  const [saved, setSaved] = useState<{ path: string; size: number }>();
  useEffect(() => {
    if (!bridge || !workspacePath || editing) return;
    let active = true;
    void bridge.rpc("memory.get", { workspacePath }).then((memory) => {
      if (active) setSaved(memory.share ? { path: workspacePath,
        size: Object.values(memory.notes).reduce((sum, text) => sum + text.trim().length, 0) } : undefined);
    }).catch(() => { if (active) setSaved(undefined); });
    return () => { active = false; };
  }, [workspacePath, bridge, editing]);
  if (!saved?.size || !bridge || saved.path !== workspacePath) return null;
  const muted = isolated || excluded;
  return <button type="button" className="us-memory-chip" data-muted={muted}
    title={muted ? "Заметки исключены из этого запроса" : "Доступно агентам с доступом к папке. Изменить настройки памяти"}
    onClick={() => openStudio("memory")}>
    <BookOpenText size={14} />Память проекта · {muted ? "не передаётся" : saved.size.toLocaleString("ru") + " зн."}
  </button>;
}
