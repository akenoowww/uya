import { expect, test } from "bun:test";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Provider, RunSummary } from "@ide/protocol";
import {
  AntigravityModelTable,
  formatAntigravityModelName,
  getAntigravityModelFamily,
  partitionAntigravityModels,
} from "./components/AntigravityModelTable";
import {
  classifyRunFailure,
  isAuthFailure,
  isModelFailure,
  isQuotaFailure,
  modelFailureText,
  recoveryModels,
  recoveryProviders,
} from "./modelRecovery";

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

test("authentication failures provide login guidance without falsely offering model swaps", () => {
  const authFailures: RunSummary[] = [
    { ...run, error: "The CLI could not authenticate. Check its sign-in in Terminal and retry." },
    { ...run, error: "HTTP 401 Unauthorized: invalid_api_key" },
    { ...run, error: "User is not logged in. Please sign in to continue." },
    { ...run, error: "Access token has expired" },
  ];

  for (const failure of authFailures) {
    expect(classifyRunFailure(failure)).toBe("authentication");
    expect(isAuthFailure(failure)).toBe(true);
    expect(isQuotaFailure(failure)).toBe(false);
    expect(isModelFailure(failure)).toBe(true);
    expect(modelFailureText(failure, "Codex")).toContain("авторизацию");
    expect(modelFailureText(failure, "Codex")).toContain("терминал");
    expect(recoveryModels(failure, provider)).toEqual([]);
    expect(recoveryProviders(failure, [provider])).toEqual([]);
  }

  const genericCrash: RunSummary = {
    ...run,
    error: "Codex stopped before completing the run. Check login and CLI compatibility in Terminal.",
  };
  expect(classifyRunFailure(genericCrash)).toBeNull();
  expect(isAuthFailure(genericCrash)).toBe(false);
  expect(isModelFailure(genericCrash)).toBe(false);
  expect(modelFailureText(genericCrash)).toBe(genericCrash.error!);
});

test("quota and rate-limit failures offer other available structured providers", () => {
  const activeProviders: Provider[] = [
    provider,
    { id: "claude", name: "Claude", kind: "cli", available: true, structured: true, terminal: true, models: ["claude-sonnet"] },
    { id: "kimi", name: "Kimi", kind: "cli", available: true, structured: true, terminal: true, models: ["kimi-k2"] },
    { id: "qwen", name: "Qwen", kind: "cli", available: true, structured: false, terminal: true, models: [] },
    { id: "gemini", name: "Gemini", kind: "cli", available: false, structured: true, terminal: true, models: [] },
  ];

  const quotaFailure: RunSummary = {
    ...run,
    error: "The provider reported an exhausted quota or unavailable tier limit. Check account limits/billing or select another model or provider.",
  };
  expect(classifyRunFailure(quotaFailure)).toBe("quota");
  expect(isQuotaFailure(quotaFailure)).toBe(true);
  expect(isModelFailure(quotaFailure)).toBe(true);
  expect(modelFailureText(quotaFailure, "Codex")).toContain("квота");
  expect(recoveryModels(quotaFailure, provider)).toEqual([]);
  expect(recoveryProviders(quotaFailure, activeProviders).map((entry) => entry.id)).toEqual(["claude", "kimi"]);

  const rateLimitFailure: RunSummary = {
    ...run,
    error: "The provider rate-limited the run. Wait before retrying or select another provider.",
  };
  expect(classifyRunFailure(rateLimitFailure)).toBe("rate-limit");
  expect(isQuotaFailure(rateLimitFailure)).toBe(true);
  expect(isModelFailure(rateLimitFailure)).toBe(true);
  expect(modelFailureText(rateLimitFailure, "Codex")).toContain("лимит запросов");
  expect(recoveryProviders(rateLimitFailure, activeProviders).map((entry) => entry.id)).toEqual(["claude", "kimi"]);

  const raw429Failure: RunSummary = {
    ...run,
    error: "API error: 429 Too Many Requests (RESOURCE_EXHAUSTED)",
  };
  expect(classifyRunFailure(raw429Failure)).toBe("rate-limit");
  expect(recoveryProviders(raw429Failure, activeProviders).map((entry) => entry.id)).toEqual(["claude", "kimi"]);
});

test("partitionAntigravityModels preserves all 8 live agy 1.6.4 models with zero drops", () => {
  const liveAgyModels = [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ] as const;

  const { elementModels, otherModels } = partitionAntigravityModels(liveAgyModels);

  expect(elementModels.size).toBe(4);
  expect([...elementModels.values()]).toEqual([
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-helium",
    "gemini-4-hydrogen",
  ]);
  expect(otherModels).toEqual([
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]);

  const combined = [...elementModels.values(), ...otherModels];
  expect(combined).toHaveLength(liveAgyModels.length);
  expect(new Set(combined)).toEqual(new Set(liveAgyModels));

  expect(getAntigravityModelFamily("gemini-pro-orchestrator-neon")).toBe("Orchestrator");
  expect(getAntigravityModelFamily("gemini-pro-orchestrator")).toBe("Orchestrator");
  expect(getAntigravityModelFamily("claude-opus-5-5")).toBe("Claude");
  expect(getAntigravityModelFamily("claude-sonnet-5-5")).toBe("Claude");
  expect(getAntigravityModelFamily("gemini-2.5-pro")).toBe("Gemini");

  expect(formatAntigravityModelName("gemini-pro-orchestrator-neon")).toBe("Gemini Pro Orchestrator Neon");
  expect(formatAntigravityModelName("claude-opus-5-5")).toBe("Claude Opus 5.5");
  expect(formatAntigravityModelName("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
});

test("partitionAntigravityModels preserves colliding periodic-element models in otherModels", () => {
  const colliding = ["gemini-3-neon", "gemini-4-neon", "gemini-4-neon"];
  const { elementModels, otherModels } = partitionAntigravityModels(colliding, "gemini-4-neon");

  expect([...elementModels.values()]).toEqual(["gemini-4-neon"]);
  expect(otherModels).toEqual(["gemini-3-neon"]);
});

test("AntigravityModelTable renders periodic models, secondary section, auto default, and refresh controls", () => {
  const liveAgyModels = [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ];
  const html = renderToStaticMarkup(
    createElement(
      MantineProvider,
      null,
      createElement(AntigravityModelTable, {
        models: liveAgyModels,
        selectedModel: "claude-opus-5-5",
        defaultModel: "gemini-pro-orchestrator-neon",
        onSelect: () => undefined,
        onRefresh: () => undefined,
      }),
    ),
  );

  for (const model of liveAgyModels) {
    expect(html).toContain(model);
  }
  expect(html).toContain("Авто (по умолчанию)");
  expect(html).toContain("Обновить");
  expect(html).toContain("Оркестраторы и другие модели");
  expect(html).toContain("Orchestrator");
  expect(html).toContain("Claude");
  expect(html).toContain("Claude Opus 5.5");
  expect(html).toContain("По умолчанию");
});
