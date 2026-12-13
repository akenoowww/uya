import { expect, test } from "bun:test";
import type { Provider } from "@ide/protocol";
import { modelOptions } from "./modelCatalog";

const agy: Provider = {
  id: "antigravity", name: "Antigravity", kind: "cli", available: true, structured: true, terminal: true,
  models: ["gemini-4-neon", "gemini-4-neon-preview", "gemini-4-flash", "orchestrator", "gemini-4-flash"],
};
const local: Provider = { ...agy, kind: "runtime", name: "Local", id: "local", models: ["local/fast", "neon"] };
const providers = [agy, local];

test("all CLI models including duplicate elements, non-elements and the configured ID are selectable", () => {
  const choices = modelOptions(providers, agy, agy.id, "pinned", "");
  expect(choices.map((o) => o.model)).toEqual([undefined, "gemini-4-neon", "gemini-4-neon-preview",
    "gemini-4-flash", "orchestrator", "pinned"]);
  expect(modelOptions(providers, local, agy.id, "pinned", "").map((o) => o.model)).toEqual(local.models!);
});

test("model search covers providers, prioritizes exact IDs and scopes manual IDs to the selected CLI", () => {
  const matches = modelOptions(providers, agy, agy.id, undefined, "NEON");
  expect(matches[0]).toEqual({ provider: local, model: "neon" });
  expect(matches.some((item) => item.custom)).toBe(false);
  expect(modelOptions(providers, agy, agy.id, undefined, "antigravity flash")).toEqual([{ provider: agy, model: "gemini-4-flash" }]);
  expect(modelOptions(providers, agy, agy.id, undefined, "vendor/new:beta")).toEqual([{ provider: agy, model: "vendor/new:beta", custom: true }]);
  expect(modelOptions(providers, local, agy.id, undefined, "new-id")).toEqual([]);
  for (const invalid of ["--flag", "two words", "m\u0000id", "m".repeat(257)]) {
    expect(modelOptions(providers, agy, undefined, undefined, invalid)).toEqual([]);
  }
});

test("a provider without a model list can be found by name, and a model prefix can be used explicitly", () => {
  const empty = { ...agy, id: "qwen", name: "Qwen Code", models: [] };
  expect(modelOptions([...providers, empty], agy, agy.id, undefined, "Qwen Code")).toEqual([{ provider: empty }]);
  expect(modelOptions([agy], agy, agy.id, undefined, "gemini-4").at(-1))
    .toEqual({ provider: agy, model: "gemini-4", custom: true });
  expect(modelOptions([agy], agy, agy.id, undefined, "auto")).toEqual([{ provider: agy }]);
});
