import type { IntegrationsRpc } from "@ide/protocol";
import * as z from "zod";

const workspacePath = z.string().min(1).max(4096).refine((value) => !!value.trim() && !value.includes("\0"));
const extension = z.strictObject({
  manifest: z.string().min(1).max(65_536),
  workspacePath: workspacePath.optional(),
});

export const integrationSchemas = {
  "github.repo": z.strictObject({ workspacePath }),
  "github.list": z.strictObject({
    workspacePath,
    repo: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/iu),
    feed: z.enum(["issues", "pulls", "actions"]),
    access: z.enum(["public", "gh"]),
  }),
  "diagnostics.check": z.strictObject({ workspacePath: workspacePath.optional(), refreshProviders: z.boolean().optional() }),
  "extensions.catalog": z.strictObject({}),
  "extensions.inspect": extension,
  "extensions.install": extension,
} satisfies { [K in keyof IntegrationsRpc]: z.ZodType<IntegrationsRpc[K][0]> };
