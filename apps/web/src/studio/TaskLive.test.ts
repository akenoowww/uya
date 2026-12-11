import { expect, test } from "bun:test";
import type { RunDetail } from "@ide/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskRunOutput } from "./TaskLive";

const request = {
  requestId: "pending", runId: "id", toolName: "test", toolKind: "shell" as const,
  title: "Подтвердить проверку", command: "test <script>", options: [{ kind: "allow_once" as const, id: "yes", label: "Allow once" }], createdAt: 0,
};
const detail: RunDetail = {
  run: { id: "id", providerId: "worker", status: "running", startedAt: 0, prompt: "task" },
  events: [
    { runId: "id", seq: 1, type: "approval_request", request: { ...request, requestId: "resolved", title: "old" } },
    { runId: "id", seq: 2, type: "approval_resolved", requestId: "resolved", decision: "reject" },
    { runId: "id", seq: 3, type: "thinking", text: "internal" },
    { runId: "id", seq: 4, type: "text", text: "progress" },
    { runId: "id", seq: 5, type: "approval_request", request },
  ],
};

function render(data: RunDetail, compact = false) {
  return renderToStaticMarkup(createElement(TaskRunOutput, { detail: data, compact, respond: async () => {} }));
}

test("shows only pending approvals and escapes command content in the task panel", () => {
  const html = render(detail);
  expect(html).toContain("Разрешить один раз");
  expect(html).toContain("Отклонить");
  expect(html).toContain("test &lt;script&gt;");
  expect(html).toContain("progress");
  expect(html).not.toContain("old");
  expect(html).not.toContain("internal");
  expect(html).not.toContain("<script>");
});

test("shows a compact approval hint on active cards without exposing command output", () => {
  const html = render(detail, true);
  expect(html).toContain("Нужно разрешение");
  expect(html).not.toContain("progress");
  expect(html).not.toContain("test");
  expect(render({ ...detail, run: { ...detail.run, status: "cancelled" } })).toBe("");
  expect(render({ ...detail, events: detail.events.slice(0, 2) }, true)).toBe("");
});
