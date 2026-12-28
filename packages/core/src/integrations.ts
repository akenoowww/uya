import type { CapabilityPack, DiagnosticCheck, DiagnosticReport, IntegrationsRpc } from "@ide/protocol";
import type { CapabilityHub } from "./capability-hub";
import { runCliDoctor } from "./cli-doctor";
import { gitStatus } from "./git";
import { extensionCatalog, inspectExtension } from "./integrations-extensions";
import {
  checkoutGitHubPr, createGitHubPr, getGitHubItemDetail, getGitHubRunLog, listGitHub, readGitHubRepo,
} from "./integrations-github";
import type { Providers } from "./providers";
import { RpcError } from "./validation";
import { discoverVerifyPresets } from "./verify";

interface Services {
  requireRoot: (requested: string) => string;
  capabilities: Pick<CapabilityHub, "list" | "save">;
  providers: Pick<Providers, "list">;
}

type Handlers = {
  [K in keyof IntegrationsRpc]: (params: IntegrationsRpc[K][0]) => IntegrationsRpc[K][1] | Promise<IntegrationsRpc[K][1]>;
};

async function projectChecks(root: string): Promise<DiagnosticCheck[]> {
  const checks: DiagnosticCheck[] = [];
  const [git, verify] = await Promise.allSettled([gitStatus(root), discoverVerifyPresets(root)]);
  if (git.status === "rejected") {
    checks.push({ group: "project", status: "error", label: "Git", detail: "Не удалось прочитать состояние репозитория. Проверьте доступ к каталогу.", action: "terminal" });
  } else if (git.value.isRepo) {
    const { branch, ahead, behind, changes } = git.value;
    const parts = [branch || "HEAD без ветки", changes.length ? "Изменений: " + changes.length : "Чистая рабочая копия"];
    if (ahead || behind) parts.push("↑ " + (ahead ?? 0) + "   ↓ " + (behind ?? 0));
    checks.push({ group: "project", status: behind || !branch ? "warning" : "ok", label: "Репозиторий", detail: parts.join(" · "), action: "git" });
  } else {
    checks.push({ group: "project", status: "info", label: "Репозиторий", detail: "Git не обнаружил доступный репозиторий в папке проекта." });
  }

  if (verify.status === "rejected") {
    checks.push({ group: "project", status: "error", label: "Команды проверки", detail: "Проверьте доступ к файлам проекта." });
  } else if (!verify.value.length) {
    checks.push({ group: "project", status: "info", label: "Команды проверки", detail: "Стандартные команды сборки и тестов не найдены." });
  } else {
    const commands = verify.value.map(({ command }) => command);
    checks.push({ group: "project", status: "ok", label: "Команды проверки", detail: commands.join(" · ") });
    const tools = [...new Set(commands.map((command) => command.split(" ")[0]))];
    const missing = tools.filter((tool) => !Bun.which(tool));
    checks.push({ group: "project", status: missing.length ? "warning" : "ok", label: "Инструменты проекта",
      detail: missing.length ? "Не найдены в PATH: " + missing.join(", ") : "Доступны в PATH: " + tools.join(", "), action: missing.length ? "terminal" : undefined });
  }
  return checks;
}

async function diagnostics({ requireRoot, providers, capabilities }: Services, params: IntegrationsRpc["diagnostics.check"][0]): Promise<DiagnosticReport> {
  const root = params.workspacePath === undefined ? undefined : requireRoot(params.workspacePath);
  const git = !!Bun.which("git");
  const gh = !!Bun.which("gh");
  const checks: DiagnosticCheck[] = [
    { group: "environment", label: "Ядро Uya", status: "ok", detail: process.platform + " · " + process.arch + " · Bun " + Bun.version },
    { group: "environment", label: "Git", status: git ? "ok" : "warning", detail: git ? "Доступен в PATH" : "Установите Git и добавьте его в PATH." },
    { group: "environment", label: "GitHub CLI", status: gh ? "ok" : "info",
      detail: gh ? "Доступен в PATH. Авторизация не проверялась." : "Не найден в PATH. Нужен для закрытых репозиториев." },
  ];
  if (root) checks.push(...await projectChecks(root));
  else checks.push({ group: "project", status: "info", label: "Папка проекта", detail: "Откройте проект, чтобы проверить Git и инструменты сборки.", action: "project" });

  try {
    const packs = await capabilities.list(root);
    const active = packs.filter(({ enabled }) => enabled);
    const missing = active.filter((pack) => pack.secretKeys.some((key) => !pack.configuredSecrets?.includes(key)));
    checks.push({ group: "connections", label: "Расширения", status: missing.length ? "warning" : active.length ? "ok" : "info",
      detail: missing.length ? "Нужны ключи: " + missing.map(({ name }) => name).join(", ") : "Включено " + active.length + " из " + packs.length,
      action: "capabilities" });
  } catch {
    checks.push({ group: "connections", label: "Расширения", status: "error", detail: "Не удалось прочитать список пакетов.", action: "capabilities" });
  }
  if (params.refreshProviders) {
    try {
      const all = await providers.list(true);
      const available = all.filter((provider) => provider.available);
      checks.push({ group: "connections", label: "Провайдеры", status: available.length ? "ok" : "warning",
        detail: available.length ? "Доступны: " + available.map(({ name }) => name).join(", ") : "Добавьте провайдера или запустите локальную модель.", action: "providers" });
    } catch {
      checks.push({ group: "connections", label: "Провайдеры", status: "error", detail: "Не удалось обновить список моделей.", action: "providers" });
    }
  } else {
    checks.push({ group: "connections", label: "Провайдеры", status: "info", detail: "Поиск моделей пропущен.", action: "providers" });
  }
  return { checks, checkedAt: Date.now() };
}

export function createIntegrationHandlers(services: Services): Handlers {
  const { requireRoot, capabilities } = services;
  const pending = new Set<string>();

  async function prepare(params: IntegrationsRpc["extensions.inspect"][0], save: boolean): Promise<CapabilityPack> {
    const pack = inspectExtension(params.manifest);
    const root = params.workspacePath === undefined ? undefined : requireRoot(params.workspacePath);
    if (pending.has(pack.id)) throw new RpcError(-32009, "Пакет уже устанавливается.");
    if (save) pending.add(pack.id);
    try {
      const packs = await capabilities.list(root);
      if (packs.some((entry) => entry.id === pack.id)) throw new RpcError(-32009, "Идентификатор занят. Выберите другой ID пакета.");
      if (params.workspacePath !== undefined) requireRoot(params.workspacePath);
      return save ? await capabilities.save(pack) : pack;
    } finally {
      if (save) pending.delete(pack.id);
    }
  }
  return {
    "github.repo": ({ workspacePath }) => readGitHubRepo(requireRoot(workspacePath)),
    "github.list": (params) => listGitHub(requireRoot(params.workspacePath), params),
    "github.itemDetail": (params) => getGitHubItemDetail(requireRoot(params.workspacePath), params),
    "github.runLog": (params) => getGitHubRunLog(requireRoot(params.workspacePath), params),
    "github.checkoutPr": (params) => checkoutGitHubPr(requireRoot(params.workspacePath), params),
    "github.createPr": (params) => createGitHubPr(requireRoot(params.workspacePath), params),
    "diagnostics.check": (params) => diagnostics(services, params),
    "diagnostics.cliDoctor": ({ ids }) => runCliDoctor({ ids }),
    "extensions.catalog": () => structuredClone(extensionCatalog),
    "extensions.inspect": (params) => prepare(params, false),
    "extensions.install": (params) => prepare(params, true),
  };
}
