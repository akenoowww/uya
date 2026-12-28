<p align="center">
  <img src="docs/assets/brand/uya-app-icon.svg" alt="Uya" width="96" height="96" />
</p>

<h1 align="center">Uya</h1>

<p align="center">
  <strong>The local-first multi-agent AI workbench for macOS and Windows.</strong><br />
  Run Codex, Claude Code, Antigravity, Gemini, OpenCode, and local models side-by-side — with <strong>Uya Synapse</strong> symbiotic specialist delegation, Arena Elo + local telemetry routing, multimodal Capability Hub (ElevenLabs, Suno, fal.ai, custom MCP/REST), isolated Git Worktree Arenas, inline tool approvals, ripgrep search, built-in Git, and reversible checkpoints.
</p>

<p align="center">
  <em>Named after Kazakh <strong>ұя</strong> ("nest") — one calm, native home for all your coding agents.</em>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> · <a href="README.kk.md">Қазақша</a> · <a href="docs/studio.md">Studio</a> · <a href="docs/synapse.md">Uya Synapse</a> · <a href="docs/arena.md">Worktree Arena</a> · <a href="docs/providers.md">Providers</a> · <a href="docs/architecture.md">Architecture</a> · <a href="docs/security.md">Security</a>
</p>

<p align="center">
  <a href="https://github.com/akenoowww/uya/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/akenoowww/uya?style=flat-square&amp;color=b4a2ff" /></a>
  <a href="https://github.com/akenoowww/uya/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/akenoowww/uya/ci.yml?style=flat-square&amp;label=CI" /></a>
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-21232b?style=flat-square" />
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%2F11-21232b?style=flat-square" />
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache%202.0-7dd1a4?style=flat-square" /></a>
</p>

<p align="center">
  <img src="docs/assets/uya-hero.svg" alt="Uya classic layout with parallel Codex and Antigravity splits, inline tool approvals, ripgrep search, and Worktree Arena" width="100%" />
</p>

---

## Why Uya?

For a hands-on guide to chat permissions, native CLI sessions, task creation and editor shortcuts, see [Работа с агентами в Uya](docs/agent-workflows.md) (Russian).

Modern AI engineering rarely relies on a single model. You might ask **Codex** to implement a feature, **Claude Code** to refactor edge cases, **Antigravity** to audit security, and **Ollama** or **MLX** to test prompts offline — all using the CLI subscriptions and local weights you already have.

Instead of juggling five terminal tabs or pasting code across browser windows, **Uya** gives you a single native Tauri workbench where every agent shares your project safely, keeps warm persistent sessions, and can even race head-to-head in isolated Git worktrees before a single line touches your main branch.

- **Zero cloud proxy, zero extra account**: Uses your existing CLI sign-ins and local `127.0.0.1` inference servers directly.
- **Workspace access** is selectable per project in the agent layout and per chat panel in the classic editor. Available access modes depend on the provider.
- **Built for daily shipping**: Ripgrep search, local Git client with AI commit messages, Monaco multi-file Diff/Apply, one-click Verify runner, and one-click turn Undo.

---

## Core Capabilities

### 1. Workspace Access Modes

Use the chat mode menu in the composer or in each classic split. The checkmark shows the active mode. With a project open, Uya defaults to Agent when the provider supports edits. Without a folder, Uya defaults to Isolated. Use `/mode explore` for a read-only review.

