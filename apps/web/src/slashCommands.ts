export interface SlashCommand {
  name: string;
  aliases?: readonly string[];
  usage: string;
  description: string;
  takesArg?: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "new", aliases: ["clear"], usage: "/new", description: "Начать новый чат и сбросить активную сессию" },
  { name: "handoff", aliases: ["transfer"], usage: "/handoff", description: "Передать сводку контекста в новый чат или другую модель" },
  { name: "export", aliases: ["markdown", "md"], usage: "/export", description: "Экспортировать активный чат в Markdown в буфер обмена" },
  { name: "review", usage: "/review [focus]", description: "Прикрепить @git-diff и подготовить структурированный код-ревью", takesArg: true },
  { name: "doctor", aliases: ["diag", "diagnostics"], usage: "/doctor", description: "Открыть диагностику CLI, подключений и среды" },
  { name: "attach", aliases: ["file", "upload"], usage: "/attach", description: "Прикрепить файлы, скриншоты или PDF с диска" },
  { name: "mode", usage: "/mode <isolated|explore|agent>", description: "Переключить режим доступа (Авто, Только чтение, Изолированно)", takesArg: true },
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

export function matchSlashSuggestions(input: string): SlashCommand[] {
  if (!input.startsWith("/") || input.includes("\n")) return [];
  const token = input.slice(1).split(/\s+/)[0].toLowerCase();
  if (input.includes(" ")) {
    return SLASH_COMMANDS.filter((cmd) => cmd.takesArg && (cmd.name === token || cmd.aliases?.includes(token)));
  }
  return SLASH_COMMANDS.filter((cmd) =>
    cmd.name.startsWith(token) || Boolean(cmd.aliases?.some((alias) => alias.startsWith(token))),
  );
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
