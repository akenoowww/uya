import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentInputRequest, ApprovalRequest, ArenaBenchmarkEntry, ArenaSummary, CapabilityDomain,
  CapabilityPack, CheckpointSummary, ConversationSummary, ConversationUsage, DomainPreferenceOverride, ExecutionMode,
  MediaAttachment, MissionPlan, Provider, ProviderUsageStats, RoutingRule, RunAttachmentSummary, RunDetail,
  RunEvent, RunEventPayload, RunInput, RunSummary, UsageStats,
} from "@ide/protocol";
import { migrateHistory } from "./history-migrations";
import { tokenCount } from "./json-utils";
import { RpcError } from "./validation";

import { readRunEvent } from "./tool-result";
export type { RunEventPayload } from "@ide/protocol";

export interface ModelOutcomeRow {
  workspace: string;
  providerId: string;
  model: string;
  verifyPassed: number;
  verifyTotal: number;
  arenaWins: number;
  updatedAt: number;
}

type StoredValue = { value: string };
type HistoryFilters = { query?: string; workspacePath?: string | null };
type StoredConversation = StoredValue & {
  conversation_id: string;
  workspace: string;
  first_prompt: string;
  first_attachment: string | null;
  custom_title: string | null;
  turn_count: number;
};
type StoredRunInput = Omit<RunInput, "mediaAttachments"> & {
  mediaAttachments?: Omit<MediaAttachment, "base64">[];
};
export type StoredCheckpoint = { summary: CheckpointSummary; metadata: string };
type CheckpointSummaryRow = {
  id: string;
  workspace: string;
  run_id: string | null;
  created_at: number;
  restored_at: number | null;
  label: string;
  files_count: number;
};
type CheckpointRow = CheckpointSummaryRow & { metadata: string };
type UsageTotals = Omit<ProviderUsageStats, "providerName" | "avgTtftMs" | "cachedInputTokens" | "estimatedCostUsd"> & {
  providerName?: string;
  cachedInputTokens: number;
  estimatedCostUsd: number;
  ttftSum: number;
  ttftCount: number;
};
const CONVERSATION_TITLE_LIMIT = 80;

type TokenRates = readonly [input: number, cachedInput: number, output: number];
type ReferenceRates = { fallback: TokenRates; models: readonly (readonly [RegExp, TokenRates])[] };

// Standard text API reference rates in USD per million tokens. Subscriptions,
// cache storage, and varying region or context tiers are outside this estimate.
const openAiRates: ReferenceRates = {
  fallback: [1.25, 0.125, 10],
  models: [
    [/^gpt-6\.2-astra(?:-|$)/u, [8, 0.4, 40]],
    [/^gpt-6(?:\.\d+)?-astra(?:-|$)/u, [10, 1, 50]],
    [/^gpt-6\.[12]-sol(?:-|$)/u, [2, 0.1, 10]],
    [/^gpt-6(?:\.\d+)?-sol(?:-|$)/u, [2, 0.2, 10]],
    [/^gpt-6(?:\.\d+)?(?:-|$)/u, [2, 0.2, 10]],
    [/^gpt-5\.(?:5|6)(?:-|$)/u, [5, 0.5, 30]],
    [/^gpt-5(?:\.1-codex)?-mini(?:-|$)/u, [0.25, 0.025, 2]],
    [/^gpt-5-nano(?:-|$)/u, [0.05, 0.005, 0.4]],
    [/^gpt-5\.2(?:-|$)/u, [1.75, 0.175, 14]],
    [/^gpt-5\.4-mini(?:-|$)/u, [0.75, 0.075, 4.5]],
    [/^gpt-5\.4(?:-|$)/u, [2.5, 0.25, 15]],
    [/^gpt-4\.1-mini(?:-|$)/u, [0.4, 0.1, 1.6]],
    [/^gpt-4\.1(?:-|$)/u, [2, 0.5, 8]],
  ],
};
const claudeRates: ReferenceRates = {
  fallback: [3, 0.3, 15],
  models: [
    [/\bopus-5(?:-[56]|\.\d+)(?:-|$)/u, [4, 0.2, 20]],
    [/\bopus-5(?:-|$)/u, [5, 0.5, 25]],
    [/\bsonnet-5(?:[.-]\d+)?(?:-|$)/u, [2, 0.1, 10]],
    [/\bsonnet-4[.-]6(?:-|$)/u, [3, 0.3, 15]],
    [/\bopus-4(?:-1)?(?:-\d{8})?$/u, [15, 1.5, 75]],
    [/\bopus\b/u, [5, 0.5, 25]],
    [/\bhaiku\b/u, [1, 0.1, 5]],
  ],
};
const geminiRates: ReferenceRates = {
  fallback: [0.3, 0.03, 2.5],
  models: [
    [/^gemini-(?:4-(?:carbon|argon)|pro-orchestrator-carbon)(?:-|$)/u, [4, 0.2, 20]],
    [/^gemini-(?:4-neon|pro-orchestrator(?:-neon)?)(?:-|$)/u, [3, 0.15, 15]],
    [/^gemini-(?:4-hydrogen|helium)(?:-|$)/u, [1.5, 0.075, 7.5]],
    [/^gemini-2\.5-pro(?:-|$)/u, [1.25, 0.125, 10]],
    [/^gemini-3(?:\.\d+)?-pro(?:-|$)/u, [2, 0.2, 12]],
    [/\bflash-lite\b/u, [0.1, 0.01, 0.4]],
    [/^gemini-3\.8-flash(?:-|$)/u, [1.5, 0.15, 7.5]],
    [/^gemini-3\.5-flash(?:-|$)/u, [1.5, 0.15, 9]],
    [/^gemini-3(?:\.\d+)?-flash(?:-|$)/u, [0.5, 0.05, 3]],
  ],
};
const qwenRates: ReferenceRates = {
  fallback: [0.4, 0.08, 1.2],
  models: [
    [/^qwen3-coder-flash(?:-|$)/u, [0.144, 0.0288, 0.574]],
    [/^qwen3-coder-plus(?:-|$)/u, [1, 0.2, 5]],
  ],
};
const kimiRates: ReferenceRates = {
  fallback: [3, 0.3, 15],
  models: [
    [/^(?:kimi-)?k2\.5(?:-|$)/u, [0.6, 0.1, 3]],
    [/^(?:kimi-)?k3(?:\.\d+)?(?:-|$)/u, [3, 0.3, 15]],
  ],
};
const providerRates = new Map<string, ReferenceRates>([
  ["codex", openAiRates], ["openai", openAiRates],
  ["claude", claudeRates], ["anthropic", claudeRates],
  ["gemini", geminiRates], ["gemini-api", geminiRates], ["google", geminiRates], ["antigravity", geminiRates],
  ["qwen", qwenRates],
  ["kimi", kimiRates], ["kimi-code", kimiRates], ["moonshot", kimiRates],
]);

