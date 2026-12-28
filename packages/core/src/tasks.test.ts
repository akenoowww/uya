import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArenaSlot, BoardTask, RunInput, RunSummary, TaskBoardSnapshot, TaskDraft, TaskWorkflow, VerifyRun } from "@ide/protocol";
import { History } from "./history";
import { createTaskHandlers } from "./tasks";
import { parseRpcParams } from "./validation";

let root: string;
let history: History;
let cleanup: () => Promise<void>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "uya-task-"));
  history = new History(root);
});
afterEach(async () => {
  await cleanup?.();
  history.close();
  rmSync(root, { recursive: true, force: true });
});

const workflow: TaskWorkflow = { providerId: "worker", mode: "agent", plan: true, maxRepairs: 0, minutes: 2 };
const ref = (task: BoardTask) => ({ workspacePath: root, id: task.id, revision: task.revision });

function fixture({ hold, verdicts = [], checks = [], workerAnswer = "answer", localReviewer = false }: {
  hold?: boolean;
  verdicts?: string[];
  checks?: (boolean | "cancelled")[];
  workerAnswer?: string;
  localReviewer?: boolean;
} = {}) {
  const calls: RunInput[] = [];
  let switchProject!: () => void;
  let current = root;
  const verifyRuns: VerifyRun[] = [];
  const slot = (arenaId: string): ArenaSlot => ({
    arenaId, id: "slot-1", paneId: "one", providerName: "worker", providerId: "worker", status: "ready",
    worktreePath: join(root, arenaId), branch: "feature", filesChanged: 0, additions: 0, deletions: 0, files: [],
  });
  let busy!: () => boolean;
  const api = createTaskHandlers({
    history,
    registerActivity: (read) => { busy = read; },
    requireRoot: (requested) => {
      if (requested !== current) throw new Error("wrong workspace");
      return current;
    },
    onShutdown: (shutdown) => { cleanup = shutdown; },
    onWorkspaceChange: (changed) => { switchProject = changed; },
    providers: { list: async () => ["worker", "second"].map((id) => ({
      id, name: id, kind: id === "second" && localReviewer ? "runtime" : "cli",
      models: ["listed-model"], structured: true, available: true, terminal: true,
      supportedModes: ["read-only", "agent"],
    })) },
    runs: { startAndWait: async (input, signal, internal) => {
      calls.push(input);
      const run: RunSummary = {
        id: crypto.randomUUID(), providerId: input.providerId!, prompt: input.prompt, conversationId: input.conversationId,
        status: "running", startedAt: Date.now(), estimatedCostUsd: 0.1,
      };
      history.create(run, input, root);
      internal?.onStarted?.(run);
      if (hold && !signal?.aborted) await new Promise<void>((done) => {
        signal?.addEventListener("abort", () => done(), { once: true });
      });
      run.status = signal?.aborted ? "cancelled" : "succeeded";
      history.append(run.id, { type: "status", run });
      return { run, text: input.providerId === "second" ? verdicts.shift() ?? "PASS" : workerAnswer, artifacts: [] };
    } },
    verify: {
      start: async ({ command, workspacePath, cwd }) => {
        const check = checks.shift();
        const run: VerifyRun = {
          id: "v" + verifyRuns.length, workspacePath, cwd: cwd!, command, output: "check", truncated: false,
          startedAt: Date.now(), status: check === "cancelled" ? "cancelled" : check ? "passed" : "failed",
        };
        verifyRuns.push(run);
        return run;
      },
      cancel: () => {},
      wait: async (id) => verifyRuns.find((r) => r.id === id)!,
    },
    arenas: {
      reserveTaskSlot: async (path, arenaId, slotId) => {
        if (path !== root || arenaId === "wrong") throw new Error("wrong workspace");
        return { arenaId, slotId, worktreePath: slot(arenaId).worktreePath, release: () => {} };
      },
      slotDiff: async (id) => ({ diff: "changes from " + id, staged: false }),
      recordVerify: (id) => slot(id),
    },
  });
  const save = (patch: Partial<TaskDraft> = {}, old?: BoardTask) => api["tasks.save"]({
    workspacePath: current, previous: old && { id: old.id, revision: old.revision },
    task: { title: "Task", description: "description", workflow, dependsOn: [], ...patch },
  });
  const start = (task: BoardTask) => api["tasks.start"]({ ...ref(task), approved: true });
  const list = () => api["tasks.list"]({ workspacePath: current });
  const wait = async (id: string, predicate = (t: BoardTask) => t.outcome !== "running") => {
    for (let i = 0; i < 300; i++) {
      const task = list().tasks.find((t) => t.id === id)!;
      if (predicate(task)) return task;
      await Bun.sleep(10);
    }
    throw new Error("No task progress");
  };
  return { api, calls, save, start, list, wait, busy, verifyRuns, change: (path: string) => { current = path; switchProject(); } };
}

