import type { RunSummary, SynapseCallInfo } from "@ide/protocol";
import type { SynapseRunSessionContext } from "./synapse-broker";
import { RpcError } from "./validation";

type Consult = SynapseRunSessionContext["consultSpecialist"];
type Assignment = Parameters<Consult>[0];
type Result = Awaited<ReturnType<Consult>>;

export type AgentControl =
  | { action: "list" }
  | { action: "status" | "cancel"; subagentId: string }
  | { action: "send"; subagentId: string; message: string }
  | { action: "wait"; subagentId?: string; timeoutMs?: number };

type Job = {
  id: string;
  input: Assignment;
  call: SynapseCallInfo;
  controller: AbortController;
  messages: string[];
  result?: Result;
};

export interface ConsultationHooks {
  signal: AbortSignal;
  onStarted: (run: RunSummary) => void;
}

// One registry per lead run. The lifetime of a provider response is shorter
// than the lifetime of the orchestration and its workspace lock.
export class TeamAgents {
  private readonly jobs = new Map<string, Job>();
  private readonly ready = new Set<Job>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private sealed = false;

  constructor(
    private readonly signal: AbortSignal,
    private readonly consult: Consult,
    private readonly emit: (call: SynapseCallInfo) => void,
    private readonly steer: (childRunId: string, text: string) => boolean,
    private readonly progress: (childRunId: string) => { lastTool?: string; needsUser: boolean },
  ) {}

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }

  private changed(timeoutMs?: number): Promise<void> {
    if (this.signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(done);
        this.signal.removeEventListener("abort", done);
        resolve();
      };
      this.listeners.add(done);
      this.signal.addEventListener("abort", done, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(done, timeoutMs);
    });
  }

  private summary(job: Job) {
    const { providerId, providerName, title, childRunId, accessMode, model, effort } = job.call;
    return {
      subagentId: job.id, childRunId, title, providerId, providerName, model, effort, accessMode,
      status: job.result?.status ?? (job.controller.signal.aborted ? "cancelling" : childRunId ? "running" : "queued"),
      queuedMessages: job.messages.length,
      ...(childRunId && !job.result ? this.progress(childRunId) : {}),
    };
  }

  private result(job: Job) {
    if (!job.result) return this.summary(job);
    this.ready.delete(job);
    return { ...this.summary(job), ...job.result };
  }

  spawn(input: Assignment) {
    if (this.sealed) throw new RpcError(-32005, "The team is finishing. No more assignments are accepted.");
    return this.launch(input);
  }

  private launch(input: Assignment) {
    this.signal.throwIfAborted();
    const id = input.subagentId ?? crypto.randomUUID();
    const previous = this.jobs.get(id);
    if (previous && !previous.result) {
      throw new RpcError(-32005, "This subagent is busy. Use uya_subagents with action send to guide it.");
    }
    const call: SynapseCallInfo = {
      id: crypto.randomUUID(), kind: "consult", subagentId: id, target: input.providerId ?? input.domain,
      status: "running", startedAt: Date.now(), title: input.title ?? previous?.call.title, domain: input.domain,
      task: input.task.slice(0, 500), providerId: input.providerId, model: input.model, effort: input.effort,
      accessMode: input.accessMode, queued: true,
    };
    const job: Job = { id, call, input: { ...input, subagentId: id }, controller: new AbortController(), messages: [] };
    this.jobs.set(id, job);
    this.emit(call);
    const task = this.execute(job);
    this.tasks.add(task);
    const remove = () => this.tasks.delete(task);
    void task.then(remove, () => {
      remove();
      this.notify();
    });
    return this.summary(job);
  }

  private async execute(job: Job) {
    const signal = AbortSignal.any([this.signal, job.controller.signal]);
    let result: Result;
    try {
      result = await this.consult(job.input, {
        signal,
        onStarted: (child) => {
          job.call = {
            ...job.call, queued: false, childRunId: child.id, providerId: child.providerId,
            providerName: child.providerName, title: child.originActor?.alias, model: child.model,
            accessMode: child.accessMode, effort: child.effort,
          };
          this.emit(job.call);
        },
      });
      signal.throwIfAborted();
    } catch (error) {
      const message = signal.aborted ? "The specialist run was cancelled."
        : error instanceof RpcError ? error.message : "The specialist could not complete its task.";
      result = { providerName: job.call.providerName ?? job.call.target, status: signal.aborted ? "cancelled" : "failed",
        error: message, reply: "", childRunId: job.call.childRunId };
    }
    const failed = result.status === "failed" || result.status === "cancelled";
    const { reply, artifacts: _artifacts, alternatives: _alternatives, error, status: _status, ...metadata } = result;
    job.result = { ...result, status: result.status ?? "succeeded", reply: reply.slice(0, 12_000) };
    job.call = {
      ...job.call, ...metadata, queued: false, status: failed ? "error" : "done",
      cancelled: result.status === "cancelled",
      durationMs: Math.max(1, Date.now() - job.call.startedAt!),
      reply: failed && reply === error ? undefined : job.result.reply,
      summary: error,
    };
    this.emit(job.call);
    this.ready.add(job);
    if (job.messages.length && !failed && !this.signal.aborted) {
      this.continue(job, job.messages.splice(0).join("\n\n"));
    }
    this.notify();
  }

  private continue(job: Job, task: string) {
    const { domain, depth } = job.input;
    const { providerId, title, accessMode, effort, model } = job.call;
    return this.launch({ task, subagentId: job.id, domain, depth, title, providerId, accessMode, effort, model });
  }

  async control(input: AgentControl) {
    this.signal.throwIfAborted();
    if (input.action === "list") return { agents: [...this.jobs.values()].map((job) => this.summary(job)) };
    const job = input.subagentId ? this.jobs.get(input.subagentId) : undefined;
    if (input.subagentId && !job) throw new RpcError(-32004, "Unknown subagent in this turn.");
    if (input.action === "wait") {
      const deadline = performance.now() + (input.timeoutMs ?? 5_000);
      while (job ? !job.result : !this.ready.size && this.running) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await this.changed(remaining);
        this.signal.throwIfAborted();
      }
      return job ? this.result(job) : { results: this.drain(), running: this.running };
    }
    if (!job) throw new RpcError(-32004, "Specify a subagent in this turn.");
    if (input.action === "send") {
      if (this.sealed || (job.controller.signal.aborted && !job.result)) throw new RpcError(-32005, "The subagent is stopping.");
      if (job.result) return { ...this.continue(job, input.message), delivery: "follow_up" };
      if (job.call.childRunId && this.steer(job.call.childRunId, input.message)) {
        return { ...this.summary(job), delivery: "live" };
      }
      job.messages.push(input.message);
      return { ...this.summary(job), delivery: "after_success" };
    }
    if (input.action === "cancel" && !job.result) {
      job.controller.abort();
      job.messages.length = 0;
    }
    return this.result(job);
  }

  get running() {
    return [...this.jobs.values()].some((job) => !job.result);
  }

  get pending() {
    return this.running || this.ready.size > 0;
  }

  private drain() {
    return [...this.ready].map((job) => this.result(job));
  }

  // An idle lead resumes on the first completion or user guidance.
  async receive(wait: boolean, lastRound: boolean, setSteering?: (send?: (text: string) => void) => void) {
    const guidance: string[] = [];
    if (lastRound) {
      this.sealed = true;
      await this.join();
    } else if (wait && !this.ready.size && this.running) {
      setSteering?.((text) => { guidance.push(text); this.notify(); });
      try {
        while (!this.ready.size && this.running && !guidance.length && !this.signal.aborted) await this.changed();
      } finally {
        setSteering?.(undefined);
      }
    }
    this.signal.throwIfAborted();
    return { results: this.drain(), guidance, active: [...this.jobs.values()].filter((j) => !j.result).map((j) => this.summary(j)) };
  }

  async join() {
    while (this.tasks.size) await Promise.allSettled([...this.tasks]);
  }
}
