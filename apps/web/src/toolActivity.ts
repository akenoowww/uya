import type { ToolKind, ToolMeta } from "@ide/protocol";
import { workspaceLabel } from "./workbenchStore";

const fileActions: Record<ToolKind, string> = {
  read: "Чтение", edit: "Изменение", write: "Запись", search: "Поиск",
  fetch: "Загрузка", shell: "Команда", other: "Файл",
};

// Keep the original command, result and file target independent of the compact row.
export function toolActivity(text: string, meta?: ToolMeta) {
  const message = text.trim();
  const summary = meta?.summary?.trim() || meta?.command?.trim() || meta?.name ||
    message.split("\n")[0]?.slice(0, 100) || "Действие инструмента";
  const command = meta?.command?.trim() || (meta?.kind === "shell" && message !== summary ? message : "");
  const output = meta?.output?.trim() || (message !== summary && message !== command ? message : "");
  const path = meta?.path;
  const file = path ? workspaceLabel(path) : undefined;
  let label = summary;
  if (path && file && !command) {
    if (summary === path || summary === file) {
      label = fileActions[meta.kind];
    } else if (meta.kind === "read" || meta.kind === "edit" || meta.kind === "write") {
      // Only strip a separate trailing target, never part of a query or another filename.
      const suffix = [path, file].find((target) => summary.endsWith(` ${target}`));
      if (suffix) label = summary.slice(0, -suffix.length).trimEnd();
    }
  }
  return { label, summary, path, file, command, output };
}
