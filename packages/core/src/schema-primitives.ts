import * as z from "zod";

export const MAX_WORKSPACE_PATH_LENGTH = 4096;

export function nonEmptyNoNull(max: number, label?: string) {
  const error = label
    ? `${label} must be nonempty text of at most ${max} characters without NUL.`
    : "Use nonempty text without NUL characters.";
  // Match UTF-16 limits; Zod's string length checks count Unicode code points.
  return z.string({ error }).min(1, { error }).refine(
    (value) => value.length <= max && !value.includes("\0") && value.trim() !== "",
    { error },
  );
}

export function textNoNull(max: number, label?: string) {
  const error = label
    ? `${label} must be text of at most ${max} characters without NUL.`
    : `Use text of at most ${max} characters without NUL characters.`;
  return z.string({ error }).refine(
    (value) => value.length <= max && !value.includes("\0"),
    { error },
  );
}

export const workspacePath = nonEmptyNoNull(MAX_WORKSPACE_PATH_LENGTH, "Project path");

export function safeModelName(error = "Invalid model name.") {
  return nonEmptyNoNull(256, "Model").refine(
    (value) => !value.startsWith("-") && !/[\x00-\x1f\x7f]/.test(value),
    { error },
  );
}

export function entityId(label: string) {
  return nonEmptyNoNull(100, label).regex(/^[A-Za-z0-9_-]+$/, {
    error: `Invalid ${label.toLowerCase()}.`,
  });
}

export const effortLevel = z.enum(
  ["minimal", "low", "medium", "high", "xhigh", "max"],
  { error: "Unknown effort level." },
);

export const executionMode = z.enum(
  ["isolated", "read-only", "agent"],
  { error: "Unknown execution mode." },
);

export const capabilityDomain = z.enum(
  ["code", "webdev", "text", "vision", "search", "audio", "image", "video"],
  { error: "Unknown capability domain." },
);