test("scopes templates and cards, checks RPC consent and rejects unsafe workflow parameters", () => {
  const { api, list, save, change } = fixture();
  const task = save();
  expect(() => parseRpcParams("tasks.start", ref(task))).toThrow();
  expect(() => parseRpcParams("tasks.start", { ...ref(task), approved: false })).toThrow();
  expect(parseRpcParams("tasks.start", { ...ref(task), approved: true }).id).toBe(task.id);
  for (const patch of [
    { maxRepairs: 4 }, { reviewerId: "worker" }, { mode: "read-only", verifyCommand: "test" },
    { model: "--invalid" }, { providerId: undefined, model: "orphan" }, { reviewerModel: "orphan" },
  ]) {
    expect(() => parseRpcParams("tasks.saveTemplate", { workspacePath: root, name: "bad", workflow: { ...workflow, ...patch } })).toThrow();
  }
  const template = api["tasks.saveTemplate"]({ workspacePath: root, name: "plan", workflow });
  change(root + "-other");
  expect(list()).toEqual({ revision: 0, tasks: [], templates: [] });
  expect(() => api["tasks.delete"](ref(task))).toThrow();
  change(root);
  expect(list().templates).toEqual([template]);
  api["tasks.deleteTemplate"]({ workspacePath: root, id: template.id });
  expect(list().templates).toEqual([]);
});

test("rejects cycles, stale updates and blocked movement or execution", () => {
  const { api, save, start, list } = fixture();
  const a = save();
  const b = save({ dependsOn: [a.id] });
  const c = save({ dependsOn: [b.id] });
  expect(() => save({ dependsOn: [c.id] }, a)).toThrow("цикл");
  expect(() => start(b)).toThrow("завершите");
  expect(() => api["tasks.move"]({ ...ref(b), column: "done" })).toThrow();
  expect(() => api["tasks.delete"](ref(a))).toThrow();
  const done = api["tasks.move"]({ ...ref(a), column: "done" });
  expect(() => save({}, a)).toThrow("изменилась");
  api["tasks.move"]({ ...ref(b), column: "doing" });
  expect(() => api["tasks.move"]({ ...ref(done), column: "todo" })).toThrow();
  expect(list().tasks.find((t) => t.id === a.id)?.column).toBe("done");
});

test("autopilot plans, runs with checkpoint, requests independent review, fixes and verifies before human acceptance", async () => {
  const { api, save, start, wait, calls, verifyRuns } = fixture({ verdicts: ["CHANGES\nissue", "PASS\nok"], checks: [false, true] });
  const card = start(save({ workflow: { ...workflow, reviewerId: "second", verifyCommand: "test", maxRepairs: 1 } }));
  const result = await wait(card.id);
  expect(result.column).toBe("review");
  expect(result.outcome).toBe("ready");
  expect(result.steps.map((s) => s.phase)).toEqual(["plan", "execute", "review", "verify", "repair", "review", "verify"]);
  expect(calls.map((call) => call.accessMode)).toEqual(["read-only", "agent", "read-only", "agent", "read-only"]);
  expect(calls.every((call) => !call.model)).toBeTrue();
  expect(calls[1].createCheckpoint).toBeTrue();
  expect(calls[2].conversationId).not.toBe(calls[1].conversationId);
  expect(calls[3].prompt).toContain("issue");
  expect(verifyRuns.map((r) => r.command)).toEqual(["test", "test"]);
  expect(history.recentActivity(root)).toHaveLength(5);
  expect(api["tasks.move"]({ ...ref(result), column: "done" }).column).toBe("done");
});

