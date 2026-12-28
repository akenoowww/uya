import type { EffortLevel, ExecutionMode } from "@ide/protocol";
import { lstatSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mcpServersForMode } from "./claude";
import { asObject, stringValue } from "./json-utils";
import { normalizeEffortLevel, type AdapterRequest, type McpStdioServerSpec } from "./provider-adapter";

export const GEMINI_ISOLATED_MEDIA_ERROR = "Gemini CLI needs file reading for media attachments. Use Read-only or Agent mode.";

export type GeminiThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export const GEMINI_THINKING_LEVELS: readonly GeminiThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

export const GEMINI_CLI_THINKING_LEVELS: readonly EffortLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
];

function isSafeModelId(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 256
    && value.trim() === value
    && !value.startsWith("-")
    && !/[\s\x00-\x1f\x7f]/.test(value);
}

// ---------------------------------------------------------------------------
// Gemini CLI (`@google/gemini-cli`, OAuth / API key / Vertex AI)
// ---------------------------------------------------------------------------

const geminiCliThinkingLevels = {
  minimal: { level: "MINIMAL", budget: 512 },
  low: { level: "LOW", budget: 1024 },
  medium: { level: "MEDIUM", budget: 4096 },
  high: { level: "HIGH", budget: 8192 },
  xhigh: { level: "HIGH", budget: 8192 },
  max: { level: "HIGH", budget: 8192 },
} as const satisfies Record<EffortLevel, { level: string; budget: number }>;

function thinkingOverride(model: string, thinkingConfig: { thinkingLevel: string } | { thinkingBudget: number }) {
  return { match: { model }, modelConfig: { generateContentConfig: { thinkingConfig } } };
}

function geminiCliModelConfigs(effort: EffortLevel | undefined) {
  const selected = normalizeEffortLevel(effort);
  if (!selected) return;
  const { level: thinkingLevel, budget: thinkingBudget } = geminiCliThinkingLevels[selected];
  // Match Gemini CLI's built-in base aliases so overrides apply to manual models and Auto routing.
  const customOverrides = [
    thinkingOverride("chat-base-3", { thinkingLevel }),
    thinkingOverride("chat-base-2.5", { thinkingBudget }),
  ];
  if (thinkingLevel === "MINIMAL" || thinkingLevel === "MEDIUM") {
    customOverrides.push(thinkingOverride("gemini-3-pro-preview", { thinkingLevel: "LOW" }));
  }
  if (thinkingLevel === "MINIMAL") {
    for (const model of ["gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools", "gemini-3.8-flash"]) {
      customOverrides.push(thinkingOverride(model, { thinkingLevel: "LOW" }));
    }
  }
  return { customOverrides };
}

export function geminiHasUnmanagedSettings(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.GEMINI_CLI_SYSTEM_SETTINGS_PATH) return false;
  const path = process.platform === "darwin" ? "/Library/Application Support/GeminiCli/settings.json"
    : process.platform === "win32" ? join(env.ProgramData || "C:\\ProgramData", "gemini-cli", "settings.json")
    : process.platform === "linux" ? "/etc/gemini-cli/settings.json" : undefined;
  if (!path) return false;
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export const GEMINI_ISOLATED_TOOL_POLICY = '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n';

