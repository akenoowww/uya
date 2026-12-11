import type { Provider, RunSummary } from "@ide/protocol";

type RunFailure = Pick<RunSummary, "status" | "error" | "errorCode" | "model">;

const previousModelError = "The CLI could not use the selected model. Check model availability or choose another model.";

export function isModelFailure(run: RunFailure): boolean {
  return run.status === "failed" && (run.errorCode === "model-account" || run.errorCode === "model-unavailable"
    || run.error === previousModelError);
}

export function modelFailureText(run: RunFailure): string {
  if (!isModelFailure(run)) return run.error ?? "";
  const model = run.model || "Выбранная модель";
  return run.errorCode === "model-account"
    ? `${model} недоступна в Codex при входе через ChatGPT.`
    : `${model} недоступна. Проверьте доступ или выберите другую модель.`;
}

export function recoveryModels(run: RunSummary, provider?: Provider): string[] {
  if (!isModelFailure(run) || !provider?.available || !provider.structured || provider.id !== run.providerId) return [];
  const rejected = run.model ?? provider.unlistedConfiguredModel ?? provider.defaultModel;
  return (provider.models ?? []).filter((name) => name !== rejected && name !== provider.unlistedConfiguredModel);
}
