# Changelog

All notable changes to **Uya** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Select a single chat mode in the composer, classic splits, settings or command palette. Confirmed automatic modes leave the saved workspace access unchanged. Retrying a previous request respects subsequent access restrictions.
- Choose who handles one-time tool requests in each chat. Review full commands, answer agent questions, track plan steps and switch from planning to an editable implementation draft.
- Use the native automatic edit mode in Antigravity and Claude Code with `/permissions edits`. Review remembered ACP rules separately from one-time decisions.
- Open or resume a provider CLI, browse its advertised commands, agents and skills, inspect token usage and carry a conversation summary into a new chat.
- Queue follow-ups with their own attachments, create a task with `/task`, and keep files and diffs open alongside terminal tabs. See the [agent workflow guide](docs/agent-workflows.md).
- Start a prompt from ten editable examples, turn an answer into a project task, or bring the task back into chat. Saving a task leaves it idle until you explicitly start it.
- Reopen in-memory text drafts by project and conversation. The browser view supports draft editing, Markdown preview and export without a desktop connection.
- Search chats from the sidebar, load older turns without losing your place, and copy a complete conversation as Markdown.
- Choose a model for each of two to four comparison participants. Review results appear below the answers and can continue as their own chat.
- Search across providers and models, complete file mentions and slash commands with the keyboard, and reuse your messages as drafts. Press Ctrl+Shift+H to search chats.
- Review current Git changes for files touched in an answer. Switch files, staged and unstaged changes, and individual diff hunks in the same review tab.
- Press Ctrl+F to find text in loaded messages and code in either layout. Wrap long code lines and compare a snippet with a project file before deciding whether to replace its contents.

### Changed

- Refreshed the agent workspace, project navigation, light and dark palettes, and compact layouts. The split editor and terminal now load on demand.
- Hover over the context indicator or focus it to see usage. CLI commands, skills and agents open next to the composer. The new chat landscape has optional snowfall that respects reduced motion.
- Comparison membership is separate from team settings. A missing selected model or incompatible attachment stops the send before any participant receives it.
- Verification tracks each worktree independently. Discarding a comparison requires confirmation in both layouts and from slash commands.

### Fixed

- Approval, input and stop actions use a dedicated desktop connection. A lost response triggers a journal check. Time spent waiting for a decision has a separate deadline.
- Interactive CLI turns no longer replay after a lost response. Windows terminals preserve early cursor replies and drain pending output on exit.
- New conversation forks no longer reuse the original provider session, expose the original checkpoint or double-count the copied usage. Chat usage covers earlier history pages.
- Closing the main Windows window releases the terminal and local core. A queued connection request can no longer reclaim the profile during shutdown.
- Syntax colors follow the window theme. File pickers ignore stale search results, and patch previews check for unsaved edits before writing.

## [0.6.0] - 2026-12-03

### Added

- Open Uya Studio with `⌘⇧U` on macOS or `Ctrl+Shift+U` on Windows. Both layouts share a project task board with dependencies and reusable workflows. Track tasks manually or set a time limit, choose review and verification steps, and approve an autopilot run. An optional budget stops further steps when estimated spending reaches the limit.
- Inspect agent activity, respond to pending tool requests and open a step’s full run history. The agent layout keeps the task and unsent chat draft in place while you review the response.
- Keep local project notes and choose whether to share them with agents. Explore the project map, inspect HTML without running scripts, and attach a selected element to a draft.
- Studio also includes GitHub issues, pull requests and Actions runs, an extension catalog and connection diagnostics. Session restore and notifications are optional. Dictation adds text to the draft on supported devices.
- Open Settings to choose a layout, reopen an existing project, review its instructions and agent access, or launch a detected CLI for sign-in. The terminal opens to the right of the workspace and keeps the session alive when hidden.
- The new agent workspace brings project conversations, the transcript, a shared composer, and a context inspector into one window. Choose the classic split workbench in Settings → General or from the command palette.
- Choose a lead model and its teammates, send a request directly to one model, or compare replies from two to four models. Specialist calls show the assigned task and returned findings in the transcript.
- Attach files, images, and PDFs to a prompt. Uya checks the selected provider's input capabilities and keeps attachment descriptions in conversation history.
- Rename project conversations. Custom titles persist across restarts and are removed when the conversation is deleted.

