import * as z from "zod";
import { textNoNull, workspacePath } from "./schema-primitives";

const field = textNoNull(3000);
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
