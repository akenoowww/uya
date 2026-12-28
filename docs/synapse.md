# Uya Synapse — Symbiotic Multi-Model Orchestration & Open Capability Hub

**Uya Synapse** makes every coding agent inside Uya aware of the workbench it lives in, the peer splits running beside it, which installed models excel at each domain, and which external multimodal or MCP capabilities the user has enabled — without losing warm CLI/ACP prompt caches or relaxing Uya's security boundaries.

---

## 1. Universal Ephemeral `uya` MCP Server

When a structured run starts in **Explore** (`read-only`) or **Agent** (`agent`) mode, Uya registers a run-scoped session in `SynapseBroker` (authenticated by a 32-byte random `X-Uya-Mcp-Token` stored in a `0600` scratch file, never on the command line) and attaches the built-in `uya-core --mcp-stdio` bridge natively to:

- **Codex** (`-c mcp_servers.uya...`)
- **Claude Code** (`--strict-mcp-config --mcp-config uya-claude-mcp.json`)
- **Antigravity (`agy`)** (ACP `session/new` `mcpServers` with atomic per-turn bridge rotation preserving warm pooled sessions)
- **Gemini CLI** (`settings.json` `mcpServers` + TOML policy rule)
- **OpenCode** (`OPENCODE_CONFIG_CONTENT` `mcp.uya`)

Stateless providers and local HTTP models (`Ollama`, `llama.cpp`, `MLX`, `LM Studio`, `Gemini API`, `Qwen Code`) receive a compact structured `uya-action` fallback contract executed through the exact same `SynapseBroker` policy and call budget.

> **Strict isolation invariant**: `Isolated` mode never injects MCP servers into any CLI subprocess.

### Exposed `uya_*` Tools

| Tool | Purpose | Safety & Recursion Policy |
| --- | --- | --- |
| `uya_get_workbench` | Inspect the workspace and available team rankings. Pass `{"domain":"webdev"}` for the best candidate from each of up to five distinct providers | Read-only |
| `uya_open_file` | Open a confined workspace-relative file in Uya's Monaco editor (optional 1-based line) | Path-confined; live runs only |
| `uya_run_verify` | Execute the workspace verification preset (or an approved custom command) and record empirical pass/fail telemetry | Custom commands require inline user approval |
| `uya_consult_specialist` | Ask an explicit specialist or let Uya choose an available provider and model for the domain. If a requested CLI is unavailable before a new run begins, Uya can choose another team provider with that provider's model. A failed run reports its error and available alternatives | Root turns only (`depth === 0`). A child cannot exceed the caller's access |
| `uya_subagents` | List jobs, check status, send guidance, wait for results or cancel a single assignment | Only the team lead can manage jobs from its current run |
| `uya_red_team` | Spawn up to 3 independent reviewers in parallel across Security, Edge-Case, and Architecture lenses | Root turns only (`depth === 0`); `read-only` / `isolated` |
| `uya_propose_mission` | Propose a multi-step **Mission** (`agent`, `capability`, and `verify` steps) rendered as an interactive Gatekeeper card in the transcript | Never auto-executes; waits for explicit user approval |
| `uya_use_capability` | Invoke an enabled multimodal or external pack (`elevenlabs-tts`, `suno-music`, `fal-image`, `openai-speech`, custom REST, or custom MCP) | Requires inline approval when `requiresApproval: true` |

### Background specialists

In Team mode, `uya_consult_specialist` acknowledges an assignment with a stable `subagentId` as soon as Uya queues it. The same behavior applies to native MCP and `uya-action` blocks. `uya_red_team` returns a handle for each reviewer. The lead can launch several independent jobs and continue its own work. Read-only and isolated jobs may run together, including jobs on the same provider. Specialists request `accessMode: "agent"` for edits. Uya runs writers in one working directory in sequence and enforces the parent's access and team selection.

The lead can end a response while jobs are running. Uya keeps the turn open, streams each specialist's activity and resumes the lead with newly available results. A user clarification can also wake the lead. Once it has processed the results, the lead gives the final answer. Resuming the lead may incur additional provider usage. Stopping the parent cancels its outstanding assignments, including queued writers, before releasing the workspace lock.

