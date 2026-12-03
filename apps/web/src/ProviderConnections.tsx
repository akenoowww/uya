import { useState } from "react";
import { ActionIcon, Alert, Button, Group, Menu } from "@mantine/core";
import {
  ArrowClockwise, ArrowSquareOut, Check, DotsThree, PencilSimple, Plus, TerminalWindow, Trash,
} from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { ProviderIcon } from "./components/ProviderIcon";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { resolveLeadProvider } from "./workbenchStore";
import "./providerConnections.css";

interface Props {
  providers: Provider[];
  busy: boolean;
  rpcAvailable: boolean;
  onRefresh: () => void;
  onCreate: () => void;
  onEdit: (provider: Provider) => void;
  onRemove: (provider: Provider) => void;
  onClose: () => void;
}

const setupGuides: Readonly<Record<string, string | undefined>> = {
  codex: "https://github.com/openai/codex",
  claude: "https://code.claude.com/docs/en/quickstart",
  antigravity: "https://antigravity.google/docs/getting-started?tab=cli",
  gemini: "https://github.com/google-gemini/gemini-cli",
  "gemini-api": "https://github.com/google-gemini/gemini-api-cli",
  qwen: "https://github.com/QwenLM/qwen-code",
  opencode: "https://opencode.ai/docs/",
  kimi: "https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started",
  ollama: "https://docs.ollama.com/quickstart",
  lmstudio: "https://lmstudio.ai/docs/developer/core/server",
  llamacpp: "https://github.com/ggml-org/llama.cpp",
  mlx: "https://github.com/ml-explore/mlx-lm",
};

const runtimeAddresses: Readonly<Record<string, string | undefined>> = {
  ollama: "127.0.0.1:11434",
  lmstudio: "127.0.0.1:1234",
  llamacpp: "127.0.0.1:9931 или 127.0.0.1:8080",
  mlx: "127.0.0.1:8080",
};

function describeProvider(provider: Provider) {
  if (provider.kind === "runtime") {
    if (provider.structured) return `Сервер отвечает · доступно моделей: ${provider.models?.length ?? 0}`;
    return provider.command ? "CLI найден · локальные модели не обнаружены" : "Локальные модели не обнаружены";
  }
  if (!provider.available) {
    const command = provider.configuredCommand ?? (provider.id === "antigravity" ? "agy" : provider.id);
    return `Команда ${command} не найдена`;
  }
  if (provider.structured) return `CLI найден · ${provider.terminal ? "чат и терминал" : "чат"}`;
  return "CLI найден · только терминал";
}

function providerHelp(provider: Provider): string {
  if (provider.kind === "runtime" && !provider.structured) {
    const address = runtimeAddresses[provider.id];
    return `Запустите локальный сервер с моделью${address ? ` на ${address}` : ""} и обновите список.`;
  }
  if (provider.detail === "System-managed Gemini settings use the interactive terminal." ||
      provider.detail === "System or legacy OpenCode configuration is available in the interactive terminal.") {
    return "Текущую конфигурацию поддерживает интерактивный терминал.";
  }
  if (provider.id === "opencode" && provider.available) return "Сохранённые профили OpenCode доступны в его терминале. Чат Uya использует авторизацию из окружения CLI.";
  if (provider.id === "kimi" && provider.available) return "Диалог с Kimi Code ведётся в его собственном терминале.";
  if (provider.id.startsWith("custom-") && !provider.available) return "Проверьте команду или укажите абсолютный путь в настройках этого CLI.";
  if (provider.id.startsWith("custom-") && provider.structuredArgs !== undefined && !provider.structured) {
    return "Структурированный режим недоступен на этом компьютере.";
  }
  return "";
}