export function estimateRunCostUsd(
  providerId: string, model: string | undefined, inputTokens?: number, cachedInputTokens?: number, outputTokens?: number,
): number | undefined {
  const id = providerId.toLowerCase();
  const modelId = model?.trim().toLowerCase().split("/").at(-1)?.replace(/[ _]+/gu, "-") ?? "";
  const reference = id === "antigravity" && modelId.includes("claude") ? claudeRates : providerRates.get(id);
  if (!reference) return undefined;
  const input = tokenCount(inputTokens);
  const cached = tokenCount(cachedInputTokens);
  const output = tokenCount(outputTokens);
  if (input === undefined && cached === undefined && output === undefined) return undefined;

  const [inputRate, cachedRate, outputRate] = reference.models.find(([pattern]) => pattern.test(modelId))?.[1]
    ?? reference.fallback;
  // Claude reports uncached input and cache reads as separate counters.
  const separateCache = id === "claude" || id === "anthropic";
  const totalInput = input ?? cached ?? 0;
  const cacheHit = separateCache ? cached ?? 0 : Math.min(totalInput, cached ?? 0);
  const uncachedInput = separateCache ? input ?? 0 : totalInput - cacheHit;
  return (uncachedInput * inputRate + cacheHit * cachedRate + (output ?? 0) * outputRate) / 1_000_000;
}

function checkpointSummary(row: CheckpointSummaryRow): CheckpointSummary {
  return {
    id: row.id, workspacePath: row.workspace, createdAt: row.created_at, label: row.label, filesCount: row.files_count,
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    ...(row.restored_at === null ? {} : { restoredAt: row.restored_at }),
  };
}

function storedCheckpoint(row: CheckpointRow): StoredCheckpoint {
  return { summary: checkpointSummary(row), metadata: row.metadata };
}

function usageSummary({
  providerName, ttftSum, ttftCount, cachedInputTokens, estimatedCostUsd, ...stats
}: UsageTotals): ProviderUsageStats {
  const cost = Number(estimatedCostUsd.toFixed(4));
  return {
    ...stats, providerName: providerName ?? stats.providerId,
    ...(ttftCount > 0 ? { avgTtftMs: Math.round(ttftSum / ttftCount) } : {}),
    ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
    ...(cost > 0 ? { estimatedCostUsd: cost } : {}),
  };
}

function runSearch(query: string | undefined) {
  const search = query?.trim();
  if (!search) return undefined;
  const tokens = search.match(/[\p{L}\p{N}\p{Co}][\p{L}\p{N}\p{M}\p{Co}]*/gu);
  if (tokens) {
    return { where: "run_search MATCH ?", bindings: [tokens.map((token) => `"${token}"*`).join(" ")] };
  }
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  return {
    where: "(run_search.prompt LIKE ? ESCAPE '\\' OR run_search.response LIKE ? ESCAPE '\\')",
    bindings: [pattern, pattern],
  };
}

function conversationTitle(prompt: string, attachment?: RunAttachmentSummary): string {
  if (!prompt.trim() && attachment) {
    const { kind, name } = attachment;
    prompt = kind === "image" || kind === "document" ? `[${kind}] ${name}` : name;
  }
  const title = prompt.trim().replace(/\s+/gu, " ");
  if (title.length <= CONVERSATION_TITLE_LIMIT) return title;
  const clipped = title.slice(0, CONVERSATION_TITLE_LIMIT - 1).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
  const lastSpace = clipped.lastIndexOf(" ");
  if (lastSpace >= CONVERSATION_TITLE_LIMIT / 2 && title[clipped.length] !== " ") {
    return `${clipped.slice(0, lastSpace)}…`;
  }
  return `${clipped}…`;
}

