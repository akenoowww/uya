import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalRequest, RunSummary } from "@ide/protocol";
import { History } from "./history";
import { createStudioHandlers, projectMemoryContext } from "./studio";
import { parseRpcParams } from "./validation";

let dir: string;
let db: History;
const workspacePath = "project-a";
const verify = (path: string) => {
  if (path !== workspacePath) throw Error("workspace changed");
  return path;
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "uya-memory-"));
  db = new History(dir);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("project memory is local, opt-in, scoped, revision checked and survives reopening", () => {
  const api = createStudioHandlers(db, verify);
  const empty = api["memory.get"]({ workspacePath });
  const notes = { ...empty.notes, architecture: "Separate UI and core", conventions: "Use TypeScript" };
  const input = { workspacePath, revision: 0, share: false, notes };
  const saved = api["memory.save"](parseRpcParams("memory.save", input));
  expect(saved.revision).toBe(1);
  expect(projectMemoryContext(db, workspacePath)).toEqual([]);
  expect(() => api["memory.save"](input)).toThrow(/другом окне/);
  expect(() => api["memory.save"]({ ...input, workspacePath: "project-b" })).toThrow(/changed/);
  const shared = api["memory.save"]({ ...input, revision: 1, share: true });
  db.close();
  db = new History(dir);
  expect(createStudioHandlers(db, verify)["memory.get"]({ workspacePath })).toEqual(shared);
  expect(projectMemoryContext(db, workspacePath)[0].text).toContain("Separate UI and core");
  expect(projectMemoryContext(db, "project-b")).toEqual([]);
  expect(() => parseRpcParams("memory.save", { ...input, notes: { ...notes, focus: "x".repeat(3001) } })).toThrow();
  expect(() => parseRpcParams("memory.save", { ...input, notes: { ...notes, pitfalls: "x\0" } })).toThrow();
  expect(() => parseRpcParams("memory.save", { ...input, share: "yes" })).toThrow();
  expect(() => parseRpcParams("memory.get", {})).toThrow();
});

test("activity never returns another project, hidden reasoning or raw tool output and clears approvals", () => {
  const api = createStudioHandlers(db, verify);
  const run: RunSummary = {
    id: "one", conversationId: "chat", status: "running", startedAt: 1, providerId: "agent", prompt: "Test",
  };
  db.create(run, { prompt: run.prompt }, workspacePath);
  db.create({ ...run, id: "two", prompt: "private" }, { prompt: "private" }, "project-b");
  const request: ApprovalRequest = {
    requestId: "abc", runId: run.id, title: "Approve", toolKind: "read", toolName: "Read", options: [], createdAt: 2,
  };
  db.append(run.id, { type: "thinking", text: "private" });
  db.append(run.id, { type: "tool", text: "private", meta: { name: "Read", kind: "read", status: "done", output: "private" } });
  db.append(run.id, { type: "approval_request", request });
  const feed = () => api["studio.activity"]({ workspacePath });
  expect(feed()).toHaveLength(1);
  expect(feed()[0].approvals).toEqual([request]);
  expect(feed()[0].tool).toBe("Read");
  expect(JSON.stringify(feed())).not.toContain("private");
  db.append(run.id, { type: "approval_resolved", requestId: request.requestId, decision: "reject" });
  expect(feed()[0].approvals).toHaveLength(0);
  db.append(run.id, { type: "status", run: { ...run, finishedAt: 3, status: "cancelled" } });
  expect(feed()[0].status).toBe("cancelled");
  expect(feed()[0].tool).toBeUndefined();
  expect(() => api["studio.activity"]({ workspacePath: "project-b" })).toThrow();
});