| Arguments for `uya_subagents` | Effect |
| --- | --- |
| `{"action":"list"}` | Show the current assignments, their handles and whether a user decision is needed. |
| `{"action":"status","subagentId":"review"}` | Read one job's status and any finished result. |
| `{"action":"send","subagentId":"review","message":"Check menus too"}` | Deliver live guidance if supported, otherwise continue in the same specialist's context after success. A finished specialist can receive another task. |
| `{"action":"wait","timeoutMs":5000}` | Wait up to 20 seconds for any unread result. Supply a handle to wait for a specific specialist. |
| `{"action":"cancel","subagentId":"review"}` | Stop one job without interrupting its peers. |

A result read through `status` or `wait` remains accessible by handle and does not trigger a duplicate automatic continuation. To return to a specialist in a later turn of the same conversation, pass its ID to `uya_consult_specialist`. Single-model mode does not expose delegation. The tool budget is 24 calls per team lead run and 8 for other runs. Only root turns may launch specialists. The continuation loop is bounded at six rounds and collects all remaining results before the last synthesis.

---

## 2. Living Capability Matrix (`arena.ai` Elo + Local Empirical Telemetry)

Open **Synapse → Living Capability Matrix** (`/matrix` or `⌘K` → `Uya Synapse: Living Capability Matrix`) to inspect how Uya ranks your installed models across `code`, `webdev`, `text`, `vision`, and `search`:

1. **Public Arena Elo**: Ships with an offline seed of current `arena.ai` ratings and syncs on demand (`Sync Arena Leaderboard`) against upstream community Arena datasets over HTTPS with strict size and deadline bounds.
2. **Local Workspace Evidence**: Tracks per-model `verify` pass rates, **Worktree Arena** winner selections (`arena.apply`), TTFT latency, and token cache-hit ratios in SQLite.
3. **Cache-Aware Routing**: Applies a warm-session bonus (`28` composite points) so an agent only hands off to another model when the specialist has a decisive capability advantage — preventing context-switch tax.
4. **Manual Domain Pins**: Pin your preferred provider and model for any domain (`Auto` or explicit model override).

---

## 3. Tech Lead Gatekeeper Missions & Split Forwarding

- **Proposed Missions (`/mission`)**: When a lead agent calls `uya_propose_mission`, Uya renders a `<MissionCard>` directly in the chat transcript. You can swap the assigned provider or reasoning effort on any step before clicking **Approve & Execute Mission**.
- **Shared `WorkspaceTurnLock`**: Standalone `Agent` turns and `MissionCoordinator` agent steps share a canonicalized, symlink-aware FIFO workspace writer lock so two agents never edit your working tree concurrently.
- **One-Click Reply Forwarding**: Click **Forward** on any completed response in a split to bounce its output directly to another open split (or a newly opened split) with provenance (`From @codex-1 · forward`).

---

## 4. Open Capability Hub & `0600` Secret Vault

Open **Synapse → Capability Hub & Vault** (`/capabilities` or `/vault`) to connect multimodal APIs and custom tools once for every agent in Uya:

- **Owner-Only Secret Vault**: API keys (`ELEVENLABS_API_KEY`, `SUNO_API_KEY`, `SUNO_BASE_URL`, `FAL_KEY`, `OPENAI_API_KEY`, or custom `UPPER_SNAKE_CASE` keys) are stored in `<dataDir>/capability-secrets.json` with `0600` permissions (`O_NOFOLLOW` + single-link verification). Secrets are never passed into CLI environments, prompts, or error messages, and any accidental echo in text output is automatically redacted.
- **Built-in Multimodal Packs**:
  - **ElevenLabs Voiceover** (`elevenlabs-tts`) — saves `.mp3` speech into `assets/audio/` and renders an inline `<audio>` player card.
  - **Suno Music Generator** (`suno-music`) — generates vocal or instrumental tracks via your configured Suno endpoint.
  - **fal.ai FLUX Image** (`fal-image`) — generates images into `assets/images/` with click-to-zoom preview and `Attach @file`.
  - **OpenAI Speech TTS** (`openai-speech`) — generates speech audio with configurable voice and model.
- **Custom REST & MCP Packs**: Add global custom REST endpoints (including async job polling) or external `mcp-stdio` / `mcp-http` servers, or commit team-shared `.uya/capabilities/*.json` definitions (project-scoped packs always enforce `requiresApproval: true` and block private/localhost SSRF targets).