export class History {
  private readonly db: Database;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const path = join(dataDir, "history.sqlite");
    closeSync(openSync(path, "a", 0o600));
    this.db = new Database(path, { strict: true });
    try {
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
      migrateHistory(this.db);
      this.db.exec("PRAGMA journal_mode = WAL");
      for (const row of this.db.query<StoredValue, []>(
        "SELECT value FROM runs WHERE status = 'running'",
      ).all()) {
        const run = JSON.parse(row.value) as RunSummary;
        this.append(run.id, { type: "status", run: {
          ...run,
          status: "failed",
          finishedAt: Date.now(),
          error: "The orchestrator shut down before this run finished.",
        } });
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  create(run: RunSummary, input: RunInput, workspace: string | undefined) {
    return this.db.transaction(() => {
      this.insertRun(run, input, workspace);
      this.db.run(
        "INSERT INTO run_search (run_id, prompt, response) VALUES (?, ?, '')", [run.id, run.prompt],
      );
      return this.append(run.id, { type: "status", run });
    })();
  }

  append(runId: string, payload: RunEventPayload): RunEvent {
    return this.db.transaction(() => {
      const row = this.db.query<{ seq: number }, [string]>(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM run_events WHERE run_id = ?",
      ).get(runId)!;
      const event = { ...payload, runId, seq: row.seq } satisfies RunEvent;
      this.insertEvent(event);
      if (payload.type === "status") {
        this.db.run("UPDATE runs SET status = ?, value = ? WHERE id = ?", [
          payload.run.status, JSON.stringify(payload.run), runId,
        ]);
        if (payload.run.status !== "running") this.refreshRunSearch(runId, payload.run.prompt);
      }
      return event;
    }).immediate();
  }

  raw(runId: string, providerId: string, line: string) {
    this.db.run("INSERT INTO raw_events (run_id, provider_id, line) VALUES (?, ?, ?)", [
      runId, providerId, line,
    ]);
  }

  summary(id: string): RunSummary | undefined {
    const row = this.db.query<StoredValue, [string]>("SELECT value FROM runs WHERE id = ?").get(id);
    return row ? JSON.parse(row.value) : undefined;
  }

  events(id: string, after = 0): RunEvent[] {
    return this.db.query<StoredValue, [string, number]>(
      "SELECT value FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq",
    ).all(id, after).map(({ value }) => readRunEvent(value));
  }

  get(id: string): RunDetail | undefined {
    const row = this.db.query<{ value: string; workspace: string | null }, [string]>(`
      SELECT r.value, c.workspace FROM runs AS r LEFT JOIN conversation_runs AS c ON c.run_id = r.id
      WHERE r.id = ?
    `).get(id);
    if (!row) return undefined;
    return { run: JSON.parse(row.value), events: this.events(id), workspacePath: row.workspace || null };
  }

  recentActivity(workspace: string): RunSummary[] {
    return this.db.query<StoredValue, [string]>(`
      SELECT r.value FROM runs AS r JOIN conversation_runs AS c ON c.run_id = r.id
      WHERE c.workspace = ?
      ORDER BY (r.status = 'running') DESC, COALESCE(json_extract(r.value, '$.finishedAt'), r.started_at) DESC, r.rowid DESC
      LIMIT 50
    `).all(workspace).map(({ value }) => JSON.parse(value));
  }

  liveDetails(id: string) {
    // Keep transcripts, tool output and thinking out of the activity feed.
    const pending = new Map<string, ApprovalRequest>();
    const inputs = new Map<string, AgentInputRequest>();
    const events = this.db.query<StoredValue, [string]>(`
      SELECT value FROM run_events WHERE run_id = ?
      AND json_extract(value, '$.type') IN ('approval_request', 'approval_resolved', 'input_request', 'input_resolved') ORDER BY seq
    `).all(id);
    for (const row of events) {
      const event: RunEvent = JSON.parse(row.value);
      if (event.type === "approval_request") pending.set(event.request.requestId, event.request);
      if (event.type === "approval_resolved") pending.delete(event.requestId);
      if (event.type === "input_request") inputs.set(event.request.requestId, event.request);
      if (event.type === "input_resolved") inputs.delete(event.requestId);
    }
    const last = this.db.query<StoredValue, [string]>(`
      SELECT substr(json_extract(value, '$.meta.name'), 1, 200) AS value
      FROM run_events WHERE run_id = ? AND json_extract(value, '$.type') = 'tool'
        AND json_extract(value, '$.meta.name') IS NOT NULL
      ORDER BY seq DESC LIMIT 1
    `).get(id);
    return { approvals: [...pending.values()], inputs: [...inputs.values()], tool: last?.value };
  }

  list(limit: number, options?: HistoryFilters): RunSummary[] {
    const workspace = options?.workspacePath;
    const scoped = workspace !== undefined;
    const search = runSearch(options?.query);
    return this.db.query<StoredValue, (string | number)[]>(`
      SELECT r.value FROM runs AS r
      ${scoped ? "JOIN conversation_runs AS c ON c.run_id = r.id" : ""}
      ${search ? "JOIN run_search ON run_search.run_id = r.id" : ""}
      WHERE ${scoped ? "c.workspace = ?" : "1"} ${search ? `AND ${search.where}` : ""}
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?
    `).all(...(scoped ? [workspace ?? ""] : []), ...(search?.bindings ?? []), limit)
      .map(({ value }) => JSON.parse(value));
  }

  conversations(limit: number, options?: HistoryFilters): ConversationSummary[] {
    const workspace = options?.workspacePath;
    const scoped = workspace !== undefined;
    const search = runSearch(options?.query);
    const rows = this.db.query<StoredConversation, (string | number)[]>(`
      WITH turns AS (
        SELECT c.conversation_id, c.workspace, r.started_at, r.rowid AS run_rowid,
          FIRST_VALUE(r.rowid) OVER chronological AS first_run_rowid,
          ROW_NUMBER() OVER chronological AS turn,
          COUNT(*) OVER (PARTITION BY c.workspace, c.conversation_id) AS turn_count
        FROM conversation_runs AS c JOIN runs AS r ON r.id = c.run_id
        WHERE ${scoped ? "c.workspace = ?" : "1"}
          AND c.conversation_id NOT LIKE 'sub\\_%' ESCAPE '\\'
          AND COALESCE(json_extract(r.value, '$.originActor.kind'), '') NOT IN ('consult', 'red_team')
        ${search ? `AND (c.workspace, c.conversation_id) IN (
          SELECT matched.workspace, matched.conversation_id FROM run_search
          JOIN conversation_runs AS matched ON matched.run_id = run_search.run_id
          WHERE ${search.where}
        )` : ""}
        WINDOW chronological AS (PARTITION BY c.workspace, c.conversation_id ORDER BY r.started_at, r.rowid)
      )
      SELECT t.conversation_id, t.workspace, t.turn_count, latest.value, titles.title AS custom_title,
        COALESCE(json_extract(first.value, '$.prompt'), '') AS first_prompt,
        json_extract(first.value, '$.attachments[0]') AS first_attachment
      FROM turns AS t
      JOIN runs AS first ON first.rowid = t.first_run_rowid
      JOIN runs AS latest ON latest.rowid = t.run_rowid
      LEFT JOIN conversation_titles AS titles ON titles.workspace = t.workspace AND titles.conversation_id = t.conversation_id
      WHERE t.turn = t.turn_count
      ORDER BY t.started_at DESC, t.run_rowid DESC LIMIT ?
    `).all(...(scoped ? [workspace ?? ""] : []), ...(search?.bindings ?? []), limit);

    return rows.map((row) => {
      const run = JSON.parse(row.value) as RunSummary;
      return {
        id: row.conversation_id,
        workspacePath: row.workspace || null,
        title: row.custom_title ?? conversationTitle(
          row.first_prompt, row.first_attachment === null ? undefined : JSON.parse(row.first_attachment),
        ),
        providerId: run.providerId,
        providerName: run.providerName,
        model: run.model,
        effort: run.effort,
        turnCount: row.turn_count,
        lastRunAt: run.startedAt,
        lastStatus: run.status,
      };
    });
  }

  renameConversation(id: string, workspace: string | undefined, title: string): { id: string; title: string } {
    const trimmed = title.trim();
    const { changes } = this.db.run(`
      INSERT INTO conversation_titles (workspace, conversation_id, title, updated_at)
      SELECT workspace, conversation_id, ?, ? FROM conversation_runs
      WHERE workspace = ? AND conversation_id = ? LIMIT 1
      ON CONFLICT (workspace, conversation_id) DO UPDATE SET
        title = excluded.title, updated_at = excluded.updated_at
    `, [trimmed, Date.now(), workspace ?? "", id]);
    if (!changes) throw new RpcError(-32004, "Conversation not found.");
    return { id, title: trimmed };
  }

  hasActiveConversation(id: string, workspace: string | undefined): boolean {
    return this.db.query<{ run_id: string }, [string, string]>(`
      SELECT c.run_id FROM conversation_runs AS c JOIN runs AS r ON r.id = c.run_id
      WHERE c.workspace = ? AND c.conversation_id = ? AND r.status = 'running' LIMIT 1
    `).get(workspace ?? "", id) !== null;
  }

  conversation(id: string, workspace: string | undefined, limit: number, completedOnly = false, beforeRunId?: string): RunDetail[] {
    // Match the sort order even when two turns have the same timestamp. A
    // cursor from another conversation or project must never select a page.
    const rows = this.db.query<StoredValue, [string, string, number, string | null, number]>(`
      SELECT r.value FROM conversation_runs AS c JOIN runs AS r ON r.id = c.run_id
      WHERE c.workspace = ?1 AND c.conversation_id = ?2 AND (?3 = 0 OR r.status = 'succeeded')
        AND (?4 IS NULL OR (r.started_at, r.rowid) < (
          SELECT anchor.started_at, anchor.rowid
          FROM conversation_runs AS member JOIN runs AS anchor ON anchor.id = member.run_id
          WHERE member.workspace = ?1 AND member.conversation_id = ?2 AND member.run_id = ?4
        ))
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?5
    `).all(workspace ?? "", id, completedOnly ? 1 : 0, beforeRunId ?? null, limit);
    return rows.reverse().map(({ value }) => {
      const run = JSON.parse(value) as RunSummary;
      return { run, events: this.events(run.id), workspacePath: workspace ?? null };
    });
  }

  conversationUsage(id: string, workspace: string | undefined): ConversationUsage {
    // Aggregate summaries for the entire conversation without fetching the potentially
    // large event logs or returning another project's costs.
    const counts = this.db.query<Omit<ConversationUsage, "total">, [string, string]>(`
      SELECT COUNT(*) AS runs,
        COUNT(COALESCE(json_extract(r.value, '$.inputTokens'), json_extract(r.value, '$.outputTokens'))) AS measured,
        COUNT(json_extract(r.value, '$.estimatedCostUsd')) AS priced,
        TOTAL(json_extract(r.value, '$.estimatedCostUsd')) AS amount,
        TOTAL(json_extract(r.value, '$.inputTokens')) AS input,
        TOTAL(json_extract(r.value, '$.cachedInputTokens')) AS cached,
        TOTAL(json_extract(r.value, '$.outputTokens')) AS output
      FROM conversation_runs AS c JOIN runs AS r ON r.id = c.run_id
      WHERE c.workspace = ? AND c.conversation_id = ? AND json_extract(r.value, '$.forkedFromRunId') IS NULL
    `).get(workspace ?? "", id)!;
    return { ...counts, total: counts.input + counts.output };
  }

  forkConversation(sourceConversationId: string, workspace: string | undefined, upToRunId?: string): {
    conversationId: string; runs: RunDetail[];
  } {
    return this.db.transaction(() => {
      const rows = this.db.query<StoredValue & { id: string; input: string }, [string, string]>(`
        SELECT r.id, r.input, r.value FROM conversation_runs AS c JOIN runs AS r ON r.id = c.run_id
        WHERE c.workspace = ? AND c.conversation_id = ?
        ORDER BY r.started_at, r.rowid
      `).all(workspace ?? "", sourceConversationId);
      if (rows.length === 0) throw new RpcError(-32004, "Conversation not found.");
      const end = upToRunId === undefined ? rows.length : rows.findIndex((row) => row.id === upToRunId) + 1;
      if (end === 0) throw new RpcError(-32004, "Run not found in this conversation.");

      const conversationId = crypto.randomUUID().replaceAll("-", "");
      const runs = rows.slice(0, end).map(({ id, input, value }) => {
        const source = JSON.parse(value) as RunSummary;
        const sourceInput = JSON.parse(input) as StoredRunInput;
        const newRunId = crypto.randomUUID();
        const copy = (summary: RunSummary): RunSummary => {
          const { checkpointId, providerSessionId, ...rest } = summary;
          return { ...rest, id: newRunId, conversationId, forkedFromRunId: summary.forkedFromRunId ?? id };
        };
        const run = copy(source);
        this.insertRun(run, { ...sourceInput, conversationId }, workspace);
        const events = this.events(id).map((event): RunEvent => event.type === "status"
          ? { ...event, runId: run.id, run: copy(event.run) }
          : { ...event, runId: run.id });
        for (const event of events) this.insertEvent(event);
        if (run.status === "running") {
          // A fork has the source events captured so far and no provider executing that turn.
          const snapshot: RunSummary = { ...run, status: "cancelled", finishedAt: Date.now() };
          events.push(this.append(run.id, { type: "status", run: snapshot }));
          return { run: snapshot, events, workspacePath: workspace ?? null };
        }
        this.refreshRunSearch(run.id, run.prompt);
        return { run, events, workspacePath: workspace ?? null };
      });
      return { conversationId, runs };
    }).immediate();
  }

  deleteRun(id: string): boolean {
    return this.db.transaction(() => this.deleteRuns([id])).immediate();
  }

  deleteConversation(id: string, workspace: string | undefined): boolean {
    return this.db.transaction(() => {
      const rows = this.db.query<{ run_id: string }, [string, string]>(
        "SELECT run_id FROM conversation_runs WHERE workspace = ? AND conversation_id = ?",
      ).all(workspace ?? "", id);
      this.clearProviderSessions(workspace, id);
      return rows.length > 0 && this.deleteRuns(rows.map(({ run_id }) => run_id));
    }).immediate();
  }

  getProviderSession(
    workspace: string | undefined, conversationId: string, providerId: string, accessMode: ExecutionMode,
  ): string | undefined {
    return this.db.query<{ session_id: string }, [string, string, string, ExecutionMode]>(`
      SELECT session_id FROM provider_sessions
      WHERE workspace = ? AND conversation_id = ? AND provider_id = ? AND access_mode = ?
    `).get(workspace ?? "", conversationId, providerId, accessMode)?.session_id;
  }

  saveProviderSession(
    workspace: string | undefined, conversationId: string, providerId: string, accessMode: ExecutionMode, sessionId: string,
  ): void {
    this.db.run(`
      INSERT INTO provider_sessions (workspace, conversation_id, provider_id, access_mode, session_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace, conversation_id, provider_id, access_mode) DO UPDATE SET
        session_id = excluded.session_id, updated_at = excluded.updated_at
    `, [workspace ?? "", conversationId, providerId, accessMode, sessionId, Date.now()]);
  }

  clearProviderSessions(workspace: string | undefined, conversationId: string): void {
    this.db.run("DELETE FROM provider_sessions WHERE workspace = ? AND conversation_id = ?", [
      workspace ?? "", conversationId,
    ]);
  }

  saveCheckpoint({ summary, metadata }: StoredCheckpoint): void {
    this.db.run(`
      INSERT INTO checkpoints (id, workspace, run_id, created_at, restored_at, label, files_count, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET workspace = excluded.workspace, run_id = excluded.run_id,
        created_at = excluded.created_at, restored_at = excluded.restored_at, label = excluded.label,
        files_count = excluded.files_count, metadata = excluded.metadata
    `, [
      summary.id, summary.workspacePath, summary.runId ?? null, summary.createdAt, summary.restoredAt ?? null,
      summary.label, summary.filesCount, metadata,
    ]);
  }

  getCheckpoint(id: string): StoredCheckpoint | undefined {
    const row = this.db.query<CheckpointRow, [string]>("SELECT * FROM checkpoints WHERE id = ?").get(id);
    return row ? storedCheckpoint(row) : undefined;
  }

  listCheckpoints(workspace: string, limit = 20): CheckpointSummary[] {
    return this.db.query<CheckpointSummaryRow, [string, number]>(`
      SELECT id, workspace, run_id, created_at, restored_at, label, files_count FROM checkpoints
      WHERE workspace = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(workspace, limit).map(checkpointSummary);
  }

  markCheckpointRestored(id: string, restoredAt: number): void {
    this.db.run("UPDATE checkpoints SET restored_at = ? WHERE id = ?", [restoredAt, id]);
  }

  deleteOldCheckpoints(workspace: string, keep: number): StoredCheckpoint[] {
    if (!Number.isSafeInteger(keep) || keep < 0) throw new RangeError("Keep must be a nonnegative integer.");
    return this.db.transaction(() => {
      const rows = this.db.query<CheckpointRow, [string, number]>(`
        SELECT * FROM checkpoints WHERE workspace = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
      `).all(workspace, keep);
      if (rows.length > 0) {
        this.db.run("DELETE FROM checkpoints WHERE id IN (SELECT value FROM json_each(?))", [
          JSON.stringify(rows.map(({ id }) => id)),
        ]);
      }
      return rows.map(storedCheckpoint);
    }).immediate();
  }

  saveArena(arena: ArenaSummary): void {
    this.db.run(`
      INSERT INTO arenas (id, workspace, created_at, status, value) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET workspace = excluded.workspace, created_at = excluded.created_at,
        status = excluded.status, value = excluded.value
    `, [arena.id, arena.workspacePath, arena.createdAt, arena.status, JSON.stringify(arena)]);
  }

  getArena(id: string): ArenaSummary | undefined {
    const row = this.db.query<StoredValue, [string]>("SELECT value FROM arenas WHERE id = ?").get(id);
    return row ? JSON.parse(row.value) as ArenaSummary : undefined;
  }

  listArenas(workspacePath?: string, limit = 20): ArenaSummary[] {
    return this.db.query<StoredValue, (string | number)[]>(`
      SELECT value FROM arenas ${workspacePath === undefined ? "" : "WHERE workspace = ?"}
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(...(workspacePath === undefined ? [] : [workspacePath]), limit)
      .map(({ value }) => JSON.parse(value) as ArenaSummary);
  }

  usage(days = 30): UsageStats {
    const providers = new Map<string, UsageTotals>();
    const rows = this.db.query<StoredValue, [number]>(`
      SELECT value FROM runs WHERE started_at >= ? ORDER BY started_at DESC, rowid DESC
    `).iterate(Date.now() - days * 86_400_000);
    let totalRuns = 0;
    for (const { value } of rows) {
      const run = JSON.parse(value) as RunSummary;
      if (run.forkedFromRunId) continue;
      let totals = providers.get(run.providerId);
      if (!totals) {
        totals = {
          providerId: run.providerId, runs: 0, succeeded: 0, failed: 0,
          inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, estimatedCostUsd: 0,
          ttftSum: 0, ttftCount: 0, efforts: {},
        };
        providers.set(run.providerId, totals);
      }
      totalRuns += 1;
      totals.providerName ??= run.providerName;
      totals.runs += 1;
      if (run.status === "succeeded") totals.succeeded += 1;
      if (run.status === "failed") totals.failed += 1;
      if (typeof run.ttftMs === "number") {
        totals.ttftSum += run.ttftMs;
        totals.ttftCount += 1;
      }
      totals.inputTokens += run.inputTokens ?? 0;
      totals.cachedInputTokens += run.cachedInputTokens ?? 0;
      totals.outputTokens += run.outputTokens ?? 0;
      totals.estimatedCostUsd += run.estimatedCostUsd ?? estimateRunCostUsd(
        run.providerId, run.model, run.inputTokens, run.cachedInputTokens, run.outputTokens,
      ) ?? 0;
      if (run.effort) totals.efforts[run.effort] = (totals.efforts[run.effort] ?? 0) + 1;
    }
    const byProvider = [...providers.values()].sort((a, b) => b.runs - a.runs).map(usageSummary);
    return { days, totalRuns, byProvider };
  }

  rules(): RoutingRule[] {
    return this.setting("routingRules");
  }

  setRules(rules: RoutingRule[]): RoutingRule[] {
    this.saveSetting("routingRules", rules);
    return rules;
  }

  customProviders(): Provider[] {
    return this.setting("customProviders");
  }

  saveCustomProvider(provider: Provider) {
    const providers = this.customProviders();
    const index = providers.findIndex((item) => item.id === provider.id);
    if (index < 0) providers.push(provider);
    else providers[index] = provider;
    this.saveSetting("customProviders", providers);
  }

  removeCustomProvider(id: string): boolean {
    const providers = this.customProviders();
    const remaining = providers.filter((provider) => provider.id !== id);
    if (remaining.length === providers.length) return false;
    this.db.transaction(() => {
      this.saveSetting("customProviders", remaining);
      this.setRules(this.rules().filter((rule) => rule.providerId !== id));
    })();
    return true;
  }

  replaceArenaRatings(entries: readonly ArenaBenchmarkEntry[], syncedAt: number, source: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM arena_ratings");
      const stmt = this.db.prepare(
        "INSERT INTO arena_ratings (model_slug, domain, display_name, organization, elo, rank, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (const entry of entries) {
        stmt.run(
          entry.modelSlug,
          entry.domain,
          entry.displayName,
          entry.organization ?? null,
          entry.elo,
          entry.rank,
          entry.updatedAt,
        );
      }
      this.writeSetting("arenaRatingsMeta", { syncedAt, source });
    }).immediate();
  }

  listArenaRatings(): { syncedAt: number | null; source: string; entries: ArenaBenchmarkEntry[] } {
    const meta = this.readSetting<{ syncedAt: number | null; source: string }>("arenaRatingsMeta") ?? {
      syncedAt: null,
      source: "builtin-seed",
    };
    const rows = this.db.query<{
      model_slug: string;
      domain: CapabilityDomain;
      display_name: string;
      organization: string | null;
      elo: number;
      rank: number;
      updated_at: number;
    }, []>("SELECT * FROM arena_ratings ORDER BY domain ASC, rank ASC").all();
    return {
      syncedAt: meta.syncedAt,
      source: meta.source,
      entries: rows.map((row) => ({
        modelSlug: row.model_slug,
        domain: row.domain,
        displayName: row.display_name,
        ...(row.organization ? { organization: row.organization } : {}),
        elo: row.elo,
        rank: row.rank,
        updatedAt: row.updated_at,
      })),
    };
  }

  recordModelOutcome(
    workspace: string | undefined | null,
    providerId: string,
    model: string | undefined,
    delta: { verifyPassed?: number; verifyTotal?: number; arenaWins?: number },
  ): void {
    this.db.run(`
      INSERT INTO model_outcomes (workspace, provider_id, model, verify_passed, verify_total, arena_wins, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace, provider_id, model) DO UPDATE SET
        verify_passed = model_outcomes.verify_passed + excluded.verify_passed,
        verify_total = model_outcomes.verify_total + excluded.verify_total,
        arena_wins = model_outcomes.arena_wins + excluded.arena_wins,
        updated_at = excluded.updated_at
    `, [
      workspace ?? "",
      providerId,
      model ?? "",
      delta.verifyPassed ?? 0,
      delta.verifyTotal ?? 0,
      delta.arenaWins ?? 0,
      Date.now(),
    ]);
  }

  listModelOutcomes(workspace?: string | null): ModelOutcomeRow[] {
    const rows = workspace !== undefined && workspace !== null
      ? this.db.query<{
          workspace: string; provider_id: string; model: string;
          verify_passed: number; verify_total: number; arena_wins: number; updated_at: number;
        }, [string]>(
          "SELECT * FROM model_outcomes WHERE workspace = ? OR workspace = '' ORDER BY updated_at DESC",
        ).all(workspace)
      : this.db.query<{
          workspace: string; provider_id: string; model: string;
          verify_passed: number; verify_total: number; arena_wins: number; updated_at: number;
        }, []>("SELECT * FROM model_outcomes ORDER BY updated_at DESC").all();
    return rows.map((row) => ({
      workspace: row.workspace,
      providerId: row.provider_id,
      model: row.model,
      verifyPassed: row.verify_passed,
      verifyTotal: row.verify_total,
      arenaWins: row.arena_wins,
      updatedAt: row.updated_at,
    }));
  }

  recentRuns(limit = 400): RunSummary[] {
    return this.db.query<StoredValue, [number]>(
      "SELECT value FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?",
    ).all(limit).map(({ value }) => JSON.parse(value) as RunSummary);
  }

  synapseOverrides(): Partial<Record<CapabilityDomain, DomainPreferenceOverride>> {
    return this.readSetting<Partial<Record<CapabilityDomain, DomainPreferenceOverride>>>("synapseOverrides") ?? {};
  }

  setSynapseOverride(domain: CapabilityDomain, override: DomainPreferenceOverride | null): Partial<Record<CapabilityDomain, DomainPreferenceOverride>> {
    const current = { ...this.synapseOverrides() };
    if (override === null) delete current[domain];
    else current[domain] = override;
    this.writeSetting("synapseOverrides", current);
    return current;
  }

  saveMission(mission: MissionPlan): void {
    this.db.run(`
      INSERT INTO missions (id, workspace, created_at, updated_at, status, value)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        workspace = excluded.workspace,
        updated_at = excluded.updated_at,
        status = excluded.status,
        value = excluded.value
    `, [mission.id, mission.workspacePath ?? "", mission.createdAt, mission.updatedAt, mission.status, JSON.stringify(mission)]);
  }

  getMission(id: string): MissionPlan | undefined {
    const row = this.db.query<StoredValue, [string]>("SELECT value FROM missions WHERE id = ?").get(id);
    return row ? JSON.parse(row.value) as MissionPlan : undefined;
  }

  listMissions(workspacePath?: string | null, limit = 20): MissionPlan[] {
    const filter = workspacePath === undefined ? undefined : (workspacePath ?? "");
    return this.db.query<StoredValue, (string | number)[]>(`
      SELECT value FROM missions ${filter === undefined ? "" : "WHERE workspace = ?"}
      ORDER BY updated_at DESC, rowid DESC LIMIT ?
    `).all(...(filter === undefined ? [] : [filter]), limit)
      .map(({ value }) => JSON.parse(value) as MissionPlan);
  }

  saveCapability(pack: CapabilityPack): void {
    const clean = { ...pack };
    delete clean.configuredSecrets;
    this.db.run(`
      INSERT INTO capabilities (id, updated_at, value) VALUES (?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at, value = excluded.value
    `, [clean.id, Date.now(), JSON.stringify(clean)]);
  }

  listSavedCapabilities(): CapabilityPack[] {
    return this.db.query<StoredValue, []>("SELECT value FROM capabilities ORDER BY updated_at ASC")
      .all()
      .map(({ value }) => JSON.parse(value) as CapabilityPack);
  }

  removeCapability(id: string): boolean {
    return this.db.run("DELETE FROM capabilities WHERE id = ?", [id]).changes > 0;
  }

  close() {
    this.db.close();
  }

  private insertRun(run: RunSummary, input: StoredRunInput, workspace: string | undefined) {
    const { mediaAttachments, fileAttachments, ...fields } = input;
    const storedInput: StoredRunInput = {
      ...fields,
      mediaAttachments: mediaAttachments?.map(({ name, mimeType, bytes, kind }) => ({ name, mimeType, bytes, kind })),
      fileAttachments: fileAttachments?.map(({ name, path, bytes, mimeType }) => ({ name, path, bytes, mimeType })),
    };
    this.db.run(
      "INSERT INTO runs (id, started_at, status, input, value) VALUES (?, ?, ?, ?, ?)",
      [run.id, run.startedAt, run.status, JSON.stringify(storedInput), JSON.stringify(run)],
    );
    if (run.conversationId) {
      this.db.run("INSERT INTO conversation_runs (run_id, workspace, conversation_id) VALUES (?, ?, ?)",
        [run.id, workspace ?? "", run.conversationId]);
    }
    if (run.broadcastGroupId) {
      this.db.run("INSERT INTO broadcast_runs (run_id, group_id) VALUES (?, ?)", [run.id, run.broadcastGroupId]);
    }
  }

  private insertEvent(event: RunEvent) {
    this.db.run("INSERT INTO run_events (run_id, seq, value) VALUES (?, ?, ?)", [
      event.runId, event.seq, JSON.stringify(event),
    ]);
  }

  private refreshRunSearch(runId: string, prompt: string) {
    this.db.run("DELETE FROM run_search WHERE run_id = ?", [runId]);
    this.db.run(`
      INSERT INTO run_search (run_id, prompt, response)
      SELECT ?, ?, COALESCE(group_concat(text, ''), '') FROM (
        SELECT json_extract(value, '$.text') AS text FROM run_events
        WHERE run_id = ? AND json_extract(value, '$.type') = 'text'
        ORDER BY seq
      )
    `, [runId, prompt, runId]);
  }

  private deleteRuns(ids: string[]): boolean {
    const bindings = [JSON.stringify(ids)];
    for (const table of ["run_events", "raw_events", "conversation_runs", "broadcast_runs", "run_search"]) {
      this.db.run(`DELETE FROM ${table} WHERE run_id IN (SELECT value FROM json_each(?))`, bindings);
    }
    return this.db.run("DELETE FROM runs WHERE id IN (SELECT value FROM json_each(?))", bindings).changes > 0;
  }

  private setting<T>(key: string): T[] {
    const row = this.db.query<StoredValue, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? JSON.parse(row.value) : [];
  }

  private saveSetting<T>(key: string, value: T[]) {
    this.db.run(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      [key, JSON.stringify(value)],
    );
  }

  readSetting<T>(key: string): T | undefined {
    const row = this.db.query<StoredValue, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? JSON.parse(row.value) as T : undefined;
  }

  replaceRevision(key: string, expected: number, value: { revision: number }): boolean {
    return this.db.transaction(() => {
      if ((this.readSetting<{ revision: number }>(key)?.revision ?? 0) !== expected) return false;
      this.writeSetting(key, value);
      return true;
    }).immediate();
  }

  writeSetting(key: string, value: unknown) {
    this.db.run(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      [key, JSON.stringify(value)],
    );
  }
}
