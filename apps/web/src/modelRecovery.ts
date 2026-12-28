import type { Provider, RunSummary } from "@ide/protocol";

export type RunFailure = Pick<RunSummary, "status" | "error" | "errorCode" | "model">;

export type RecoveryFailureKind =
  | "model-account"
  | "model-unavailable"
  | "authentication"
  | "quota"
  | "rate-limit";

const previousModelError = "The CLI could not use the selected model. Check model availability or choose another model.";

const authErrorPatterns: readonly RegExp[] = [
  /\bcould not authenticate\b/i,
  /\b(?:401\s+(?:unauthorized|authentication)|(?:http|status(?:[_ ]code)?|api error)"?[:= ]+401)\b/i,
  /\b(?:invalid[_ -](?:api[_ -]key|credentials)|authentication(?: is)?[_ -](?:failed|required|error)|auth[_ -]required|unauthenticated|not authenticated|login required)\b/i,
  /\b(?:could not find|missing|no) (?:an? )?(?:api[_ -]key|authentication credentials)\b/i,
  /\bapi[_ -]key (?:is )?not valid\b/i,
  /\b(?:not (?:logged|signed) in|(?:log|sign) in to (?:continue|use)|please (?:log|sign) in)\b/i,
  /\b(?:(?:expired|missing|invalid) (?:access |refresh )?token|(?:access |refresh )?token (?:has )?expired)\b/i,
  /не удалось пройти авторизацию|не выполнен вход|войдите в аккаунт/i,
];

const quotaErrorPatterns: readonly RegExp[] = [
  /\bexhausted quota\b/i,
  /\b(?:insufficient[_ -]quota|quota[_ -](?:exceeded|exhausted)|payment[_ -]required|(?:usage|billing|credit) (?:limit|quota) (?:reached|exceeded))\b/i,
  /\b(?:(?:http|status(?:[_ ]code)?|api error)"?[:= ]+402|credit balance is depleted)\b/i,
  /\b(?:quota|credits?) (?:has been |have been )?(?:exceeded|exhausted)\b/i,
  /\b(?:exceeded|exhausted) (?:your |the )?(?:current )?(?:quota|credits?)\b/i,
  /\b(?:not available|unavailable) on (?:the )?free tier\b/i,
  /\bupgrade your tier\b/i,
  /исчерпан[аы]? квот|лимит (?:биллинга|тарифа|кредитов)/i,
];

const rateLimitErrorPatterns: readonly RegExp[] = [
  /\brate[_ -]limit(?:ed|[_ -](?:exceeded|error|reached))\b/i,
  /\b(?:(?:http|status(?:[_ ]code)?|api error)"?[:= ]+429|too many requests|resource_exhausted)\b/i,
  /превышен лимит запросов|слишком много запросов/i,
];

export function classifyRunFailure(run: RunFailure): RecoveryFailureKind | null {
  if (run.status !== "failed") return null;
  if (run.errorCode === "model-account") return "model-account";
  if (run.errorCode === "model-unavailable" || run.error === previousModelError) return "model-unavailable";
  const error = run.error?.trim() ?? "";
  if (!error) return null;
  if (authErrorPatterns.some((pattern) => pattern.test(error))) return "authentication";
  if (quotaErrorPatterns.some((pattern) => pattern.test(error))) return "quota";
  if (rateLimitErrorPatterns.some((pattern) => pattern.test(error))) return "rate-limit";
  return null;
}

export function isModelSelectionFailure(run: RunFailure): boolean {
  const kind = classifyRunFailure(run);
  return kind === "model-account" || kind === "model-unavailable";
}

export function isAuthFailure(run: RunFailure): boolean {
  return classifyRunFailure(run) === "authentication";
}

export function isQuotaFailure(run: RunFailure): boolean {
  const kind = classifyRunFailure(run);
  return kind === "quota" || kind === "rate-limit";
}

export function isRateLimitFailure(run: RunFailure): boolean {
  return classifyRunFailure(run) === "rate-limit";
}

export function isRecoverableFailure(run: RunFailure): boolean {
  return classifyRunFailure(run) !== null;
}

export function isModelFailure(run: RunFailure): boolean {
  return isRecoverableFailure(run);
}

export function modelFailureText(run: RunFailure, providerName?: string): string {
  const kind = classifyRunFailure(run);
  if (!kind) return run.error ?? "";
  if (kind === "model-account") {
    const model = run.model || "Выбранная модель";
    return `${model} недоступна в Codex при входе через ChatGPT.`;
  }
  if (kind === "model-unavailable") {
    const model = run.model || "Выбранная модель";
    return `${model} недоступна. Проверьте доступ или выберите другую модель.`;
  }
  if (kind === "authentication") {
    return `Не удалось пройти авторизацию${providerName ? ` в ${providerName}` : ""}. Откройте терминал для входа или проверьте подключения и повторите запрос.`;
  }
  if (kind === "quota") {
    return `Исчерпана квота или лимит тарифа${providerName ? ` (${providerName})` : ""}. Проверьте лимиты аккаунта или переключитесь на другого провайдера.`;
  }
  return `Превышен лимит запросов${providerName ? ` (${providerName})` : ""}. Подождите немного или переключитесь на другого провайдера.`;
}

export function recoveryModels(run: RunSummary, provider?: Provider): string[] {
  if (!isModelSelectionFailure(run) || !provider?.available || !provider.structured || provider.id !== run.providerId) return [];
  const rejected = run.model ?? provider.unlistedConfiguredModel ?? provider.defaultModel;
  return (provider.models ?? []).filter((name) => name !== rejected && name !== provider.unlistedConfiguredModel);
}

export function recoveryProviders(
  run: Pick<RunSummary, "status" | "error" | "errorCode" | "providerId" | "model">,
  providers: readonly Provider[],
): Provider[] {
  if (!isQuotaFailure(run)) return [];
  return providers.filter((entry) => entry.available && entry.structured && entry.id !== run.providerId);
}
