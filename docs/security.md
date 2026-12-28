# Security Model

Uya is engineered as a local-first workbench with explicit, auditable trust boundaries. See also [SECURITY.md](../SECURITY.md) for responsible disclosure instructions.

---

## 1. Localhost Sidecar & Transport Hardening

- **Loopback-only binding**: `uya-core` binds strictly to `127.0.0.1` on an ephemeral port (`port: 0`). It never listens on `0.0.0.0` or LAN interfaces.
- **Per-session authentication.** The Tauri host generates a random token and passes it to `uya-core` at startup. The sidecar reports its listening port on stdout. The UI obtains the port and token through Tauri IPC. It sends the token in the bearer header for `POST /rpc` and in the first subscription message for WebSocket `/stream`.
- **Origin & redirect protection**: Non-local `Origin` headers are rejected; internal local runtime probes enforce loopback-only targets without following cross-origin redirects or inheriting malicious proxy overrides.
- **Strict schema validation**: Every RPC payload passes through Zod schemas (`packages/core/src/validation.ts`) that strip unknown keys and return fixed, static error messages — never echoing untrusted input or internal stack traces.

---

## 2. Workspace Confinement & Protected Paths

Uya’s editor, workspace search, checkpoint and Git operations apply project path checks. The folder selected in the native picker supplies their workspace root. Explicit file attachments and commands entered in the native terminal have separate access paths.

- **Path containment**: Relative paths are normalized and verified against the canonical workspace root. Path traversal (`..`), NUL bytes, and cross-directory escapes are rejected.
- **Symlink & hardlink refusal**: Symlinks and multi-link hardlinks that point outside the workspace — or to protected files — are refused across editor reads/writes, ripgrep/native search, checkpoints, and worktree seeding.
- **Protected file policy**: Sensitive configuration and credential files (`.env`, `.env.*`, `*.pem`, `*.key`, `.npmrc`, `.pypirc`, `.netrc`, cloud credential manifests, `.git/` internals) are excluded from search results, context attachments, Git staging/discarding, and Worktree Arena copying — while allowing normal source files such as `credentials.ts` or `auth.rs`.
- **Optimistic concurrency**: Editor saves (`workspace.write`) and multi-file patch applies validate the file's content revision hash so concurrent edits are never silently clobbered.

---

## 3. Agent Approval Gate & Reversible Checkpoints

- **Structured chat access.** In **Project & Access** («Проект и доступ»), the agent layout remembers your choice for each folder. Classic splits have individual access settings. The panel shows the effective mode supported by the selected provider. Changes apply to the next request.
  - `isolated` starts file-capable CLIs in a scratch directory with adapter-specific tool restrictions. Explicit attachments and enabled project instructions can still enter the prompt.
  - `read-only` (Explore) requests the CLI’s read-only or planning mode for the open workspace.
  - `agent` permits workspace edits. Approval behavior depends on the provider. Antigravity routes ACP permission requests to Uya, while Gemini CLI uses its own automatic approval mode. [Provider-specific controls](providers.md)
- **Fail-closed ACP permissions**: If an ACP agent requests a mutating or shell tool without an active approval handler — or if the run is cancelled while waiting for approval — Uya responds with cancellation/denial and tears down the session cleanly.
- **Approval policy.** The initial policy asks you to decide on requests the CLI forwards. Automatic review can send the prompt and action details to the selected provider for a separate, billable decision. When a review is unavailable, Uya asks you. The opt-in allow-all policy grants eligible one-time requests in the selected conversation. It never chooses a persistent grant, answers questions or changes the OS sandbox. A command approved this way can still modify or delete project data. The policy applies to future messages and resets when switching projects or conversations.
- **Remembered CLI choices.** ACP can offer several [remembered permissions](https://agentclientprotocol.com/protocol/schema#permissionoptionkind) for one action. Uya requires a manual selection of the exact CLI option and a separate confirmation. The CLI determines its scope and lifetime. Declining once or cancelling a request never selects a remembered denial.
- **Automatic pre-run checkpoints.** Uya attempts a snapshot before an `agent` turn or a Worktree Arena workspace apply. Check the activity log for skipped snapshots. Files outside the snapshot and external side effects cannot be restored through `/undo`.

---

## 4. Hardened Git & Verification Subprocesses

- **Hook & filter neutralization**: All internal Git commands run with `-c core.hooksPath=/dev/null`, `-c protocol.file.allow=never`, clean/smudge filters disabled, and commit signing disabled so opening or inspecting an untrusted repository cannot trigger arbitrary hook execution.
- **Command execution.** CLI adapters normally spawn the executable with an argument array. Windows `.cmd` and `.bat` shims use a shell with argument validation. The Verify runner executes the selected project command through the platform shell.
- **Subprocess environment.** CLI discovery, ordinary structured CLI runs and Verify inherit the application environment and remove Uya’s session token and internal sidecar variables. Provider credentials and other application environment variables may still reach these subprocesses.
- **Bounded outputs**: Verify runner output is capped at 128 KiB, tool output cards at 4 KiB, and workspace map context at 6 KiB to prevent memory exhaustion.

---

## 5. Desktop Shell Guarantees (Tauri / Rust)

- **macOS process access.** The inspected macOS app bundle has no `com.apple.security.app-sandbox` entitlement. It runs with the user’s OS permissions, including macOS privacy controls. Picking a project scopes Uya’s workspace operations.
- **Native terminal.** The ordinary terminal starts in the selected project or the user’s home directory. Commands run with the user’s OS permissions. An interactive provider CLI uses its own sign-in, settings and approval prompts. Uya’s structured-chat access choice applies to chat runs.
- **Picker-approved workspaces**: Recent project paths are validated against canonical directories previously selected through the native OS folder picker.
- **Single-instance data lock**: Prevents concurrent sidecar processes from corrupting SQLite or worktree directories.
- **External URL validation**: Only `http://` and `https://` URLs with valid hosts and no ASCII control characters may be opened externally.
- **Signed updates**: Release builds verify cryptographic Tauri updater signatures and require user consent if active terminals are running before restarting.
