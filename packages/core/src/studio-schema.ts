import * as z from "zod";

const workspacePath = z.string().trim().min(1).max(32768).refine((path) => !path.includes("\0"));
const field = z.string().refine((text) => text.length <= 3000 && !text.includes("\0"));
const project = z.strictObject({ workspacePath });

export const studioSchemas = {
  "memory.get": project,
  "memory.save": project.extend({
    revision: z.int().nonnegative(),
    share: z.boolean(),
    notes: z.strictObject({ architecture: field, conventions: field, pitfalls: field, focus: field }),
  }),
  "studio.activity": project,
};
