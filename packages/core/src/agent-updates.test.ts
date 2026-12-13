import { expect, test } from "bun:test";
import { commandUpdate, planUpdate, usageUpdate } from "./agent-updates";
import { reviewApproval } from "./approval-review";
import type { AdapterApprovalPrompt } from "./provider-adapter";
import type { Provider, RunSummary } from "@ide/protocol";

test("normalizes Claude, Codex and ACP checklists and rejects malformed usage and commands", () => {
  expect(planUpdate([{ content: "Read", status: "completed" }, { text: "Write", completed: false },
    { step: "Test", status: "inProgress" }, null])).toEqual({
    type: "agent_plan", entries: [{ text: "Read", status: "completed" },
      { text: "Write", status: "pending" }, { text: "Test", status: "in_progress" }],
  });
  expect(planUpdate([{ text: "" }])).toBeUndefined();
  expect(commandUpdate(["review", { name: "/review" }, { name: "fix", input: { hint: "file" } },
    "bad name", "--unsafe", "x\nother"], ["work", "work", "a|b"], ["code-check"])).toEqual({
    type: "native_commands", commands: [{ name: "review" }, { name: "fix", hint: "file" }], agents: ["work"], skills: ["code-check"],
  });
  expect(usageUpdate({ used: 90, size: 1000, cost: { amount: 0.05, currency: "USD" } })).toEqual(
    { type: "usage_update", used: 90, size: 1000, cost: { amount: 0.05, currency: "USD" } });
  for (const size of [0, -1, NaN, Infinity, "12"]) expect(usageUpdate({ used: 12, size })).toBeUndefined();
});

const run: RunSummary = { id: "id", startedAt: 1, providerId: "antigravity", prompt: "test", status: "running" };
const provider: Provider = { id: run.providerId, kind: "cli", name: "test", available: true, structured: true, terminal: true,
  supportedModes: ["agent", "isolated"] };
const action: AdapterApprovalPrompt = {
  toolName: "cli", toolKind: "shell", title: "status", command: "git status",
  options: [{ id: "once", label: "Allow", kind: "allow_once" }],
};

test("ambiguous, stalled, or tool-using reviews go back to manual approval", async () => {
  const signal = new AbortController().signal;
  for (const text of ["", "OK", "ALLOW and save", "probably safe", "ASK", "allow"]) {
    expect((await reviewApproval(provider, run, action, signal, async ({ output }) => {
      output.emit("text", text);
      return {};
    })).decision).toBeUndefined();
  }
  const result = await reviewApproval(provider, run, action, signal, async ({ output }) => {
    output.emit("tool", "unexpected");
    output.emit("text", "ALLOW");
    return {};
  });
  expect(result.decision).toBeUndefined();
  const verdict = await reviewApproval(provider, run, action, signal, () => new Promise(() => {}), 10);
  expect(verdict.decision).toBeUndefined();
  const denied = await reviewApproval(provider, run, action, signal, async ({ output }) => {
    output.emit("text", "DENY");
    return {};
  });
  expect(denied.decision).toBe("reject");
});
