# Architecture

Uya is a local-first desktop workbench built as a three-layer architecture with strict security boundaries and zero cloud relay servers.

![Uya System Architecture](assets/architecture.svg)

---

## 1. Repository Layout

| Package | Stack | Responsibility |
| --- | --- | --- |
| `apps/desktop` | Tauri 2 (Rust) | Native macOS/Windows window shell, PTY/ConPTY manager, folder picker & recents persistence, filesystem watcher, single-instance lock, sidecar supervisor, signed updater |
| `apps/web` | React 19, TypeScript, Dockview, Monaco, xterm.js, Mantine, Zustand | Unified agent UI and classic split layout, structured transcripts, inline approval cards, Worktree Arena, search, local Git client, Verify popover, Usage Insights |
| `packages/core` | Bun (`uya-core` compiled sidecar), SQLite (`bun:sqlite`), Zod | Loopback JSON-RPC & WebSocket server, workspace confinement, search engine, hardened Git operations, Worktree Arena manager, persistent ACP session pool, CLI/runtime adapters, checkpoints, async Verify runner |
| `packages/protocol` | TypeScript | Shared RPC method contracts, domain types (`ExecutionMode`, `ToolMeta`, `ApprovalRequest`, `ArenaSummary`, `VerifyRun`, `CheckpointSummary`, etc.) |

---

## 2. Runtime Lifecycle & Transport

1. **Startup**: The Rust shell acquires an exclusive file lock on the application data directory and spawns the bundled `uya-core` binary.
2. The shell generates the session token and passes it to the sidecar. `uya-core` binds to an OS-assigned port on `127.0.0.1` and reports `{ port }` over stdout.
3. The frontend obtains `{ port, token }` through Tauri IPC and connects to the sidecar.
   - `POST /rpc` — Zod-validated JSON-RPC 2.0 requests (with `Origin` verification and static safe error messages).
   - `GET /stream` (WebSocket) — Real-time run deltas (`text`, `thinking`, `tool`, `approval_request`, `approval_resolved`, `status`) with cursor replay and automatic `runs.get` polling fallback.
   - `runStreams.ts` coalesces rapid text frames on `requestAnimationFrame` while flushing `approval_request` and `approval_resolved` events immediately so interactive approvals appear with zero frame delay.

---

## 3. Execution Modes & Persistent Sessions

The unified composer and each classic split choose an `ExecutionMode`. With default preferences, an open project uses the most capable access mode supported by the selected provider. A chat without an open project starts in isolated mode.

- **`isolated`** keeps the open project out of the process working directory. CLI adapters use a scratch directory and provider-specific tool restrictions. Requests can still include selected attachments and enabled project instructions.
- **`read-only` (Explore)** runs against the open workspace using the provider's read-only controls.
- **`agent`** runs against the open workspace or an Arena worktree. Each adapter configures its provider’s editing and approval behavior. For ACP requests, Uya presents the provider’s permission options inline.

### Session Persistence & Prompt Caching
- **ACP Session Pool (`packages/core/src/session-pool.ts`)**: Keeps warm ACP child processes (e.g., Antigravity `agy acp`) alive per `(provider, conversationId, workspacePath, accessMode, model, effort)` key with a 10-minute idle TTL and LRU cap of 8 processes. Follow-up turns send only the new user message instead of replaying full history.
- **Native CLI Resume**: Codex (`codex exec resume <session_id>`) and Claude Code (`claude --resume <session_id>`) persist native session IDs in SQLite (`provider_sessions`) and transparently fall back to a fresh session if a CLI session expires.

---

## 4. Local History (SQLite schema v6)

Core stores run history and settings in a WAL-mode SQLite database and upgrades it using the migrations in `packages/core/src/history-migrations.ts`.

| Table | Purpose |
| --- | --- |
| `runs`, `run_events`, `raw_events`, `run_search` | Run records, events, diagnostic output, and the FTS5 index for prompts and replies |
| `conversation_runs`, `conversation_titles`, `broadcast_runs` | Workspace-scoped threads, custom thread titles, and broadcast groups |
| `provider_sessions` | Native CLI / ACP session bindings per `(conversation_id, workspace_path, provider_id, access_mode)` |
| `checkpoints` | Reversible pre-run workspace snapshots (`git` or plain-folder manifests) with one-click restore metadata |
| `arenas` | Worktree Arena sessions, base branch/commit, per-slot diff stats, verification outcomes, and apply status |
| `settings` | User-registered CLI commands and routing rules |
| `arena_ratings`, `model_outcomes` | Capability Matrix benchmarks and local model results |
| `missions`, `capabilities` | Multi-agent mission records and capability pack definitions |

---

## 5. Verification Engine & Long-Running Tasks

Frontend RPC calls enforce a 20-second timeout (`apps/web/src/bridge.ts`). Long-running project verification checks (`verify.start`) execute asynchronously in `VerifyManager` (`packages/core/src/verify.ts`):

1. `verify.start` runs the command in the platform shell and returns a `VerifyRun` immediately. The subprocess inherits the application environment with Uya’s internal sidecar variables removed.
2. The UI polls `verify.get` every 350ms for live output (capped at 128 KiB per run) and supports instant cancellation (`verify.cancel`).
3. Verification presets are auto-discovered from `package.json` scripts, `Cargo.toml`, `pyproject.toml`, `go.mod`, and `Makefile`.
4. When a check fails, **Send failure to agent** attaches the exact command, exit code, and output as `@verify` context to the active split.