export function ProviderConnections({ providers, busy, rpcAvailable, onRefresh, onCreate, onEdit, onRemove, onClose }: Props) {
  const { setLeadProvider, openProviderTerminal, openExternalUrl } = useWorkbench();
  const providersReady = useWorkbenchState((state) => state.providersReady);
  const leadId = useWorkbenchState((state) => state.leadProviderId);
  const [terminalError, setTerminalError] = useState("");
  const detected = providers.filter((provider) => provider.available);
  const missing = providers.filter((provider) => !provider.available);
  const effectiveLead = resolveLeadProvider(providers, leadId);
  const disabled = busy || !rpcAvailable;

  function refresh() {
    setTerminalError("");
    onRefresh();
  }

  function showTerminal(provider: Provider) {
    if (openProviderTerminal(provider.id)) onClose();
    else setTerminalError(`Не удалось открыть ${provider.name}. Обновите список подключений и повторите попытку.`);
  }

  function row(provider: Provider) {
    const current = provider.id === effectiveLead?.id;
    const pinned = current && leadId === provider.id;
    const custom = provider.id.startsWith("custom-");
    const help = providerHelp(provider);
    const guide = setupGuides[provider.id];
    const capabilities = [
      provider.supportedModes?.includes("agent") ? "Изменения в проекте" : provider.supportedModes?.includes("read-only") ? "Чтение проекта" : null,
      provider.supportsImageInput ? "Изображения" : null,
      provider.supportsDocumentInput ? "PDF" : null,
      provider.supportsPersistentSession ? "Продолжение сессии CLI" : null,
    ].filter(Boolean);
    return (
      <li key={provider.id} className="connection-row">
        <ProviderIcon providerId={provider.id} size={20} framed={false} />
        <div className="connection-info">
          <strong>{provider.name}</strong>
          <small title={provider.command}>
            {describeProvider(provider)}{current && !pinned ? " · ведущий по умолчанию" : ""}
          </small>
          {help && <small>{help}</small>}
          {provider.available && (provider.command || provider.defaultModel || capabilities.length > 0) && (
            <details className="connection-capabilities">
              <summary>Подробности</summary>
              {provider.command && <small>Исполняемый файл · <code>{provider.command}</code></small>}
              {provider.defaultModel && <small>Модель по умолчанию · {provider.defaultModel}</small>}
              {capabilities.length > 0 && <small>{capabilities.join(" · ")}</small>}
            </details>
          )}
        </div>
        <div className="connection-actions">
          {provider.available && provider.structured && (
            pinned ? (
              <span className="connection-current" title="Ведущий провайдер в агентском виде">
                <Check size={13} weight="bold" aria-hidden="true" /> Ведущий
              </span>
            ) : (
              <Button size="compact-xs" variant="default" disabled={disabled}
                title={current ? "Сейчас выбран автоматически. Нажмите, чтобы сохранить выбор." : "Сделать ведущим провайдером в агентском виде"}
                aria-label={`Выбрать ${provider.name} ведущим`} onClick={() => setLeadProvider(provider.id)}>
                Выбрать ведущим
              </Button>
            )
          )}
          {provider.available && provider.terminal && provider.command && provider.kind === "cli" && (
            <Button size="compact-xs" variant="subtle" color="gray" leftSection={<TerminalWindow size={14} />}
              disabled={disabled} aria-label={`Открыть ${provider.name} в терминале`} onClick={() => showTerminal(provider)}>
              Терминал
            </Button>
          )}
          {guide && (!provider.available || (provider.kind === "runtime" && !provider.structured)) && (
            <Button size="compact-xs" variant="subtle" color="gray" rightSection={<ArrowSquareOut size={13} />}
              aria-label={`Инструкция по подключению ${provider.name}`} onClick={() => void openExternalUrl(guide)}>
              Инструкция
            </Button>
          )}
          {custom && (
            <Menu withinPortal position="bottom-end">
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" disabled={disabled} aria-label={`Настройки ${provider.name}`}>
                  <DotsThree size={18} weight="bold" />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<PencilSimple size={14} />} onClick={() => onEdit(provider)}>Изменить</Menu.Item>
                <Menu.Item color="red" leftSection={<Trash size={14} />} onClick={() => onRemove(provider)}>Удалить</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
        </div>
      </li>
    );
  }

  return (
    <div className="provider-connections">
      <p>Uya находит установленные CLI и локальные модели. Для входа в аккаунт откройте терминал нужного CLI.</p>
      <Group gap="xs" mb="md">
        <Button size="xs" variant="default" leftSection={<ArrowClockwise size={14} />} disabled={disabled} onClick={refresh}>
          Обновить список
        </Button>
        <Button size="xs" variant="subtle" color="gray" leftSection={<Plus size={14} />} disabled={disabled} onClick={onCreate}>
          Добавить свой CLI
        </Button>
      </Group>
      {terminalError && <Alert color="red" mb="sm" role="alert">{terminalError}</Alert>}
      {detected.length > 0 ? (
        <section aria-label="Обнаруженные подключения">
          <h3>На этом компьютере</h3>
          <ul className="connection-list">{detected.map(row)}</ul>
        </section>
      ) : (
        <p role="status">{!rpcAvailable
          ? "Ожидаем подключения к локальному ядру Uya."
          : !providersReady
            ? "Получаем список подключений…"
            : "На этом компьютере пока не найдены CLI и серверы с моделями."}</p>
      )}
      {missing.length > 0 && (
        <details className="connection-catalog" open={!detected.length}>
          <summary>Доступно для подключения ({missing.length})</summary>
          <p>Для Claude Code и Codex нужен соответствующий CLI. После установки или запуска сервера с локальной моделью обновите список.</p>
          <ul className="connection-list">{missing.map(row)}</ul>
        </details>
      )}
    </div>
  );
}