### Changed

- Choose files and individual hunks in the patch preview. Reopen a manually edited patch from the command palette during the same session.
- Uya checks for drafts, active agents, tasks and verification before a restart. Closing the window or choosing Quit from the macOS app menu warns about work that would be lost.
- Pick an Antigravity model directly from the periodic table. If a model is unavailable for your account, refresh the list or retry with an available alternative.
- Model, effort, access, and terminal-session pickers use the desktop app’s Mantine controls and keyboard navigation.
- Updated the app icon, light and dark themes, and command palette for both workspace layouts.
- On a fresh installation, opening a project selects Agent access for providers that can edit files. Choose Explore for read-only work. Chats without an open folder start in Isolated mode.

### Fixed

- Project changes clear the previous comparison, verification output and attached context. Switching chats prompts before discarding an unsent message.
- Arena workflows retain the implementation author during review, keep the selected slot reserved through verification and release it after cancellation. Failed checks can be retried.
- Uya checks all selected paths and revisions before writing a multi-file patch. If a write fails, it attempts to undo its own changes and identifies any files that need manual review.
- The prompt to discard unsaved edits now appears in front of Studio, including in compact windows.
- Synapse shows ranked alternatives from different team providers. An unavailable CLI can be replaced before a new specialist starts, and a failed specialist reports its actual error with available alternatives.
- Starting a new specialist keeps its conversation separate from earlier specialists. Continuing an existing specialist restores its own history.
- An isolated lead keeps its child runs isolated, and attaching an external file no longer grants CLI tools access to its entire parent directory.

## [0.5.1] - 2026-11-27

### Fixed

- Fixed a blank window on startup caused by repeated React updates while calculating the list of splits available for forwarding replies.

## [0.5.0] - 2026-11-27

### Added

- **Uya Synapse — Universal Ephemeral `uya` MCP Broker**: Injects a run-scoped, token-authenticated (`0600` scratch bridge file, constant-time `X-Uya-Mcp-Token` verification, newline + `Content-Length` JSON-RPC framing) `uya` MCP server across **Codex**, **Claude Code**, **Antigravity (`agy` ACP)** (with atomic per-turn bridge rotation preserving warm pooled sessions), **Gemini CLI**, and **OpenCode** in `Explore` and `Agent` modes (`Isolated` mode stays completely locked down), plus structured `uya-action` fallback blocks for stateless and local runtimes.
- **Symbiotic Specialist Consultation, Red Team & Workbench Control**: Agents inside Uya can inspect peer splits and capabilities (`uya_get_workbench`), open files directly in Monaco (`uya_open_file`), run workspace verification (`uya_run_verify`), consult the highest-rated specialist synchronously without dropping their own warm session (`uya_consult_specialist`), or launch parallel Security / Edge-Case / Architecture critiques (`uya_red_team`).
- **Living Capability Matrix (`arena.ai` Elo + Local Empirical Telemetry)**: Combines offline-seeded and HTTPS-syncable **`arena.ai`** domain Elo ratings (`code`, `webdev`, `text`, `vision`, `search`) with local SQLite v5 Verify pass rates, Worktree Arena winner counts, TTFT speed, token cache-hit ratios, a 28-point warm-session cache bonus, and per-domain manual overrides (`/matrix`).
- **Open Capability Hub & `0600` Secret Vault (`/capabilities`)**: Owner-only secret vault (`O_NOFOLLOW`, single-link verification, multi-encoding secret redaction, DNS-rebinding-resistant SSRF guards) with built-in multimodal packs (**ElevenLabs Voiceover**, **Suno Music Generator**, **fal.ai FLUX Image**, **OpenAI Speech TTS**), custom global/project REST packs (including async job polling), and `mcp-stdio` / `mcp-http` packs.
- **Multimodal Artifact Cards, Gatekeeper Missions & Split Forwarding**: Inline `<ArtifactCard>` rendering `<audio>`, click-to-zoom `<img>`, and `<video>` previews via confined `workspace.readBinary` (`media-src 'self' data: blob:` CSP), `<SynapseCallCard>` call activity, interactive `<MissionCard>` with per-step provider/effort overrides and shared canonical `WorkspaceTurnLock` (`/mission`), one-click **Forward** to bounce replies across splits, and `docs/synapse.md`.

