import type { CapabilityPack } from "@ide/protocol";
import { validateCapabilityUrl } from "./capability-hub";
import { parseRpcParams, RpcError } from "./validation";

function lookup(
  id: string, name: string, description: string, url: string, inputs: Record<string, string>,
): CapabilityPack {
  return {
    id, name, description, domain: "code", kind: "rest", enabled: false,
    requiresApproval: true, secretKeys: [],
    rest: {
      method: "GET", url, outputKind: "json",
      inputSchema: Object.entries(inputs).map(([name, description]) => ({ name, description, type: "string", required: true })),
    },
  };
}

export const extensionCatalog = [
  lookup("npm-package", "npm", "Проверить последнюю версию пакета, лицензию и зависимости.",
    "https://registry.npmjs.org/{{package}}/latest", { package: "Имя пакета, например zod" }),
  lookup("github-project", "GitHub", "Получить описание проекта, основной язык и статистику репозитория.",
    "https://api.github.com/repos/{{owner}}/{{repository}}", { owner: "Владелец", repository: "Репозиторий" }),
  lookup("pypi-package", "PyPI", "Найти Python-пакет и требования к версии интерпретатора.",
    "https://pypi.org/pypi/{{package}}/json", { package: "Имя пакета, например requests" }),
  lookup("npm-weekly", "npm Downloads", "Узнать число загрузок пакета за последнюю неделю.",
    "https://api.npmjs.org/downloads/point/last-week/{{package}}", { package: "Имя пакета, например react" }),
];

function validateEndpoint(template: string) {
  if (/[{}]/u.test(/^https?:\/\/[^/?#]+/iu.exec(template)?.[0] ?? "")) {
    throw new RpcError(-32602, "Укажите точный адрес сервера без переменных в имени хоста.");
  }
  validateCapabilityUrl(template, true);
}

export function inspectExtension(manifest: string): CapabilityPack {
  if (Buffer.byteLength(manifest, "utf8") > 65_536) throw new RpcError(-32602, "Размер JSON превышает 64 КБ.");
  let data: unknown;
  try {
    data = JSON.parse(manifest.replace(/^\uFEFF/u, ""));
  } catch {
    throw new RpcError(-32602, "Не удалось разобрать JSON. Проверьте кавычки и запятые.");
  }

  const { pack } = parseRpcParams("capabilities.save", { pack: data });
  if (pack.builtin || (pack.scope && pack.scope !== "global")) {
    throw new RpcError(-32602, "Встроенные и проектные пакеты нельзя импортировать как глобальные.");
  }
  if (pack.kind === "rest") {
    if (!pack.rest || pack.mcp) throw new RpcError(-32602, "Для REST требуется только конфигурация rest.");
    validateEndpoint(pack.rest.url);
    if (pack.rest.poll) validateEndpoint(pack.rest.poll.urlTemplate);
  } else if (pack.kind === "mcp-http") {
    if (!pack.mcp?.url || pack.mcp.command || pack.mcp.args?.length || pack.rest) {
      throw new RpcError(-32602, "Для MCP по HTTP укажите адрес сервера без команды запуска.");
    }
    validateEndpoint(pack.mcp.url);
  } else if (!pack.mcp?.command || pack.mcp.url || pack.rest || pack.mcp.headers) {
    throw new RpcError(-32602, "Для локального MCP укажите команду без HTTP-настроек.");
  }

  for (const [name, value] of Object.entries(pack.rest?.headers ?? pack.mcp?.headers ?? {})) {
    if (/^(?:authorization|proxy-authorization|cookie|x-api-key|api-key)$/iu.test(name)) {
      const key = /^(?:Bearer |Basic |Key )?\{\{\s*([A-Z][A-Z0-9_]+)\s*\}\}$/iu.exec(value)?.[1];
      if (!key || !pack.secretKeys.includes(key)) {
        throw new RpcError(-32602, "Вместо ключа в заголовке укажите шаблон {{API_KEY}} и объявите его в secretKeys.");
      }
    }
  }
  // Imports cannot enable tools, inherit a forged vault state or bypass approval.
  delete pack.configuredSecrets;
  return { ...pack, scope: "global", builtin: false, enabled: false, requiresApproval: true };
}
