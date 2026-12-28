import type { IntegrationsRpc } from "@ide/protocol";
import * as z from "zod";
import { nonEmptyNoNull, textNoNull, workspacePath } from "./schema-primitives";

const extension = z.strictObject({
  manifest: z.string().min(1).max(65_536),
  workspacePath: workspacePath.optional(),
});

const gitHubItemNumber = z.int({ error: "GitHub item number must be a positive integer." })
  .min(1, { error: "GitHub item number must be a positive integer." })
  .max(1_000_000_000, { error: "GitHub item number is out of range." });

const gitHubRunId = z.int({ error: "GitHub run ID must be a positive integer." })
  .min(1, { error: "GitHub run ID must be a positive integer." })
  .max(Number.MAX_SAFE_INTEGER, { error: "GitHub run ID is out of range." });

const baseBranch = nonEmptyNoNull(256, "Base branch").refine(
  (value) => !value.startsWith("-") && !/[\s~^:?*[\]\\]|\.\.|@\{|\/\/|\/$|\.$|\.lock$/u.test(value),
  { error: "Invalid Git branch name." },
);

const doctorId = nonEmptyNoNull(64, "CLI ID").regex(/^[a-z0-9][a-z0-9_-]*$/u, {
  error: "Invalid CLI identifier.",
});

export const integrationSchemas = {
  "github.repo": z.strictObject({ workspacePath }),
  "github.list": z.strictObject({
    workspacePath,
    repo: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/iu),
    feed: z.enum(["issues", "pulls", "actions"]),
    access: z.enum(["public", "gh"]),
  }),
  "github.itemDetail": z.strictObject({
    workspacePath,
    kind: z.enum(["issue", "pull"]),
    number: gitHubItemNumber,
    includeDiff: z.boolean().optional(),
  }),
  "github.runLog": z.strictObject({
    workspacePath,
    runId: gitHubRunId,
  }),
  "github.checkoutPr": z.strictObject({
    workspacePath,
    number: gitHubItemNumber,
  }),
  "github.createPr": z.strictObject({
    workspacePath,
    title: nonEmptyNoNull(256, "Pull request title"),
    body: textNoNull(65_536, "Pull request body"),
    base: baseBranch.optional(),
    draft: z.boolean().optional(),
  }),
  "diagnostics.check": z.strictObject({ workspacePath: workspacePath.optional(), refreshProviders: z.boolean().optional() }),
  "diagnostics.cliDoctor": z.strictObject({
    ids: z.array(doctorId).max(24).optional(),
  }),
  "extensions.catalog": z.strictObject({}),
  "extensions.inspect": extension,
  "extensions.install": extension,
} satisfies { [K in keyof IntegrationsRpc]: z.ZodType<IntegrationsRpc[K][0]> };