## [0.4.0] - 2026-11-26

### Added

- **Per-Split Workspace Access Modes (`Isolated` / `Explore` / `Agent`)**: Choose each split's workspace boundary via `AccessModePicker`, `/mode`, or the Command Palette. When a project folder is open, supported agents default to **Explore (`read-only`)** so they can inspect your real repository immediately instead of an empty temp folder; **Agent** mode enables workspace edits gated by inline approval cards (`Allow once` / `Allow session` / `Deny`) and automatic pre-run checkpoints.
- **Worktree Agent Arena**: Toggle **Worktree Arena** in the Broadcast bar (`/arena on`) to run two or more agents concurrently in isolated `git worktree` sandboxes seeded with non-protected local WIP. Inspect per-slot diffs in Monaco, verify every branch with your project's test suite, run patch-aware cross-model Judge reviews on real unified Git diffs, and atomically apply the winner to your workspace (with automatic checkpoint rollback) or publish it as a clean new Git branch.
- **Persistent Live Sessions & Prompt Caching**: Added `AcpSessionPool` (idle TTL + LRU cap) for warm Antigravity ACP sessions and native session resume (`codex exec resume`, `claude --resume`) persisted in SQLite v4 (`provider_sessions`), surfacing **Live** badges, cache-hit percentages, and estimated run costs in transcripts and Usage Insights.
- **Structured Tool Cards & Reversible Checkpoints (`/undo`)**: Renders structured `ToolMeta` events (read, search, edit, shell, fetch) with clickable file links and expandable output, plus automatic pre-run workspace snapshots (`checkpoints.*`) with inline **Undo turn** restoration.
- **Workspace Code Search (`⌘⇧F` / `Ctrl+Shift+F`)**: Ripgrep (`rg --json`) full-text search with confined native TypeScript fallback, case/word/regex/glob filters, jump-to-line in Monaco, and one-click context attachment.
- **Full Local Git Client (`⌘⇧G` / `Ctrl+Shift+G`)**: Hardened local Git mutations (`git.stage`, `git.unstage`, `git.discard`, `git.commit`, `git.branches`, `git.checkout`, `git.createBranch`, `git.log`) with hooks/filters disabled, AI-generated Conventional Commit messages, statusbar branch switcher, and collapsible recent commit history.
- **Async Verification Runner & Auto-Fix Loop**: Auto-discovers project scripts from `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, and `Makefile`, streams live output in the titlebar Verify popover (`/verify`), supports cancellation, and attaches failing output as `@verify` context with **Send failure to agent**.
- **Compact `@workspace-map`, Multi-File Diff/Apply & Run in Terminal**: Optional 2-level repository map (<= 6 KiB) for stateless/local models (`Ollama`, `llama.cpp`, `MLX`, `LM Studio`, `Gemini API`, `Qwen`), multi-file unified diff preview/apply tabs in Monaco, **Run in Terminal** for shell code blocks, and an onboarding Welcome Card with quick access to recent projects.
- **Flagship Documentation**: Redesigned `README.md` and `README.kk.md` with custom SVG showcase & workflow diagrams (`docs/assets/`) and dedicated `docs/architecture.md`, `docs/arena.md`, `docs/providers.md`, and `docs/security.md` guides.

### Fixed

- Separated consecutive Codex `agent_message` text items cleanly with paragraph breaks instead of gluing sentences together.
- Filtered macOS/Windows Explorer clutter (`.DS_Store`, `Thumbs.db`, `desktop.ini`) from workspace file trees and searches.
- Replaced raw millisecond readouts (e.g. `6686ms`) in the Broadcast summary bar with consistent compact durations (`6.7 s`).
- Replaced `Diff / Apply` on shell code blocks (`sh`, `bash`, `zsh`, `powershell`) with **Run in Terminal**.

## [0.3.2] - 2026-11-25

### Added

- **Google Antigravity OAuth Provider (`antigravity`, `agy`)**: Added native ACP integration (`agy acp --sandbox --disable-telemetry`) with Google AI Pro / Ultra OAuth support, live model and per-model effort discovery (`configOptions` + `models.availableModels` with `agy models` fallback), read-only `session/request_permission` denial, streaming thought/text/tool events, custom provider icon, and interactive TUI `--model` / `--effort` forwarding.
- **Restored Gemini CLI (`gemini`) Alongside Gemini API (`gemini-api`)**: Users can now choose between **Antigravity** (`agy`, Google OAuth), **Gemini CLI** (`gemini`, Google OAuth / API key / Vertex AI with isolated read-only policy and live ACP + `gemini models list -o json` discovery), and **Gemini API** (`gemini-api`, Interactions API with live `models list` + `generate --schema`).

### Fixed

- Classified zero-limit Free Tier (`limit: 0` / `upgrade your tier`), `quota_exceeded`, and `payment_required` (`402`) API errors as quota/tier diagnostics instead of transient rate-limit retries, and expanded ACP authentication error recognition.

## [0.3.1] - 2026-11-25

### Changed

- **Official `gemini-api` CLI Integration**: Migrated the built-in Gemini provider (`id: "gemini"`, **Gemini API**) to Google's official `gemini-api` CLI and stateless **Gemini Interactions API** (`generate --no-interactive -o json` with native multi-turn JSON stdin, `thought_summary` and `text` SSE streaming, and `gemini-api explore` in Terminal mode).
- **Dynamic API Model & Thinking Discovery**: Queries live Gemini models and per-model `thinking` capabilities via `gemini-api models list`, reads supported `ThinkingLevel` values from `gemini-api generate --schema`, and uses `gemini-api models` for the default model and pre-auth fallback with zero hardcoded model lists.

### Fixed

- Classified structured `gemini-api` JSON authentication (`authentication_error` / `UNAUTHENTICATED`) and rate-limit (`rate_limit_error` / `RESOURCE_EXHAUSTED`) errors cleanly in run diagnostics.
- Hid the per-split `EffortPicker` automatically when the live API reports `thinking: false` for the selected model.

## [0.3.0] - 2026-11-25

### Added

- **Model Effort Control**: End-to-end reasoning effort (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`) discovery and execution across Codex, Claude Code, Gemini CLI, Qwen Code, OpenCode, Ollama (with HTTP 400 fallback), and local OpenAI-compatible runtimes, surfaced via per-split `EffortPicker`, `/effort`, Command Palette, interactive TUI arguments, prompt template frontmatter (`effort`), and `tok/s` readouts.
- **Context Mentions & Live Budget**: Attach workspace files, unstaged/staged Git diffs, and recent terminal output using `@file`, `@git-diff`, `@git-staged`, and `@terminal` autocomplete or the `+ Context` menu, with removable context pills and a live `KiB / ~tokens` progress meter.
- **Automatic Project Rules**: Detects workspace instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.uya/rules.md`, `.cursorrules`, `.github/copilot-instructions.md`) within a 64 KiB budget with a one-click toggle per run.
- **Git Sidebar & Built-in Monaco Diff / Apply**: Security-hardened read-only Git status and diff sidebar (`git.status`, `git.diff`) plus side-by-side/inline Monaco `DiffEditorPanel` with `Diff / Apply` preview directly from AI markdown code blocks.
- **Workspace Productivity**: Quick Open (`⌘P` / `Ctrl+P`), Explorer file/folder create, rename, and delete with strict workspace confinement, external disk-change reload/conflict banner in Monaco, syntax-highlighted Markdown code blocks, clickable `path/to/file:line` deep-links, and safe `http`/`https` external link opening.
- **Cross-Model Review & Synthesis**: Broadcast comparison metrics summary bar and arbiter modal (`Find bugs & gaps`, `Synthesize best`, `Pick winner`) sending completed broadcast outputs to a chosen verifier split.
- **History 2.0 & Usage Insights**: SQLite migration v3 with `broadcast_runs` and FTS5 full-text search across prompts and replies, `Threads / Runs` sidebar toggle, conversation Resume, Fork to a new split, Markdown export, deletion, and a local `Usage` dashboard (runs, success rate, avg TTFT, token volume, and effort breakdown).
- **Recent Workspaces & macOS Overlay Titlebar**: Security-preserving Recent Projects menu (picker-approved canonical paths persisted with `0600` atomic writes) and native macOS `TitleBarStyle::Overlay`.

### Changed

- **Full Mantine v9 UI/UX Overhaul**: Unified workbench shell, 38px overlay titlebar, drag-resizable sidebar, Activity Rail `Indicator` badges, single-toolbar split headers, embedded interactive TUI without duplicate toolbars, auto-started PTY sessions, and Mantine dialogs (including `AppUpdateDialog`).
- **Redesigned Provider Icons**: Replaced legacy provider icons with 11 crisp, transparent 128×128 emblems across all supported CLIs and local runtimes.
- **Keyboard Shortcuts**: Moved New Split to `⌘\` / `Ctrl+\` to avoid conflicting with Monaco multi-cursor (`⌘D` / `Ctrl+D`), and added IME-safe Enter handling across chat, mentions, Quick Open, and Explorer dialogs.

## [0.2.1] - 2026-11-24

### Fixed

- Custom CLI Structured mode on macOS now probes `/usr/bin/sandbox-exec` against a test process before enabling, falling back cleanly to the interactive terminal with clear guidance when the sandbox cannot start or on non-macOS platforms.
- Desktop webview navigation and sidecar startup now use `tauri::is_dev()` instead of `!cfg!(feature = "custom-protocol")` to detect development mode reliably.

### Changed

- Clarified Custom CLI platform behavior and structured CLI security boundaries in `README.md` and `README.kk.md`.

## [0.2.0] - 2026-11-24

### Added

- Uya downloads and verifies desktop updates in the background on macOS and Windows. Select **Restart to Update** when the signed update is ready.
- **Check for Updates** in the command palette checks for an update on demand.
- The model picker discovers available models from supported installed CLI providers, shows the provider default when available, and offers a refresh action.

### Changed

- Uya uses the same app icon in the window, browser tab, and desktop installers.

### Upgrade

- On Uya 0.1.0, download the installer for your platform from GitHub Releases and install this release once.

## [0.1.0] - 2026-11-24

Initial public release of **Uya** — a local-first multi-agent AI workbench for macOS and Windows 10/11.

### Added
- **Multi-Split AI Workbench**: Run prompts against one active split or broadcast a single prompt simultaneously across all open structured splits with independent per-split conversation history.
- **CLI Agent & Local Runtime Support**:
  - Structured & interactive support for **Codex**, **Claude Code**, **Gemini CLI**, **Qwen Code**, and **OpenCode**.
  - Local HTTP streaming for **Ollama**, **llama.cpp**, **MLX**, and **LM Studio** over `127.0.0.1`.
  - Interactive terminal support for **Kimi Code** and user-defined **Custom CLI** commands (with opt-in sandboxed structured mode via macOS `sandbox-exec`).
- **Routing & Reliability**: Rule-based provider routing (by tag, file extension, or minimum context length) and ordered fallback chains with TTFT and total duration metrics.
- **Project Explorer & Built-in Editor**: Monaco-based tabbed code editor with workspace boundary enforcement, symlink/private-config protection, revision-checked saves, and file/selection context attachment.
- **Native Interactive Terminals**: Embedded `xterm.js` backed by native PTYs (macOS PTY and Windows ConPTY) for agent TUIs and shell sessions.
- **Prompt Library**: Reusable Markdown templates with YAML frontmatter stored in `<project>/.ai/prompts/` and `~/.uya/prompts/`, supporting variable substitution and template revision tracking.
- **Local Persistence & Security**: Tauri + compiled Bun sidecar communicating over random-port loopback (`127.0.0.1`) with per-session auth tokens, versioned SQLite migrations, and per-project Dockview layout/conversation restoration.
- **Cross-Platform Distribution**: Native macOS `.app` / `.dmg` (Apple Silicon & Intel) and Windows 10/11 NSIS `.exe` / `.msi` installers with custom **Uya** iconography and automated GitHub Actions CI & release workflows.

[0.4.0]: https://github.com/akenoowww/uya/releases/tag/v0.4.0
[0.3.2]: https://github.com/akenoowww/uya/releases/tag/v0.3.2
[0.3.1]: https://github.com/akenoowww/uya/releases/tag/v0.3.1
[0.3.0]: https://github.com/akenoowww/uya/releases/tag/v0.3.0
[0.2.1]: https://github.com/akenoowww/uya/releases/tag/v0.2.1
[0.2.0]: https://github.com/akenoowww/uya/releases/tag/v0.2.0
[0.1.0]: https://github.com/akenoowww/uya/releases/tag/v0.1.0
