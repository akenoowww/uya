import { useState } from "react";
import {
  Accordion, ActionIcon, Alert, Badge, Box, Button, Code, Divider, Group, Menu, Stack, Text, Title,
} from "@mantine/core";
import {
  ArrowClockwise, ArrowSquareOut, Check, DotsThree, PencilSimple, Plus, TerminalWindow, Trash,
} from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { ProviderIcon } from "./components/ProviderIcon";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { resolveLeadProvider } from "./workbenchStore";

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
  const unavailableLead = providersReady && leadId && !effectiveLead
    ? (providers.find((provider) => provider.id === leadId)?.name ?? leadId)
    : undefined;
  const disabled = busy || !rpcAvailable;

  function refresh() {
    setTerminalError("");
    onRefresh();
  }

  function showTerminal(provider: Provider) {
    if (openProviderTerminal(provider.id)) onClose();
    else setTerminalError(`Не удалось открыть ${provider.name}. Обновите список подключений и повторите попытку.`);
  }

  function actions(provider: Provider) {
    const current = effectiveLead?.id === provider.id;
    const pinned = current && leadId === provider.id;
    const guide = setupGuides[provider.id];
    return (
      <Group gap={6} px="xs" py={4}>
        {provider.available && provider.structured && (
          pinned ? (
            <Badge variant="light" color="brand" leftSection={<Check size={12} />} title="Ведущий провайдер в агентском виде">
              Ведущий
            </Badge>
          ) : (
            <Button size="compact-sm" variant="light" disabled={disabled}
              aria-label={`Выбрать ${provider.name} ведущим`} onClick={() => setLeadProvider(provider.id)}>
              Выбрать ведущим
            </Button>
          )
        )}
        {provider.kind === "cli" && provider.available && provider.terminal && provider.command && (
          <Button size="compact-sm" variant="default" leftSection={<TerminalWindow size={14} />}
            disabled={disabled} aria-label={`Открыть ${provider.name} в терминале`} onClick={() => showTerminal(provider)}>
            Терминал
          </Button>
        )}
        {guide && (!provider.available || (provider.kind === "runtime" && !provider.structured)) && (
          <Button size="compact-sm" variant="subtle" rightSection={<ArrowSquareOut size={13} />}
            aria-label={`Инструкция по подключению ${provider.name}`} onClick={() => void openExternalUrl(guide)}>
            Инструкция
          </Button>
        )}
        {provider.id.startsWith("custom-") && (
          <Menu withinPortal position="bottom-end">
            <Menu.Target>
              <ActionIcon variant="subtle" disabled={disabled} aria-label={`Настройки ${provider.name}`}>
                <DotsThree size={18} weight="bold" />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<PencilSimple size={14} />} onClick={() => onEdit(provider)}>Изменить</Menu.Item>
              <Menu.Item color="red" leftSection={<Trash size={14} />} onClick={() => onRemove(provider)}>Удалить</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
    );
  }

  function connection(provider: Provider) {
    const help = providerHelp(provider);
    const capabilities = [
      provider.supportedModes?.includes("agent") ? "Изменения в проекте" : provider.supportedModes?.includes("read-only") ? "Чтение проекта" : null,
      provider.supportsImageInput ? "Изображения" : null,
      provider.supportsDocumentInput ? "PDF" : null,
      provider.supportsPersistentSession ? "Продолжение сессии CLI" : null,
    ].filter((label): label is string => Boolean(label));

    return (
      <Accordion.Item key={provider.id} value={provider.id}>
        <Group gap={0} pe={4}>
          <Accordion.Control icon={<ProviderIcon providerId={provider.id} size={20} />}
            aria-label={`Подробности подключения ${provider.name}`}>
            <Text span display="block" size="sm" fw={600}>{provider.name}</Text>
            <Text span display="block" size="xs" c="dimmed">
              {describeProvider(provider)}
              {effectiveLead?.id === provider.id && leadId !== provider.id && " · ведущий по умолчанию"}
            </Text>
          </Accordion.Control>
          {actions(provider)}
        </Group>
        <Accordion.Panel>
          <Stack gap="xs">
            {provider.command && (
              <Text size="sm">Исполняемый файл · <Code style={{ overflowWrap: "anywhere" }}>{provider.command}</Code></Text>
            )}
            {provider.defaultModel && <Text size="sm">Модель по умолчанию · {provider.defaultModel}</Text>}
            {capabilities.length > 0 && <Group gap={5}>{capabilities.map((label) => <Badge key={label} variant="light" color="gray" size="sm">{label}</Badge>)}</Group>}
            {help && <Text size="sm" c="dimmed">{help}</Text>}
            {!provider.command && !provider.defaultModel && !capabilities.length && !help && (
              <Text size="sm" c="dimmed">{provider.models?.join(", ") || describeProvider(provider)}</Text>
            )}
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    );
  }

  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        Uya находит установленные CLI и локальные модели. Для входа в аккаунт откройте терминал нужного CLI.
      </Text>
      <Group gap="xs">
        <Button variant="default" leftSection={<ArrowClockwise size={15} />} disabled={disabled} onClick={refresh}>
          Обновить список
        </Button>
        <Button variant="light" leftSection={<Plus size={15} />} disabled={disabled} onClick={onCreate}>
          Добавить свой CLI
        </Button>
      </Group>
      {terminalError && <Alert color="red" role="alert">{terminalError}</Alert>}
      {unavailableLead && (
        <Alert color="yellow" variant="light" title={`Ведущий провайдер «${unavailableLead}» недоступен для чата`}>
          {detected.some((provider) => provider.structured)
            ? "Проверьте подключение и обновите список или выберите ведущего среди доступных провайдеров."
            : "Проверьте подключение провайдера и обновите список."}
        </Alert>
      )}
      {detected.length > 0 ? (
        <Stack component="section" gap="xs" aria-label="Обнаруженные подключения">
          <Title order={3} size="h5">На этом компьютере</Title>
          <Accordion multiple variant="separated" radius="md" order={4}
            styles={{ itemTitle: { flex: "1 1 13rem", minWidth: 0 }, label: { overflowWrap: "anywhere" } }}>
            {detected.map(connection)}
          </Accordion>
        </Stack>
      ) : (
        <Text size="sm" role="status">{!rpcAvailable
          ? "Ожидаем подключения к локальному ядру Uya."
          : !providersReady
            ? "Получаем список подключений…"
            : "На этом компьютере пока не найдены CLI и серверы с моделями."}</Text>
      )}
      {missing.length > 0 && (
        <Accordion variant="contained" order={3} defaultValue={detected.length ? null : "catalog"}>
          <Accordion.Item value="catalog">
            <Accordion.Control aria-label={`Доступно для подключения (${missing.length})`}>
              <Group component="span" gap="xs">
                <Text span size="sm" fw={600}>Доступно для подключения</Text>
                <Badge color="gray" variant="light" size="sm">{missing.length}</Badge>
              </Group>
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="sm">
                <Text size="sm" c="dimmed">Для Claude Code и Codex нужен соответствующий CLI. После установки или запуска сервера с локальной моделью обновите список.</Text>
                {missing.map((provider) => {
                  const help = providerHelp(provider);
                  return (
                    <Stack key={provider.id} gap="xs">
                      <Divider />
                      <Group gap="xs" justify="space-between">
                        <Group gap="xs" wrap="nowrap" style={{ flex: "1 1 13rem", minWidth: 0 }}>
                          <ProviderIcon providerId={provider.id} size={20} />
                          <Box style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                            <Text size="sm" fw={600}>{provider.name}</Text>
                            <Text size="xs" c="dimmed">{describeProvider(provider)}</Text>
                            {help && <Text size="xs" c="dimmed">{help}</Text>}
                          </Box>
                        </Group>
                        {actions(provider)}
                      </Group>
                    </Stack>
                  );
                })}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
    </Stack>
  );
}
