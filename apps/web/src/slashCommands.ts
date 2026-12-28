import type { NativeCommand } from "@ide/protocol";
import { browserOnly } from "./bridge";

export interface SlashCommand {
  name: string;
  aliases?: readonly string[];
  usage: string;
  description: string;
  takesArg?: boolean;
  agentLayout?: boolean;
  native?: boolean;
}

const allCommands: readonly SlashCommand[] = [
  { name: "new", aliases: ["clear"], usage: "/new", description: "Начать новый чат и сбросить активную сессию" },
  { name: "handoff", aliases: ["transfer"], usage: "/handoff", description: "Передать сводку контекста в новый чат или другую модель" },
  { name: "export", aliases: ["markdown", "md"], usage: "/export", description: "Экспортировать активный чат в Markdown в буфер обмена" },
  { name: "review", usage: "/review [focus]", description: "Прикрепить @git-diff и подготовить структурированный код-ревью", takesArg: true },
  { name: "doctor", aliases: ["diag", "diagnostics"], usage: "/doctor", description: "Открыть диагностику CLI, подключений и среды" },
  { name: "attach", aliases: ["file", "upload"], usage: "/attach", description: "Прикрепить файлы, скриншоты или PDF с диска" },
  { name: "mode", usage: "/mode [isolated|plan|read-only|agent|edits|auto|all]", description: "Выбрать режим чата", takesArg: true },
  { name: "plan", usage: "/plan [on|off]", description: "Планирование без изменения файлов", takesArg: true },
  { name: "permissions", aliases: ["approvals"], usage: "/permissions [ask|edits|auto|all]", description: "Открыть меню режимов чата", takesArg: true },
  { name: "cli", usage: "/cli [провайдер|resume|new]", description: "Открыть интерактивный CLI модели", takesArg: true },
  { name: "agent", aliases: ["agents"], usage: "/agent [имя|default]", description: "Выбор агента CLI", takesArg: true, agentLayout: true },
  { name: "skills", usage: "/skills", description: "Выбрать навык из проекта или CLI", agentLayout: true },
  { name: "commands", usage: "/commands", description: "Команды текущего CLI", agentLayout: true },
  { name: "context", aliases: ["usage", "cost"], usage: "/context", description: "Вложения и расход токенов", agentLayout: true },
  { name: "compact", usage: "/compact", description: "Перенести выжимку переписки в новый чат", agentLayout: true },
  { name: "resume", aliases: ["sessions"], usage: "/resume", description: "Продолжить чат из истории", agentLayout: true },
  { name: "fork", usage: "/fork", description: "Создать ветку текущего чата", agentLayout: true },
  { name: "task", aliases: ["tasks", "board"], usage: "/task [описание]", description: "Открыть доску или подготовить новую задачу", takesArg: true },
  { name: "activity", usage: "/activity", description: "Запуски агентов и ожидающие решения" },
  { name: "memory", usage: "/memory", description: "Память проекта" },
  { name: "model", usage: "/model <version>", description: "Переключить модель (или /model auto)", takesArg: true },
  { name: "effort", usage: "/effort <level>", description: "Глубина рассуждений (auto, minimal, low, medium, high, xhigh, max)", takesArg: true },
  { name: "provider", usage: "/provider <name>", description: "Переключить основного провайдера", takesArg: true },
  { name: "team", usage: "/team [config]", description: "Включить режим «Команда» или открыть состав команды", takesArg: true },
  { name: "single", usage: "/single", description: "Переключить в прямой диалог 1-на-1 с моделью" },
  { name: "arena", aliases: ["race"], usage: "/arena [on|off|discard]", description: "Режим параллельного сравнения моделей в ветках", takesArg: true },
  { name: "search", aliases: ["find"], usage: "/search <query>", description: "Поиск по коду в проекте", takesArg: true },
  { name: "verify", usage: "/verify [command]", description: "Запустить проверку проекта (тесты / сборка)", takesArg: true },
  { name: "undo", usage: "/undo", description: "Откатить последний чекпоинт проекта" },
  { name: "terminal", usage: "/terminal", description: "Открыть или скрыть терминал" },
  { name: "split", usage: "/split", description: "Открыть новый сплит моделей" },
  { name: "broadcast", usage: "/broadcast", description: "Переключить режим Broadcast / Сравнить" },
  { name: "judge", usage: "/judge", description: "Запустить кросс-ревью или синтез ответов через судью" },
  { name: "synapse", usage: "/synapse", description: "Открыть Uya Synapse: матрицу, инструменты и миссии" },
  { name: "matrix", usage: "/matrix", description: "Матрица возможностей моделей и рейтинг Elo" },
  { name: "capabilities", aliases: ["caps", "vault"], usage: "/capabilities", description: "Настроить MCP-серверы и внешние инструменты" },
  { name: "mission", aliases: ["missions"], usage: "/mission", description: "Активные и предложенные миссии" },
  { name: "git", usage: "/git", description: "Открыть панель Git и изменений" },
  { name: "prompts", usage: "/prompts", description: "Открыть библиотеку промптов" },
  { name: "providers", usage: "/providers", description: "Настройки провайдеров и локальных моделей" },
  { name: "rules", usage: "/rules", description: "Правила маршрутизации" },
  { name: "shortcuts", aliases: ["help"], usage: "/shortcuts", description: "Показать горячие клавиши и команды" },
];

export const SLASH_COMMANDS = browserOnly ? allCommands
  .filter(({ name }) => ["attach", "prompts", "shortcuts", "new"].includes(name))
  .map((item) => {
    if (item.name === "attach") return { ...item, description: "Вставить содержимое текстового файла" };
    if (item.name === "new") return { ...item, description: "Открыть пустой черновик" };
    return item;
  }) : allCommands;

export function matchSlashSuggestions(input: string, native: readonly NativeCommand[] = [], agentLayout = true): SlashCommand[] {
  // Once the user starts an argument, Tab and arrows belong to the editor or @file picker.
  if (!input.startsWith("/") || /\s/.test(input)) return [];
  const token = input.slice(1).toLowerCase();
  const local = SLASH_COMMANDS.filter((cmd) => agentLayout || !cmd.agentLayout);
  const available = native.filter(({ name }) => !SLASH_COMMANDS.some((cmd) => cmd.name === name || cmd.aliases?.includes(name)))
    .map(({ name, description, hint }) => ({
      name, usage: "/" + name + (hint ? " " + hint : ""), description: description || "Команда CLI", native: true, takesArg: true,
    }));
  return [...local, ...available].filter((cmd: SlashCommand) =>
    cmd.name.startsWith(token) || Boolean(cmd.aliases?.some((alias) => alias.startsWith(token)))
  ).sort((a, b) => Number(b.name === token) - Number(a.name === token));
}

export function parseSlashInvocation(input: string): { command: SlashCommand; arg: string } | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return null;
  const space = trimmed.indexOf(" ");
  const name = (space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)).toLowerCase();
  const arg = space === -1 ? "" : trimmed.slice(space + 1).trim();
  const command = SLASH_COMMANDS.find((cmd) => cmd.name === name || cmd.aliases?.includes(name));
  if (!command) return null;
  if (!command.takesArg && arg) return null;
  return { command, arg };
}
