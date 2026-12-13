import { expect, test } from "bun:test";
import type { RunDetail } from "@ide/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskRunOutput } from "./TaskLive";
import { RunProgress } from "../components/RunProgress";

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
  expect(html).not.toContain("Запомнить выбор в CLI");
});

test("remembered rules show the actual CLI labels, require selection, and remain distinct in history", () => {
  const saved = { ...request, options: [
    { id: "global", kind: "allow_always" as const, label: "Remember everywhere" },
    { id: "local", kind: "allow_always" as const, label: "Remember in <project>" },
    { id: "deny", kind: "reject_always" as const, label: "Never" },
  ] };
  const data: RunDetail = { ...detail, events: [{ runId: "id", seq: 1, type: "approval_request", request: saved }] };
  const html = render(data);
  expect(html).toContain("Запомнить выбор в CLI");
  expect(html).not.toContain("Разрешить на сеанс");
  expect(html).not.toContain("Разрешить один раз");
  expect(html).toContain("Remember in &lt;project&gt;");
  expect(html).toContain("Remember everywhere");
  expect(html).toContain("Never");
  expect(html).not.toContain("checked=");
  expect(html).toMatch(/disabled="">Подтвердить и запомнить/);
  data.events.push({ runId: "id", seq: 2, type: "approval_resolved", requestId: "pending", source: "user",
    decision: { kind: "reject_always", optionId: "deny" } });
  const progress = renderToStaticMarkup(createElement(RunProgress, { detail: data }));
  expect(progress).toContain("Вы отклонили и сохранили выбор");
  expect(progress).toContain("Never");
  expect(progress).not.toContain("Remember everywhere");
});

test("shows a compact approval hint on active cards without exposing command output", () => {
  const html = render(detail, true);
  expect(html).toContain("Нужно разрешение");
  expect(html).not.toContain("progress");
  expect(html).not.toContain("test");
  expect(render({ ...detail, run: { ...detail.run, status: "cancelled" } })).toBe("");
  expect(render({ ...detail, events: detail.events.slice(0, 2) }, true)).toBe("");
});
