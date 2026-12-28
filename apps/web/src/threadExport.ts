import type { RunDetail, RunFileChange } from "@ide/protocol";
import { extractRunReplyText } from "./components/JudgeModal";
import { formatCostUsd, formatDurationCompact } from "./formatters";
import { groupRunEvents } from "./runEvents";

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // OpenAI / Anthropic / Stripe-like secret keys (sk-..., sk-proj-..., sk-ant-...)
  { pattern: /\bsk-(?:proj-|ant-[A-Za-z0-9_-]+-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g, replacement: "[REDACTED]" },
  // GitHub personal access tokens & fine-grained PATs
  { pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, replacement: "[REDACTED]" },
  // Google API keys (AIza...)
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "[REDACTED]" },
  // Bearer authorization tokens
  { pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, replacement: "$1[REDACTED]" },
  // Slack tokens
  { pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, replacement: "[REDACTED]" },
  // AWS access key IDs
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED]" },
];

export function redactSecrets(text: string): string {
  if (!text) return text;
  let result = text;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

const STATUS_LABELS: Readonly<Record<RunDetail["run"]["status"], string>> = {
  running: "Выполняется",
  succeeded: "Выполнено",
  failed: "Ошибка",
  cancelled: "Остановлено",
};

const FILE_STATUS_MARKER: Readonly<Record<RunFileChange["status"], string>> = {
  added: "+",
  modified: "~",
  deleted: "-",
};

export function formatConversationMarkdown(
  title: string,
  workspaceName: string | null,
  runs: readonly RunDetail[],
  exportedAt = Date.now(),
): string {
  const safeTitle = redactSecrets(title.trim()) || "Беседа";
  const modelsUsed = new Set<string>();
  let totalInput = 0;
  let totalOutput = 0;
  let totalCost = 0;

  for (const { run } of runs) {
    const providerLabel = run.providerName ?? run.providerId;
    modelsUsed.add(run.model ? `${providerLabel} (${run.model})` : providerLabel);
    if (typeof run.inputTokens === "number") totalInput += run.inputTokens;
    if (typeof run.outputTokens === "number") totalOutput += run.outputTokens;
    if (typeof run.estimatedCostUsd === "number") totalCost += run.estimatedCostUsd;
  }

  const lines: string[] = [
    `# ${safeTitle}`,
    "",
    `- **Проект:** ${workspaceName ?? "Без проекта"}`,
    `- **Экспорт:** ${new Date(exportedAt).toISOString()}`,
    `- **Ходов:** ${runs.length}`,
  ];
  if (modelsUsed.size > 0) {
    lines.push(`- **Модели:** ${[...modelsUsed].join(", ")}`);
  }
  if (totalInput > 0 || totalOutput > 0) {
    lines.push(`- **Токены:** ввод ${totalInput.toLocaleString("ru")}, вывод ${totalOutput.toLocaleString("ru")}`);
  }
  if (totalCost > 0) {
    lines.push(`- **Оценка стоимости:** ${formatCostUsd(totalCost)}`);
  }

  if (runs.length === 0) {
    lines.push("", "_В беседе пока нет сообщений._");
    return `${lines.join("\n")}\n`;
  }

  for (let i = 0; i < runs.length; i += 1) {
    const detail = runs[i];
    const { run, events } = detail;
    const providerLabel = run.providerName ?? run.providerId;
    const duration = run.finishedAt ? formatDurationCompact(Math.max(1, run.finishedAt - run.startedAt)) : null;
    const metaParts = [
      run.model ? `${providerLabel} · ${run.model}` : providerLabel,
      STATUS_LABELS[run.status],
      duration,
    ].filter(Boolean);

    lines.push("", "---", "", `## Ход ${i + 1}`, `_${metaParts.join(" · ")}_`, "", "### Запрос", "");
    const promptText = redactSecrets(run.prompt.trim());
    lines.push(promptText || "_Без текста (только вложения)._");

    if (run.attachments?.length) {
      lines.push("", `**Вложения:** ${run.attachments.map((item) => `\`${redactSecrets(item.name)}\``).join(", ")}`);
    }

    const grouped = groupRunEvents(events);
    const toolSummaries: string[] = [];
    for (const item of grouped) {
      if (item.type === "tool") {
        const name = item.meta?.name || "tool";
        const status = item.meta?.status ?? "done";
        const path = item.meta?.path ? ` — \`${item.meta.path}\`` : "";
        const detailText = item.meta?.summary?.trim() || item.meta?.command?.trim() || "";
        const suffix = detailText ? `: ${redactSecrets(detailText.slice(0, 160))}` : "";
        toolSummaries.push(`- \`${name}\` (${status})${path}${suffix}`);
      } else if (item.type === "synapse_call") {
        const target = item.call.providerName ?? item.call.target;
        const summary = item.call.summary?.trim() || item.call.task?.trim() || "";
        const suffix = summary ? `: ${redactSecrets(summary.slice(0, 160))}` : "";
        toolSummaries.push(`- Субагент **${target}** (${item.call.status})${suffix}`);
      }
    }

    if (toolSummaries.length > 0) {
      lines.push("", "### Инструменты", "", ...toolSummaries);
    }

    lines.push("", "### Ответ", "");
    const reply = redactSecrets(extractRunReplyText(detail));
    if (reply) {
      lines.push(reply);
    } else if (run.error) {
      lines.push(`> Ошибка: ${redactSecrets(run.error)}`);
    } else {
      lines.push("_Без текстового ответа._");
    }

    if (run.error && reply) {
      lines.push("", `> Ошибка: ${redactSecrets(run.error)}`);
    }

    if (run.changedFiles?.length) {
      lines.push("", "### Изменённые файлы", "");
      for (const file of run.changedFiles) {
        lines.push(`- \`${FILE_STATUS_MARKER[file.status]}\` \`${file.path}\``);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

function truncateClean(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function buildHandoffBrief(
  runs: readonly RunDetail[],
  workspaceName: string | null,
): string {
  if (runs.length === 0) {
    return [
      "Передача контекста в новый чат (Handoff).",
      ...(workspaceName ? [`Проект: ${workspaceName}`] : []),
      "",
      "## Цель",
      "Опишите задачу для продолжения работы.",
    ].join("\n");
  }

  const firstPromptRun = runs.find((detail) => detail.run.prompt.trim().length > 0);
  const initialGoal = firstPromptRun
    ? truncateClean(redactSecrets(firstPromptRun.run.prompt), 900)
    : "Продолжить работу по прикреплённому контексту.";

  const latestPromptRun = [...runs].reverse().find((detail) => detail.run.prompt.trim().length > 0);
  const hasDistinctLatestGoal = Boolean(
    latestPromptRun && firstPromptRun && latestPromptRun.run.id !== firstPromptRun.run.id
    && latestPromptRun.run.prompt.trim() !== firstPromptRun.run.prompt.trim(),
  );

  const changedFilesMap = new Map<string, RunFileChange["status"]>();
  const verifyCommands: string[] = [];
  const openIssues: string[] = [];

  for (const detail of runs) {
    for (const file of detail.run.changedFiles ?? []) {
      changedFilesMap.set(file.path, file.status);
    }
    for (const item of groupRunEvents(detail.events)) {
      if (item.type === "tool" && item.meta?.kind === "shell") {
        const cmd = item.meta.command?.trim() || item.meta.summary?.trim();
        if (cmd) {
          const status = item.meta.status === "error" ? "ошибка" : item.meta.status === "running" ? "выполняется" : "ок";
          verifyCommands.push(`\`${truncateClean(redactSecrets(cmd), 110)}\` (${status})`);
        }
      }
    }
  }

  const lastRun = runs.at(-1);
  if (lastRun?.run.error) {
    openIssues.push(`Последняя ошибка: ${truncateClean(redactSecrets(lastRun.run.error), 260)}`);
  } else if (lastRun?.run.status === "cancelled") {
    openIssues.push("Последний ход был остановлен пользователем.");
  }

  const latestCompletedReply = [...runs]
    .reverse()
    .map((detail) => ({ detail, text: extractRunReplyText(detail) }))
    .find(({ detail, text }) => detail.run.status === "succeeded" && text.length > 0)
    ?? [...runs]
      .reverse()
      .map((detail) => ({ detail, text: extractRunReplyText(detail) }))
      .find(({ text }) => text.length > 0);

  const sections: string[] = [
    "Продолжаем работу в новом чистом контексте (Handoff).",
    ...(workspaceName ? [`Проект: \`${workspaceName}\` · перенесено из беседы (${runs.length} ход.)`] : [`Перенесено из беседы (${runs.length} ход.)`]),
    "",
    "## Исходная цель",
    initialGoal,
  ];

  if (hasDistinctLatestGoal && latestPromptRun) {
    sections.push(
      "",
      "## Последний запрос пользователя",
      truncateClean(redactSecrets(latestPromptRun.run.prompt), 600),
    );
  }

  if (changedFilesMap.size > 0) {
    sections.push("", `## Изменённые файлы (${changedFilesMap.size})`);
    for (const [path, status] of changedFilesMap.entries()) {
      sections.push(`- \`${FILE_STATUS_MARKER[status]}\` \`${path}\``);
    }
  }

  if (latestCompletedReply) {
    const cleaned = redactSecrets(latestCompletedReply.text);
    const bounded = cleaned.length > 1800
      ? `…\n${cleaned.slice(-1750).trimStart()}`
      : cleaned;
    sections.push("", "## Последний итог и следующие шаги", bounded);
  }

  const verifyLines: string[] = [];
  if (verifyCommands.length > 0) {
    const recentCommands = [...new Set(verifyCommands)].slice(-4);
    verifyLines.push(`- Выполненные команды проверки: ${recentCommands.join("; ")}`);
  }
  for (const issue of openIssues) {
    verifyLines.push(`- ${issue}`);
  }
  verifyLines.push("- Проверь текущее состояние изменённых файлов в рабочей области и продолжи реализацию.");

  sections.push("", "## Контекст проверки", ...verifyLines);
  return sections.join("\n");
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy copy path when clipboard permission is unavailable.
    }
  }
  if (typeof document === "undefined") return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none";
  document.body.append(field);
  field.select();
  try {
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export function sanitizeMarkdownFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return `${cleaned || "conversation"}.md`;
}

export function downloadMarkdownFile(filename: string, content: string): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
    return false;
  }
  const safeName = filename.endsWith(".md") ? filename : sanitizeMarkdownFilename(filename);
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  anchor.style.display = "none";
  document.body.append(anchor);
  try {
    anchor.click();
    return true;
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
