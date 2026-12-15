import type { AdapterRequest, Usage } from "./provider-adapter";

// Duplex adapters register their live input only once the provider has a turn.
// Stateless transports can only interrupt and continue on explicit user request.
export async function runWithGuidance(run: (request: AdapterRequest) => Promise<Usage>, request: AdapterRequest) {
  const { provider, accessMode, output, signal } = request;
  const stateless = provider.kind === "runtime" || ["gemini", "gemini-api", "opencode", "qwen"].includes(provider.id)
    || (accessMode === "isolated" && (provider.id === "codex" || provider.id === "claude"));
  if (!stateless || request.nativeCommand || !output.setSteering) return run(request);

  let prompt = request.prompt;
  const messages = request.messages?.length ? [...request.messages] : [{ role: "user" as const, content: prompt }];
  for (;;) {
    signal.throwIfAborted();
    const interrupt = new AbortController();
    const current = AbortSignal.any([signal, interrupt.signal]);
    let guidance: string | undefined;
    let partial = "";
    output.setSteering((text) => {
      current.throwIfAborted();
      guidance = text;
      output.setSteering?.(undefined);
      interrupt.abort();
    }, true);
    try {
      const result = await run({
        ...request, prompt, messages: [...messages], signal: current,
        output: {
          ...output,
          emit(type, text, meta) {
            if (current.aborted) return;
            if (type === "text") partial = (partial + text).slice(-12_000);
            output.emit(type, text, meta);
          },
        },
      });
      if (!guidance) return result;
    } catch (error) {
      if (!guidance || signal.aborted) throw error;
    } finally {
      output.setSteering(undefined);
    }
    // Wait for cancellation and cleanup before issuing exactly one continuation.
    signal.throwIfAborted();
    if (partial) messages.push({ role: "assistant", content: partial });
    prompt = "Continue the interrupted task with this correction. Check current state before taking action. " +
      "Do not repeat completed operations.\n\n" + guidance;
    messages.push({ role: "user", content: prompt });
  }
}