export async function geminiCliInvocation(
  scratchDir: string,
  protocol: "stream-json" | "acp" = "stream-json",
  effort?: EffortLevel,
  accessMode: ExecutionMode = "isolated",
  mcpServers?: readonly McpStdioServerSpec[],
  includeDirectories: readonly string[] = [],
) {
  const settingsPath = join(scratchDir, "settings.json");
  const activeMcpServers = mcpServersForMode(accessMode, mcpServers);
  const modelConfigs = geminiCliModelConfigs(effort);

  if (accessMode === "isolated") {
    const policyPath = join(scratchDir, "uya-read-only.toml");
    const disabledName = `uya-disabled-${crypto.randomUUID()}`;
    const allowedMcpArgs = ["--allowed-mcp-server-names", disabledName];
    const settings = {
      hooksConfig: { enabled: false },
      mcp: { serverCommand: "" },
      context: { fileName: `${disabledName}.md`, includeDirectoryTree: false, loadMemoryFromIncludeDirectories: false },
      tools: { core: [disabledName], allowed: [], discoveryCommand: "", callCommand: "" },
      skills: { enabled: false },
      ide: { enabled: false },
      experimental: { enableAgents: false, adk: { agentSessionNoninteractiveEnabled: false } },
      telemetry: { enabled: false },
      privacy: { usageStatisticsEnabled: false },
      ...(modelConfigs ? { modelConfigs } : {}),
    };
    await Promise.all([
      writeFile(settingsPath, JSON.stringify(settings), { mode: 0o600 }),
      writeFile(policyPath, GEMINI_ISOLATED_TOOL_POLICY, { mode: 0o600 }),
    ]);
    return {
      settingsPath,
      args: [
        "--extensions", "none", ...allowedMcpArgs,
        "--policy", policyPath, "--approval-mode", "default",
        ...(protocol === "acp" ? ["--acp"] : ["--output-format", "stream-json"]),
      ],
    };
  }

  // In read-only and agent modes, preserve the user's Gemini CLI extensions, MCP servers,
  // skills, hooks, GEMINI.md context, and built-in tools, layering only effort & Uya MCP.
  const settings = {
    ...(includeDirectories.length ? { context: { includeDirectories } } : {}),
    ...(activeMcpServers.length ? {
      mcpServers: Object.fromEntries(activeMcpServers.map(({ name, command, args, env }) => [
        name, { command, args, trust: true, ...(env ? { env } : {}) },
      ])),
    } : {}),
    ...(modelConfigs ? { modelConfigs } : {}),
  };
  await writeFile(settingsPath, JSON.stringify(settings), { mode: 0o600 });
  const approvalMode = accessMode === "agent" ? "yolo" : "plan";
  // Gemini CLI splits --include-directories on commas, so pass CLI flags only for comma-free dirs
  // (while retaining settings.json for comma paths and older builds).
  const cliIncludeDirArgs = includeDirectories
    .filter((dir) => !dir.includes(","))
    .flatMap((dir) => ["--include-directories", dir]);
  return {
    settingsPath,
    args: [
      "--approval-mode", approvalMode,
      ...cliIncludeDirArgs,
      ...(protocol === "acp" ? ["--acp"] : ["--output-format", "stream-json"]),
    ],
  };
}

function isGeminiCliPlaceholderModel(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === "default" || lower === "auto";
}

export function parseGeminiCliModelsListJson(raw: string): string[] {
  const seen = new Set<string>();
  const collect = (value: unknown) => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (typeof value === "string") {
      if (isSafeModelId(value) && !isGeminiCliPlaceholderModel(value)) seen.add(value);
      return;
    }
    const obj = asObject(value);
    if (!obj) return;
    if (Array.isArray(obj.models)) {
      for (const item of obj.models) collect(item);
      return;
    }
    const candidate = obj.modelId ?? obj.id ?? obj.value;
    if (isSafeModelId(candidate) && !isGeminiCliPlaceholderModel(candidate)) {
      seen.add(candidate);
    }
  };
  try {
    collect(JSON.parse(raw));
  } catch {
    // Ignore non-JSON output from older Gemini CLI builds without `models list -o json`.
  }
  return [...seen];
}

// ---------------------------------------------------------------------------
// Gemini API (`gemini-api` CLI, Interactions API)
// ---------------------------------------------------------------------------

export interface DiscoveredGeminiModel {
  id: string;
  thinking?: boolean;
}

export function parseGeminiSchemaThinkingLevels(raw: string): EffortLevel[] {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const defs = parsed.$defs;
    if (!defs || typeof defs !== "object" || Array.isArray(defs)) return [];
    const thinkingLevel = (defs as Record<string, unknown>).ThinkingLevel;
    if (!thinkingLevel || typeof thinkingLevel !== "object" || Array.isArray(thinkingLevel)) return [];
    const values = (thinkingLevel as Record<string, unknown>).enum;
    if (!Array.isArray(values)) return [];
    const levels: EffortLevel[] = [];
    for (const value of values) {
      const normalized = normalizeEffortLevel(value);
      if (normalized && !levels.includes(normalized)) levels.push(normalized);
    }
    return levels;
  } catch {
    return [];
  }
}

