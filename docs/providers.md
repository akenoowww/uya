# Providers & Local Runtimes

Uya can use the CLI agents installed on your computer and models served over local HTTP.

## Bring an existing project

1. Open Settings (`⌘,` / `Ctrl+,`). **General** («Общие») selects the agent layout or the classic editor. Under **Project & Access** («Проект и доступ»), open your existing project folder. Files and uncommitted edits stay in that working tree. Worktree Arena creates separate working trees when you start a comparison in a Git project.
2. Review the instruction files listed under **Project & Access**. Uya looks for `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `QWEN.md`, `.uya/rules.md`, `.cursorrules`, and `.github/copilot-instructions.md` relative to the project root. The switch controls whether Uya adds their contents to requests. Individual CLIs can also load their own instructions in supported modes.
3. In **Connections** («Подключения»), select a detected provider as the lead for the agent layout. In classic splits, choose the provider in the chat panel. If a CLI is missing, follow its setup guide and select **Обновить список**. Detection confirms that Uya found the executable. To check account status or sign in, select **Терминал** on that CLI’s row and follow its normal prompts.
4. For local inference, start Ollama, llama.cpp, MLX LM or LM Studio at one of the addresses below, load a local model, then refresh Connections. The chat becomes available when the server returns a supported model.

Uya saves its own conversations, layout and team choices. Supported CLIs may reuse the authentication and configuration they normally read on this machine. OpenCode runs through ACP (`opencode acp --pure`) while preserving saved CLI credentials and enforcing Uya’s explicit workspace permissions. **CLI Doctor** (available in **Connections** and **Studio → Diagnostics**) probes installed CLI versions, sign-in status, and live Antigravity quota gauges without exposing secrets.

---

## Capability Matrix

| Provider | Isolated | Explore (Read-Only) | Agent (Edit + Approvals) | Live Session | Effort Controls | Interactive TUI |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Codex** (`codex`) | Yes | Yes | Yes | Yes (CLI resume) | Live / `minimal`–`max` | Yes |
| **Claude Code** (`claude`) | Yes | Yes | Yes | Yes (CLI resume) | Live / `low`–`max` | Yes |
| **Antigravity** (`agy`) | Yes | Yes | Yes (Inline ACP) | Yes (ACP pool) | Live per-model | Yes |
| **Gemini CLI** (`gemini`) | Yes | Yes | Yes (Inline ACP) | Yes (ACP pool) | Live | Yes |
| **OpenCode** (`opencode`) | Yes | Yes | Yes (Inline ACP) | Yes (ACP pool) | Live | Yes |
| **Kimi Code** (`kimi`) | Yes | Yes | Yes (Inline ACP) | Yes (ACP pool) | Live per-model | Yes |
| **Gemini API** (`gemini-api`) | Yes | Map fallback | — | — | Live thinking levels | Yes (`explore`) |
| **Qwen Code** (`qwen`) | Yes | Map fallback | — | — | Live ACP | Yes |
| **Ollama** (`127.0.0.1:11434`) | Yes | Map fallback | — | — | `minimal`–`high` | Yes |
| **llama.cpp** (`127.0.0.1:9931` / `8080`) | Yes | Map fallback | — | — | `low`–`high` | When installed |
| **MLX LM** (`127.0.0.1:8080`) | Yes | Map fallback | — | — | `low`–`high` | When installed |
| **LM Studio** (`127.0.0.1:1234`) | Yes | Map fallback | — | — | `low`–`high` | When installed |
| **Custom CLI** | macOS sandbox | — | — | — | — | macOS & Windows |

> **Map fallback**: Stateless APIs and local HTTP runtimes (`Ollama`, `llama.cpp`, `MLX`, `LM Studio`, `Gemini API`, `Qwen Code`) do not invoke filesystem tools directly. When **Workspace Map** is enabled in the Context menu, Uya injects a compact (<= 6 KiB) 2-level repository layout + active file hint so even pure local models understand your project structure immediately.

---

## How Access Modes Map to CLI Adapters

### Codex (`codex`)
- **Isolated**: `codex exec --json --sandbox read-only --skip-git-repo-check` inside a disposable scratch directory.
- Interactive workspace turns use [Codex App Server](https://learn.chatgpt.com/docs/app-server) over private stdio. Uya checks the returned folder, thread and sandbox before sending a turn. Explore requests read-only execution. Agent requests workspace-write with on-request approvals. The CLI can return a more restrictive sandbox.
- Uya renders user questions, plan steps, command output, file changes, enabled skills and token usage when the CLI supplies them. Agent review requests the native automatic reviewer. Unsupported authorization flows remain in the CLI.

### Claude Code (`claude`)
- **Isolated** uses a scratch directory, disables tools and hooks, and supplies an empty MCP configuration with `--strict-mcp-config`.
- **Explore** uses the workspace as its working directory, requests Claude’s `plan` permission mode and disables hooks. Eligible follow-up turns use `--resume`.
- Interactive Agent turns use [Claude Code stream JSON](https://code.claude.com/docs/en/cli-reference) with an open input channel for tool permissions and questions. Choose the [native permission mode](https://code.claude.com/docs/en/permission-modes) with `/permissions ask` (default), `/permissions edits` (acceptEdits) or `/permissions auto` (automatic review). Eligible conversations use `--resume`. Named agents use `--agent`.

### Antigravity (`agy`)
- Runs over persistent **ACP (Agent Client Protocol)** sessions (`agy acp --sandbox`) pooled per conversation in `AcpSessionPool`.
- **Isolated**: Scratch `cwd`, denies all tool permission requests.
- **Explore (`read-only`)**: Workspace `cwd`, auto-allows read/search tool permissions and denies write/edit/shell permissions.
- **Agent** uses the workspace or worktree directory. The adapter accepts one-time read and search requests and forwards other permission requests to Uya. The card shows the available scopes. A missing approval handler results in denial. Uya selects the [ACP session mode](https://agentclientprotocol.com/protocol/v1/session-modes) for planning, automatic edits or automatic review when the installed agent advertises it. The `/permissions edits` command requires native `accept-edits` support. Requests still forwarded by the CLI stay interactive.

### Gemini CLI (`gemini`), OpenCode (`opencode`) & Kimi Code (`kimi`)
- **Gemini CLI**: Runs via **ACP (`gemini --acp`)** with native `mcpServers`, `plan` mode in Explore, inline Uya approval cards in Agent mode, persisted `session/load` resume, and deny-all policy in Isolated mode (falling back to headless `stream-json` for PDF attachments).
- **OpenCode**: Runs via **ACP (`opencode acp --pure`)** with saved CLI credentials preserved, explicit `OPENCODE_PERMISSION` rules matching `isolated`, `read-only`, and `agent`, `plan`/`build` modes, and persistent sessions.
- **Kimi Code**: Runs via **ACP (`kimi acp`)** across `isolated`, `read-only`, and `agent` modes with inline Uya approvals, MCP support, image attachments, persistent sessions, and live model/effort discovery from `kimi provider list`.

---

## Live Model & Effort Discovery

Uya probes available CLIs and local servers for model choices and caches the result. Open **Connections** and select **Обновить список** to refresh discovery.

- **Codex**: Live paginated `codex app-server` `model/list`, falling back to local Codex CLI cache.
- **Claude Code**: `stream-json` `initialize` `control_request` handshake.
- **Antigravity**: Live ACP `configOptions` + `availableModels` with exact per-model effort levels.
- **Gemini CLI / API**: Isolated ACP discovery, `gemini models list --json`, and live Gemini API thinking schema.
- **Qwen Code / OpenCode**: Live ACP config options and `opencode models --pure`.
- **Local Runtimes**: Direct loopback probes strictly on `127.0.0.1` (`11434`, `9931`, `8080`, `1234`).

---

## Custom CLI Providers

Open **Connections → Добавить свой CLI** to register an executable on `PATH` or by absolute path.

- **Interactive Terminal**: Available on both macOS and Windows via native PTY/ConPTY.
- **Structured Mode (macOS only, opt-in)**: Reads the prompt from `stdin`, streams the reply from `stdout`, and runs inside a verified macOS `/usr/bin/sandbox-exec` profile that restricts filesystem access and blocks network egress.