test("persists model choices and routes plan, repairs, second opinions and standalone reviews independently", async () => {
  const { api, save, start, list, wait, calls } = fixture({ verdicts: ["CHANGES", "PASS"] });
  const params = parseRpcParams("tasks.saveTemplate", {
    workspacePath: root, name: "Pinned models",
    workflow: { ...workflow, model: "worker-model", reviewerId: "second", reviewerModel: "review-model", maxRepairs: 1 },
  });
  api["tasks.saveTemplate"](params);
  const card = save({ workflow: list().templates[0].workflow });
  expect(list().tasks[0].workflow).toEqual(params.workflow);
  expect((await wait(start(card).id)).outcome).toBe("ready");
  expect(calls.map((c) => c.model)).toEqual(["worker-model", "worker-model", "review-model", "worker-model", "review-model"]);

  const single = save({ workflow: { ...workflow, mode: "review", plan: false, providerId: "second", model: "solo-model" } });
  expect((await wait(start(single).id)).outcome).toBe("ready");
  expect(calls.at(-1)).toMatchObject({ providerId: "second", model: "solo-model", accessMode: "read-only" });
});

test("checks a pinned local reviewer before allowing agent edits and rejects stale approval", async () => {
  const { save, start, wait, calls, verifyRuns } = fixture({ localReviewer: true });
  const before = save();
  const after = save({ workflow: {
    ...workflow, plan: false, reviewerId: "second", reviewerModel: "removed", verifyCommand: "test",
  } }, before);
  expect(() => start(before)).toThrow("изменилась");
  const result = await wait(start(after).id);
  expect(result.outcome).toBe("failed");
  expect(result.message).toContain("removed");
  expect(calls).toHaveLength(0);
  expect(verifyRuns).toHaveLength(0);
});

test("an empty read-only response is not a completed report", async () => {
  const { save, start, wait } = fixture({ workerAnswer: " " });
  const result = await wait(start(save({ workflow: { ...workflow, mode: "read-only", plan: false } })).id);
  expect(result.outcome).toBe("failed");
  expect(result.steps[0].status).toBe("failed");
});

test("invalid CLI reviewer names stop the workflow before the first call", async () => {
  const { save, start, wait, calls } = fixture();
  const card = save({ workflow: { ...workflow, reviewerId: "second", reviewerModel: "not a CLI model" } });
  const result = await wait(start(card).id);
  expect(result.outcome).toBe("failed");
  expect(result.message).toContain("second");
  expect(calls).toHaveLength(0);
});

test("a cancelled check stops autopilot without initiating a repair", async () => {
  const { save, start, wait, calls } = fixture({ checks: ["cancelled"] });
  const result = await wait(start(save({ workflow: { ...workflow, plan: false, maxRepairs: 2, verifyCommand: "test" } })).id);
  expect(result.outcome).toBe("cancelled");
  expect(result.steps.at(-1)).toMatchObject({ phase: "verify", status: "cancelled" });
  expect(calls).toHaveLength(1);
});