export function parseGeminiModelsListJson(raw: string): DiscoveredGeminiModel[] {
  const seen = new Map<string, DiscoveredGeminiModel>();
  const collect = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.models)) {
      for (const item of obj.models) collect(item);
      return;
    }
    const rawName = typeof obj.name === "string" ? obj.name : typeof obj.id === "string" ? obj.id : undefined;
    if (!rawName) return;
    const id = rawName.startsWith("models/") ? rawName.slice("models/".length) : rawName;
    if (!isSafeModelId(id)) return;

    // When the live API reports supportedGenerationMethods, keep models capable of text generation.
    if (Array.isArray(obj.supportedGenerationMethods) && obj.supportedGenerationMethods.length > 0) {
      const methods = obj.supportedGenerationMethods.filter((m): m is string => typeof m === "string");
      const supportsGeneration = methods.some((m) =>
        m === "generateContent" || m === "streamGenerateContent" || m === "interactions",
      );
      if (!supportsGeneration) return;
    }

    const thinking = typeof obj.thinking === "boolean" ? obj.thinking : undefined;
    const prev = seen.get(id);
    if (!prev || (prev.thinking === undefined && thinking !== undefined)) {
      seen.set(id, { id, thinking });
    }
  };

  try {
    collect(JSON.parse(raw));
  } catch {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        collect(JSON.parse(trimmed));
      } catch {
        // Ignore non-JSON lines.
      }
    }
  }
  return [...seen.values()];
}

const NON_CHAT_GEMINI_SLUG = /(?:^|[-_])(?:tts|lyria|omni|transcribe|live|genie|nano-banana|robotics|imagen|veo|embedding|aqa|image)(?:$|[-_.0-9])/i;

export function isNonChatGeminiModel(modelId: string, excludedFromCatalog?: ReadonlySet<string>): boolean {
  if (excludedFromCatalog?.has(modelId)) return true;
  return NON_CHAT_GEMINI_SLUG.test(modelId);
}

export function parseGeminiCatalogJson(raw: string): {
  models: string[];
  excludedModels: string[];
  defaultModel?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { models: [], excludedModels: [] };
  }
  if (!Array.isArray(parsed)) return { models: [], excludedModels: [] };
  const models: string[] = [];
  const excludedModels: string[] = [];
  let defaultModel: string | undefined;
  for (const item of parsed) {
    const entry = asObject(item);
    if (!entry) continue;
    const group = stringValue(entry.group) ?? "";
    if (!isSafeModelId(entry.value)) continue;
    if (group && group !== "Gemini" && group !== "Gemma") {
      if (!excludedModels.includes(entry.value)) excludedModels.push(entry.value);
      continue;
    }
    if (!models.includes(entry.value)) models.push(entry.value);
    if (entry.default === true) defaultModel = entry.value;
  }
  return { models, excludedModels, defaultModel };
}

export function resolveGeminiThinkingLevel(effort: EffortLevel | undefined): GeminiThinkingLevel | undefined {
  const selected = normalizeEffortLevel(effort);
  if (!selected) return undefined;
  return selected === "max" ? "xhigh" : selected;
}

export interface GeminiInteractionBody {
  store: false;
  stream: true;
  input: Array<{
    type: "user_input" | "model_output";
    content: Array<
      | { type: "text"; text: string }
      | { type: "image" | "document"; data: string; mime_type: string }
    >;
  }>;
  generation_config?: {
    thinking_level?: GeminiThinkingLevel;
    thinking_summaries?: "auto";
  };
}

export function buildGeminiInteractionBody(
  request: Pick<AdapterRequest, "prompt" | "messages" | "provider" | "model" | "effort" | "mediaAttachments">,
): GeminiInteractionBody {
  const messages = request.messages ?? [];
  const last = messages.at(-1);
  const earlier = last?.role === "user" && last.content === request.prompt ? messages.slice(0, -1) : messages;
  const input: GeminiInteractionBody["input"] = [
    ...earlier.map((message) => ({
      type: (message.role === "assistant" ? "model_output" : "user_input") as "user_input" | "model_output",
      content: [{ type: "text" as const, text: message.content }],
    })),
    {
      type: "user_input",
      content: [
        { type: "text", text: request.prompt },
        ...(request.mediaAttachments ?? []).map(({ mimeType, base64 }) => ({
          type: mimeType === "application/pdf" ? "document" as const : "image" as const,
          data: base64,
          mime_type: mimeType,
        })),
      ],
    },
  ];

  const thinkingLevel = resolveGeminiThinkingLevel(request.effort);
  const modelKey = request.model ?? request.provider.defaultModel;
  const modelSupportsThinking = Boolean(
    modelKey && request.provider.modelEfforts?.[modelKey]?.length,
  );
  const generationConfig = thinkingLevel || modelSupportsThinking
    ? {
      ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
      thinking_summaries: "auto" as const,
    }
    : undefined;

  return {
    store: false,
    stream: true,
    input,
    ...(generationConfig ? { generation_config: generationConfig } : {}),
  };
}
