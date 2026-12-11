import { expect, test } from "bun:test";
import type { Provider, RunSummary } from "@ide/protocol";
import { isModelFailure, modelFailureText, recoveryModels } from "./modelRecovery";

const provider: Provider = {
  id: "codex", name: "Codex", kind: "cli", available: true, structured: true, terminal: true,
  defaultModel: "live", unlistedConfiguredModel: "desktop", models: ["live", "other"],
};
const run: RunSummary = {
  id: "1", providerId: "codex", status: "failed", startedAt: 1, prompt: "test",
  error: "The CLI could not use the selected model. Check model availability or choose another model.",
};

test("existing failed runs offer the corrected default without selecting a different provider", () => {
  expect(isModelFailure(run)).toBe(true);
  expect(modelFailureText(run)).toContain("недоступна");
  expect(recoveryModels(run, provider)).toEqual(["live", "other"]);
  expect(recoveryModels(run, { ...provider, id: "different" })).toEqual([]);
  expect(recoveryModels({ ...run, error: "Other issue" }, provider)).toEqual([]);
});

test("account restrictions offer only alternatives to the failed model", () => {
  const failure = { ...run, errorCode: "model-account" as const, model: "live" };
  expect(modelFailureText(failure)).toContain("ChatGPT");
  expect(recoveryModels(failure, provider)).toEqual(["other"]);
  expect(recoveryModels(failure, { ...provider, available: false })).toEqual([]);
});
