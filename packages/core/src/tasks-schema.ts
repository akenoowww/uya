import type { TaskRpc } from "@ide/protocol";
import * as z from "zod";

const text = (max: number) => z.string().trim().min(1).max(max).refine((s) => !s.includes("\0"));
const id = text(100);
const model = text(256).refine((s) => !s.startsWith("-") && !/[\x00-\x1f\x7f]/.test(s), "Некорректное имя модели.");
const project = { workspacePath: text(4096) };
const version = { id, revision: z.int().positive() };
const ref = { ...project, ...version };
const workflow = z.strictObject({
  providerId: id.optional(), model: model.optional(),
  reviewerId: id.optional(), reviewerModel: model.optional(),
  mode: z.enum(["read-only", "agent", "review"]), plan: z.boolean(),
  verifyCommand: text(1024).optional(), maxRepairs: z.int().min(0).max(3),
  minutes: z.int().min(1).max(120), budgetUsd: z.number().positive().max(1000).optional(),
}).refine((w) => (!w.model || !!w.providerId) && (!w.reviewerModel || !!w.reviewerId),
  "Для каждой модели нужен провайдер.")
  .refine((w) => !w.reviewerId || (w.mode !== "review" && w.providerId !== w.reviewerId),
  "Для ревью выберите другого провайдера.")
  .refine((w) => w.mode !== "review" || !w.plan, "В режиме ревью план недоступен.")
  .refine((w) => w.mode === "agent" || !w.verifyCommand, "Команды доступны в режиме редактирования.")
  .refine((w) => !w.maxRepairs || (w.mode === "agent" && !!(w.verifyCommand || w.reviewerId)),
    "Для исправлений нужен агент и проверка.");
export const taskSchemas = {
  "tasks.list": z.strictObject(project),
  "tasks.save": z.strictObject({ ...project, previous: z.strictObject(version).optional(), task: z.strictObject({
    title: text(140), description: z.string().trim().max(8000).refine((s) => !s.includes("\0")),
    dependsOn: z.array(id).max(99).refine((ids) => new Set(ids).size === ids.length),
    workflow, arena: z.strictObject({ arenaId: id, arenaSlotId: id }).optional(),
  }) }),
  "tasks.move": z.strictObject({ ...ref, column: z.enum(["todo", "doing", "review", "done"]) }),
  "tasks.delete": z.strictObject(ref),
  "tasks.start": z.strictObject({ ...ref, approved: z.literal(true) }),
  "tasks.cancel": z.strictObject({ ...project, id }),
  "tasks.saveTemplate": z.strictObject({ ...project, name: text(64), workflow }),
  "tasks.deleteTemplate": z.strictObject({ ...project, id }),
} satisfies { [K in keyof TaskRpc]: z.ZodType<TaskRpc[K][0]> };
