import type { EffortLevel, Provider, RunDetail } from "@ide/protocol";

const resumable = new Set(["codex", "claude", "antigravity"]);
const sessionName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function resumeIdFor(provider: Provider | undefined, details: readonly RunDetail[]) {
  if (!provider || !resumable.has(provider.id)) return;
  const latest = details.findLast(({ run }) => run.providerId === provider.id)?.run;
  const id = latest?.providerSessionId;
  if (latest?.status !== "running" && id && sessionName.test(id)) return id;
}

/** Launch an interactive CLI only with structured arguments. The separate CLI
 * owns its own permissions. Never submit the chat draft or an approval flag. */
export function terminalArgsFor(provider: Provider | undefined, model: string | undefined, effort: EffortLevel | undefined, agent?: string, resumeId?: string): string[] | undefined {
  if (!provider) return undefined;
  if (model && (!/^[a-zA-Z0-9_][a-zA-Z0-9_./:+@-]*$/.test(model) || model.length > 256)) model = undefined;
  if (provider.id === "ollama" && model) return ["run", model];
  if (provider.kind === "cli") {
    const args = [...(provider.terminalArgs ?? [])];
    if (provider.id === "codex" && effort) {
      const mapped = effort === "minimal" ? "low" : effort;
      const quote = /\.(?:cmd|bat)$/i.test(provider.command ?? "") ? "'" : '"';
      args.push("-c", `model_reasoning_effort=${quote}${mapped}${quote}`);
    }
    if (provider.id === "claude" && effort) {
      const mapped = effort === "minimal" ? "low" : effort === "xhigh" ? "high" : effort;
      args.push("--effort", mapped);
    }
    if (provider.id === "antigravity" && effort) {
      const mapped = effort === "minimal" ? "low" : effort;
      args.push("--effort", mapped);
    }
    if (model && ["codex", "claude", "antigravity", "gemini", "qwen", "opencode", "kimi"].includes(provider.id)) {
      args.push("--model", model);
    }
    if (agent && ["antigravity", "claude"].includes(provider.id) && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(agent)) {
      args.push("--agent", agent);
    }
    if (resumeId && sessionName.test(resumeId)) {
      if (provider.id === "codex") args.push("resume", resumeId);
      if (provider.id === "claude") args.push("--resume", resumeId);
      if (provider.id === "antigravity") args.push("--conversation", resumeId);
    }
    return args.length ? args : provider.terminalArgs;
  }
  return provider.terminalArgs;
}