Choose Plan, automatic edits, automatic review or one-time approvals directly from the same menu. Automatic permissions require confirmation and apply only to the current chat. If you choose automatic edits from Read-Only, new chats still open in Read-Only. See the [chat mode guide](docs/agent-workflows.md#режим-чата).

| Mode | Working Directory | Tool Access | Safety Guardrails | Best For |
| --- | --- | --- | --- | --- |
| **Isolated** (`Chat`) | Temporary directory for CLI runs | Attached context and enabled project instructions | Adapter-specific tool restrictions | Questions about selected files, brainstorming, local HTTP models |
| **Explore** (`Read-Only`) | Open project folder | Read files, glob, ripgrep/search | Provider read-only mode where supported | Codebase Q&A, bug investigation, architecture review |
| **Agent** (`Edit`) | Open project folder or Arena worktree | Workspace edits and provider tools | Provider-specific approvals, including inline ACP prompts | Implementing features, writing tests, refactors |

> Stateless providers and local HTTP models (`Ollama`, `llama.cpp`, `MLX`, `LM Studio`, `Gemini API`, `Qwen Code`) automatically receive an optional compact **`@workspace-map`** (<= 6 KiB 2-level project tree + active file) so they understand your repo layout even without native tools.

---

### 2. Worktree Agent Arena (Parallel Isolated Coding)

Open a Git project and enter `/arena on` to compare agents on the same task in **separate Git worktrees**. Uya copies eligible uncommitted changes into each worktree. You can verify each result, compare the diffs, and apply the winner. In the classic layout, this command enables Worktree Arena in the Broadcast composer.

<p align="center">
  <img src="docs/assets/arena-flow.svg" alt="Worktree Agent Arena workflow: Broadcast, Parallel Git Worktrees, Verify & Cross-Review, Atomic Winner Apply" width="100%" />
</p>

- **Zero edit collisions**: Each split gets its own detached worktree under `<dataDir>/worktrees/` (protected files like `.env*` and keys are never copied).
- **Verify every candidate**: Run auto-detected project checks (`bun test`, `tsc`, `cargo test`, `pytest`, etc.) inside each worktree before deciding.
- **Patch-aware Judge**: Click **Review patches** (`/judge`) to feed every slot's **actual unified Git diff** + verification pass/fail output to an arbiter model.
- **Safe winner apply**: Apply directly to your workspace (with an automatic reversible checkpoint and atomic rollback) or publish cleanly as a new Git branch.

Read the full guide in [docs/arena.md](docs/arena.md).

---

### 3. Uya Synapse — Symbiotic Specialist Routing & Multimodal Capability Hub

Agents inside Uya aren't blind isolated subprocesses — through an ephemeral per-run **`uya` MCP server** (`--mcp-stdio`), every MCP-capable CLI (`Codex`, `Claude Code`, `Antigravity`, `Gemini CLI`, `OpenCode`) and local runtime knows it runs inside Uya and can collaborate safely:

- **Living Capability Matrix (`/matrix`)**: Combines **`arena.ai` Elo benchmarks** (`code`, `webdev`, `text`, `vision`, `search`) with your own local Verify pass rates, Worktree Arena wins, TTFT speed, and a warm-session cache bonus so agents only delegate when another installed model has a clear edge.
- **Specialist Consultation, Red Team & Gatekeeper Missions (`/mission`)**: Agents can call `uya_consult_specialist` (keeping their own warm session intact), `uya_red_team` (parallel Security / Edge-Case / Architecture critiques), or `uya_propose_mission` (interactive multi-step plan cards where you can swap providers or effort per step before approving). You can also **Forward** any reply to another split in one click.
- **Open Capability Hub & `0600` Secret Vault (`/capabilities`)**: Configure API keys once in Uya's owner-only vault (`ELEVENLABS_API_KEY`, `SUNO_API_KEY`, `FAL_KEY`, `OPENAI_API_KEY`, or custom keys) to unlock built-in **ElevenLabs Voiceover**, **Suno Music**, **fal.ai FLUX Image**, **OpenAI Speech**, or custom **REST / MCP** packs — saving confined workspace assets with inline `<audio>`, `<img>`, and `<video>` preview cards.

Read the full guide in [docs/synapse.md](docs/synapse.md).

---

### 4. Persistent Live Sessions, Tool Cards & Reversible Checkpoints

- **Warm sessions & prompt cache hits**: ACP agents (`agy`) stay warm in `AcpSessionPool`, while **Codex** and **Claude Code** resume native CLI sessions across turns — displaying live cache-hit ratios (`92% cached`) and estimated run cost in both transcripts and Usage Insights.
- **Structured tool cards & inline approvals**: Watch agents read, search, edit, or execute commands in collapsible cards with clickable file links. When an ACP agent requests a mutating action, approve once, allow for the session, or deny directly inline.
- **One-click turn rollback (`/undo`)**: Every `Agent` turn automatically snapshots affected files before edits begin, letting you roll back any turn safely from the transcript or command palette.

---

### 5. Daily-Driver IDE Tools Built In

- **Workspace Code Search (`⌘⇧F` / `Ctrl+Shift+F`)**: Powered by **ripgrep (`rg --json`)** with a confined native TypeScript fallback — case/word/regex/glob filters, jump-to-line in Monaco, and one-click attach of matching files to prompt context.
- **Full Local Git Client (`⌘⇧G` / `Ctrl+Shift+G`)**: Stage/unstage individual files or all changes, discard with confirmation, switch or create branches (also available in the bottom status bar), inspect commit history, and generate Conventional Commit messages with one click.
- **Verification Runner & Auto-Fix Loop**: Auto-detects scripts from `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, and `Makefile`. Run checks asynchronously from the titlebar popover or `/verify`; if a test fails, click **Send failure to agent** to attach `@verify` output straight to the active split.
- **Patch preview** lets you review files and select individual hunks in Monaco. To resume a manual edit in the same project session, open the command palette and search for `patch`. Shell code blocks offer **Run in Terminal**.
- **History 2.0, Prompt Library & Routing**: SQLite FTS5 search across all turns, thread Resume & Fork, versioned `.ai/prompts/` templates with `{{variables}}`, rule-based routing, fallback chains, and Usage & Cost analytics.

---

### 6. Project Studio in 0.6.0

Open **Студия** with `⌘⇧U` on macOS or `Ctrl+Shift+U` on Windows. The agent and classic layouts share the same board for each project. You can organize tasks and dependencies without connecting a provider.

1. Create a task and write down what you will check before accepting the result. Choose read-only analysis, edits or a review of the current Git diff.
2. For edits, you can add a second provider for review and a verification command. Check the command and working directory before approving the run. A workflow can attempt up to three rounds of fixes. The time limit is 1–120 minutes. Estimated cost is checked after each reply, so the last reply can exceed your budget.
3. Review the result in **На проверке**. Open a step’s history or choose **Весь запуск** under **Активность**. In the agent layout, press Escape to return to the same card with your chat draft intact. Mark the task complete only after you accept the result.

Uya checks selected patch targets and revisions before writing. A batch can include up to 128 UTF-8 files, each up to 1 MiB, with a 24 MiB limit on original and resulting text combined. If a write fails, Uya attempts to undo its writes. Review any paths it could not safely restore before retrying.

Project notes stay local unless you enable sharing. The [Studio guide in Russian](docs/studio.md) covers the project map, static HTML preview, GitHub, extensions, dictation and optional session restore.

---

## Supported Providers & Local Runtimes

| Provider | Isolated | Explore (Read-Only) | Agent (Edit) | Live Session | Effort Controls | Interactive TUI |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Codex** (`codex`) | ✓ | ✓ | ✓ | ✓ (CLI resume) | Live / `minimal`–`max` | ✓ |
| **Claude Code** (`claude`) | ✓ | ✓ | ✓ | ✓ (CLI resume) | Live / `low`–`max` | ✓ |
| **Antigravity** (`agy`) | ✓ | ✓ | ✓ *(Inline ACP)* | ✓ (ACP pool) | Live per-model | ✓ |
| **Gemini CLI** (`gemini`) | ✓ | ✓ | ✓ | — | Live | ✓ |
| **OpenCode** (`opencode`) | ✓ | ✓ | ✓ | — | — | ✓ |
| **Gemini API** (`gemini-api`) | ✓ | Map | — | — | Live thinking | ✓ |
| **Qwen Code** (`qwen`) | ✓ | Map | — | — | Live ACP | ✓ |
| **Ollama** · **llama.cpp** · **MLX** · **LM Studio** | ✓ | Map | — | — | `minimal`–`high` | When installed |
| **Custom CLI** | macOS sandbox | — | — | — | — | macOS & Windows |
| **Kimi Code** (`kimi`) | — | — | — | — | — | ✓ |

See [docs/providers.md](docs/providers.md) for exact adapter flags, live discovery details, local loopback ports, and Custom CLI sandboxing.

---

## Download & Quickstart

### 1. Install Uya

Download the latest native installer from [GitHub Releases](https://github.com/akenoowww/uya/releases/latest):

| Platform | Recommended Package | Alternative |
| --- | --- | --- |
| **macOS 13+ (Apple Silicon)** | `Uya-<version>-macos-arm64.dmg` | `.app.zip` |
| **macOS 13+ (Intel)** | `Uya-<version>-macos-x64.dmg` | `.app.zip` |
| **Windows 10/11 (64-bit)** | `Uya-<version>-windows-x64-setup.exe` *(per-user, no admin)* | `.msi` |

<details>
<summary>First-launch Gatekeeper / SmartScreen &amp; SHA-256 verification</summary>

- **macOS**: Drag **Uya** into **Applications**. If Gatekeeper blocks the first launch, verify the checksum and follow [Apple's Open Anyway instructions](https://support.apple.com/en-us/102445).
- **Windows**: WebView2 is preinstalled on Windows 11 (bootstrapped automatically on Windows 10). If SmartScreen prompts, verify the checksum and select **More info → Run anyway**.
- **Verify checksums** against `SHA256SUMS.txt`:
  ```sh
  # macOS
  shasum -a 256 -c SHA256SUMS.txt --ignore-missing
  ```
  ```powershell
  # Windows PowerShell
  Get-ChildItem Uya-*-windows-x64-setup.exe | Get-FileHash -Algorithm SHA256
  ```
- **In-app updates** are available in builds configured for signed updates. Choose **Restart to Update** after saving drafts and finishing active jobs. If a terminal is open, Uya asks before ending the session.

</details>

### 2. Run Your First Session

Uya opens with Team mode selected and the prompt field in the center of the window. Use the left sidebar to find conversations by project. Open **Details** to review files, changes, and agent activity alongside the conversation.

1. Open **Settings** (`⌘,` / `Ctrl+,`). In **General** («Общие»), choose the agent workspace or the classic split editor. In **Project & Access** («Проект и доступ»), open the same folder you used in your previous IDE. Check which project instructions Uya found and choose the access level for the next request.
2. In **Connections** («Подключения»), choose an installed CLI as the lead. “CLI found” confirms that the executable is available. Choose **Terminal** on its row to open that CLI on the right and sign in. You can hide the panel and return to the same session later. For a local model, start its server, load a model and refresh the list.
3. Enter a task. Use `/single` for a direct chat, `/team config` to choose specialists, or `/arena on` to compare at least two providers. Attach files with `/attach`, drag them into the composer, or paste a screenshot. Image and PDF input depends on the provider.

Uya starts its own conversation history. Your project files and supported instruction files can be used in place. CLI sign-in, profiles and MCP settings depend on the adapter. Structured OpenCode runs use temporary settings. [Provider setup and compatibility](docs/providers.md)

When you close the window or choose **Quit Uya** on macOS, Uya checks for unsaved work and active sessions. Choose **Остаться** to keep working. Session restore can reopen a recent project and chat. Save your edits before leaving, as unsent drafts do not survive a restart.

---

### From a prompt to a task

Open **Prompt library** with `Ctrl+Shift+L` on Windows or `⌘⇧L` on macOS. Pick a starter, then edit it in the chat. With a project open, use **+** below the input or **…** below an answer to turn that text into a task. Review the card before saving. Starting an agent is a separate action.

Switching chats in the agent workspace keeps unsent text in memory until the window reloads or closes. Reattach files, selected code and terminal output when you return. Scroll up to load earlier messages or use the chat menu to copy the full conversation as Markdown.

When you open the web frontend in a browser, you can prepare drafts, preview Markdown and download a file. Drafts last until the tab reloads or closes. Models, projects and terminals require the desktop app.

## Keyboard Shortcuts & Slash Commands

<details>
<summary>Essential shortcuts &amp; inline slash commands</summary>

### Keyboard Shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Command Palette | `⌘K` | `Ctrl+K` |
| Project Studio | `⌘⇧U` | `Ctrl+Shift+U` |
| Quick Open File | `⌘P` | `Ctrl+P` |
| Search Workspace (`rg`) | `⌘⇧F` | `Ctrl+Shift+F` |
| Select Compare (classic layout toggles Broadcast) | `⌘⇧B` | `Ctrl+Shift+B` |
| Toggle details panel (classic layout opens a new split) | `⌘\` | `Ctrl+\` |
| New Conversation | `⌘N` | `Ctrl+N` |
| Focus Split 1–9 (classic layout) | `⌘1`–`⌘9` | `Ctrl+1`–`Ctrl+9` |
| Toggle Git Panel | `⌘⇧G` | `Ctrl+Shift+G` |
| Toggle Conversations Sidebar (classic layout opens History) | `⌘⇧H` | `Ctrl+Shift+H` |
| Toggle Split Interactive Terminal (classic layout) | `⌘⇧T` | `Ctrl+Shift+T` |
| Open Shell Terminal | `⌘J` | `Ctrl+J` |
| Cancel Active Run | `⌘.` | `Ctrl+.` |

### Inline Slash Commands

| Command | Description |
| --- | --- |
| `/mode` | Choose isolated, plan, read-only, agent, edits, auto or all. Use `/mode default` to reset. |
| `/team` · `/team config` · `/single` | Use a team, configure its providers, or chat with one model in the unified layout |
| `/attach` | Choose files from disk to include with the next message |
| `/arena [on\|off\|discard]` | Toggle or discard Worktree Agent Arena |
| `/search <query>` | Open workspace search with query |
| `/verify [command]` | Run default verification preset or custom command |
| `/undo` | Restore the latest pre-run workspace checkpoint |
| `/model <version>` | Switch model version (or `/model default`) |
| `/effort <level>` | Set reasoning effort (`auto`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) |
| `/judge` | Cross-review or synthesize latest broadcast or arena patches |
| `/synapse` · `/matrix` | Open Uya Synapse Living Capability Matrix &amp; Arena Elo sync |
| `/capabilities` · `/vault` | Configure ElevenLabs, Suno, fal.ai, REST &amp; MCP capability packs |
| `/mission` | Review, approve, or stop multi-agent missions |
| `/new` | Start a fresh conversation and close active live session |

</details>

---

## Build from Source

Requires **Bun 1.3.14+**, **Node.js 20.19+** (or **22.12+**), **stable Rust (1.91+)**, plus Xcode Command Line Tools on macOS or Visual Studio C++ Build Tools + WebView2 on Windows.

```sh
git clone https://github.com/akenoowww/uya.git
cd uya
bun install --frozen-lockfile
bun run desktop:dev
```

Build standalone native installers (bundling the compiled `uya-core` sidecar):

```sh
bun run desktop:build
```

Run TypeScript checks, Bun tests, RPC and loopback smoke tests, the production web build and Rust tests.

```sh
bun run check
bun run desktop:test
```

Run `bun run test:ui` after the web build to exercise the interface in WebKit and Chromium using a synthetic CLI. See [browser setup](CONTRIBUTING.md#verification-before-opening-a-pull-request).

---

## Documentation

- **[Project Studio](docs/studio.md)** — Task board, bounded autopilot, opt-in project memory, activity, previews, project map, GitHub, extensions and diagnostics.
- **[Uya Synapse](docs/synapse.md)** — Ephemeral `uya` MCP broker, Living Capability Matrix (`arena.ai` + local telemetry), Gatekeeper Missions, and Open Capability Hub.
- **[Architecture](docs/architecture.md)** — Tauri shell, loopback Bun sidecar, ACP session pool, SQLite schema v6, and async verification flow.
- **[Worktree Agent Arena](docs/arena.md)** — Isolated parallel coding, WIP seeding, per-slot verification, patch cross-review, and atomic winner apply.
- **[Providers & Local Runtimes](docs/providers.md)** — Full adapter capability matrix, access mode flags, live discovery, and Custom CLI sandboxing.
- **[Security Model](docs/security.md)** — Loopback bearer auth, workspace confinement, protected paths, hardened Git execution, and fail-closed approvals.
- **[Contributing](CONTRIBUTING.md)** & **[Security Policy](SECURITY.md)** — PR guidelines, release signing, and vulnerability disclosure.

## License

Licensed under the [Apache License 2.0](LICENSE).
