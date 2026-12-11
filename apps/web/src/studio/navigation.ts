import {
  BookOpenText, Browser, CirclesFour, GithubLogo, Kanban, Pulse, PuzzlePiece,
  SlidersHorizontal, Stethoscope, TreeStructure,
} from "@phosphor-icons/react";

export const studioSections = [
  { id: "tasks", label: "Доска задач", icon: Kanban, project: true, keywords: ["autopilot", "workflow", "план", "шаблоны", "автопилот"] },
  { id: "activity", label: "Активность", icon: Pulse, project: true, keywords: ["activity", "агенты", "запуски"] },
  { id: "memory", label: "Память проекта", icon: BookOpenText, project: true, keywords: ["memory", "контекст"] },
  { id: "preview", label: "Предпросмотр", icon: Browser, project: true, keywords: ["preview", "сайт", "элемент"] },
  { id: "map", label: "Карта проекта", icon: TreeStructure, project: true, keywords: ["map", "граф", "зависимости"] },
  { id: "github", label: "GitHub", icon: GithubLogo, project: true, keywords: ["issues", "pr", "actions"] },
  { id: "extensions", label: "Расширения", icon: PuzzlePiece, project: false, keywords: ["plugins", "mcp", "плагины"] },
  { id: "diagnostics", label: "Диагностика", icon: Stethoscope, project: false, keywords: ["cli", "ошибки"] },
  { id: "preferences", label: "Настройки студии", icon: SlidersHorizontal, project: false, keywords: ["уведомления", "сессия", "голос"] },
] as const;
export type StudioPage = typeof studioSections[number]["id"];
export { CirclesFour as StudioIcon };