test("stops work on a progress write failure and retries only storage on a final write failure", async () => {
  const { save, start, wait, calls } = fixture();
  const write = history.writeSetting.bind(history);
  let fault: "progress" | "final" | undefined = "progress";
  history.writeSetting = (key, value) => {
    const card = (value as TaskBoardSnapshot).tasks[0];
    if ((fault === "progress" && card.steps[0]?.status === "running") || (fault === "final" && card.outcome === "ready")) {
      fault = undefined;
      throw new Error("Simulated write failure");
    }
    write(key, value);
  };
  const first = await wait(start(save()).id);
  expect(first.outcome).toBe("failed");
  expect(first.message).toContain("сохранить");
  expect(first.steps[0].status).toBe("failed");
  expect(calls).toHaveLength(0);

  fault = "final";
  const second = await wait(start(save({ workflow: { ...workflow, plan: false } })).id);
  expect(second.outcome).toBe("ready");
  expect(second.steps[0].status).toBe("passed");
  expect(calls).toHaveLength(1);
});

test("conservatively interprets ambiguous review, respects repair count and cost limits", async () => {
  const { save, start, wait, calls } = fixture({ verdicts: ["maybe"] });
  const first = await wait(start(save({ workflow: { ...workflow, reviewerId: "second" } })).id);
  expect(first.outcome).toBe("changes");
  expect(calls).toHaveLength(3);
  const second = await wait(start(save({ workflow: { ...workflow, budgetUsd: 0.1 } })).id);
  expect(second.outcome).toBe("failed");
  expect(second.steps).toHaveLength(1);
  expect(calls).toHaveLength(4);
});

test("cancels in-flight runs, preserves unrelated changes and stops work on project switch", async () => {
  const { api, save, start, wait, list, change, busy } = fixture({ hold: true });
  expect(busy()).toBe(false);
  const active = start(save());
  expect(busy()).toBe(true);
  const next = save({ title: "Another" });
  expect(() => start(next)).toThrow("автопилот");
  expect(() => api["tasks.delete"](ref(active))).toThrow();
  const live = (task: BoardTask) => !!task.steps.at(-1)?.runId;
  await wait(active.id, live);
  api["tasks.cancel"]({ workspacePath: root, id: active.id });
  expect((await wait(active.id)).outcome).toBe("cancelled");
  expect(busy()).toBe(false);
  start(next);
  await wait(next.id, live);
  change(root + "-other");
  expect(list().tasks).toHaveLength(0);
  change(root);
  expect((await wait(next.id)).outcome).toBe("cancelled");
  expect(list().tasks).toHaveLength(2);
});

test("isolates concurrent arena slots by arena ID and verifies in each selected worktree", async () => {
  const { save, start, wait, calls, verifyRuns } = fixture({ checks: [true, true] });
  const draft = (arenaId: string) => save({
    arena: { arenaId, arenaSlotId: "slot-1" },
    workflow: { ...workflow, plan: false, reviewerId: "second", verifyCommand: "check" },
  });
  const one = start(draft("one"));
  expect(() => start(draft("one"))).toThrow("автопилот");
  const two = start(draft("two"));
  expect((await wait(one.id)).outcome).toBe("ready");
  expect((await wait(two.id)).outcome).toBe("ready");
  expect(verifyRuns.map((r) => r.cwd).sort()).toEqual([join(root, "one"), join(root, "two")]);
  expect(calls.filter((input) => input.providerId === "second").every((input) =>
    input.prompt.includes("changes from " + input.arenaId))).toBeTrue();
  const wrong = start(draft("wrong"));
  expect((await wait(wrong.id)).outcome).toBe("failed");
  expect(calls).toHaveLength(4);
});

test("interrupts abandoned work on reload without silently executing anything", () => {
  const { save, calls, list } = fixture();
  const task = save();
  history.writeSetting("task-board:v1:" + root, { revision: 2, templates: [], tasks: [{
    ...task, column: "doing", outcome: "running", steps: [{ phase: "execute", status: "running", startedAt: 0 }],
  }] });
  const recovered = list().tasks[0];
  expect(recovered.outcome).toBe("cancelled");
  expect(recovered.steps[0].status).toBe("cancelled");
  expect(recovered.column).toBe("review");
  expect(list().revision).toBe(3);
  expect(calls).toHaveLength(0);
});
