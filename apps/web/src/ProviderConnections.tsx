import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accordion, ActionIcon, Alert, Badge, Box, Button, Code, Divider, Group, Menu, Progress, Stack, Text, Title,
} from "@mantine/core";
import {
  ArrowClockwise, ArrowSquareOut, Check, DotsThree, PencilSimple, Plus, SignIn, TerminalWindow, Trash,
} from "@phosphor-icons/react";
import type { CliDoctorEntry, CliDoctorReport, CliQuotaItem, Provider } from "@ide/protocol";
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

function doctorIdForProvider(providerId: string): string {
  return providerId === "antigravity" ? "agy" : providerId;
}

function authBadge(entry: CliDoctorEntry): { label: string; color: string } {
  if (!entry.installed || entry.authStatus === "not_installed") {
    return { label: "Не установлен", color: "gray" };
  }
  if (entry.id === "ollama") {
    return entry.authStatus === "authenticated"
      ? { label: "Запущен", color: "teal" }
      : { label: "Не запущен", color: "yellow" };
  }
  switch (entry.authStatus) {
    case "authenticated":
      return { label: "Авторизован", color: "teal" };
    case "unauthenticated":
      return { label: "Нужен вход", color: "yellow" };
    case "limited":
      return { label: "Лимит", color: "orange" };
    default:
      return { label: "Установлен", color: "gray" };
  }
}

function quotaColor(pct?: number): string {
  if (pct === undefined) return "gray";
  if (pct <= 10) return "red";
  if (pct <= 35) return "yellow";
  return "teal";
}

function formatResetTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return undefined;
  const date = new Date(ts);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const formatted = sameDay
    ? date.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `сброс ${formatted}`;
}

function compactQuotaBadges(quotas?: CliQuotaItem[]): { label: string; pct: number }[] {
  if (!quotas?.length) return [];
  const grouped = new Map<string, number>();
  for (const item of quotas) {
    if (item.remainingPct === undefined) continue;
    const group = item.label.replace(/\s*\([^)]*\)\s*$/, "").trim() || item.label;
    const prev = grouped.get(group);
    if (prev === undefined || item.remainingPct < prev) {
      grouped.set(group, item.remainingPct);
    }
  }
  return Array.from(grouped.entries()).map(([label, pct]) => ({ label, pct }));
}

function describeProvider(provider: Provider) {
  if (provider.kind === "runtime") {
    if (provider.structured) return `Сервер отвечает · доступно моделей: ${provider.models?.length ?? 0}`;
    return provider.command ? "CLI найден · локальные модели не обнаружены" : "Локальные модели не обнаружены";
  }
  if (!provider.available) {
    const command = provider.configuredCommand ?? (provider.id === "antigravity" ? "agy" : provider.id);
    return `Команда ${command} не найдена`;
  }
  const prefix = /\bCLI\b/i.test(provider.name) ? "Найден" : "CLI найден";
  if (provider.structured) return `${prefix} · ${provider.terminal ? "чат и терминал" : "чат"}`;
  return `${prefix} · только терминал`;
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
  if (provider.id === "opencode" && provider.available) return "OpenCode использует сохранённую авторизацию CLI и работает через ACP в чате и терминале.";
  if (provider.id === "kimi" && provider.available) return "Kimi Code работает через ACP в чате и доступен в интерактивном терминале.";
  if (provider.id.startsWith("custom-") && !provider.available) return "Проверьте команду или укажите абсолютный путь в настройках этого CLI.";
  if (provider.id.startsWith("custom-") && provider.structuredArgs !== undefined && !provider.structured) {
    return "Структурированный режим недоступен на этом компьютере.";
  }
  return "";
}

export function ProviderConnections({ providers, busy, rpcAvailable, onRefresh, onCreate, onEdit, onRemove, onClose }: Props) {
  const { setLeadProvider, openProviderTerminal, openInteractiveTerminal, openExternalUrl } = useWorkbench();
  const bridge = useWorkbenchState((state) => state.bridge);
  const providersReady = useWorkbenchState((state) => state.providersReady);
  const leadId = useWorkbenchState((state) => state.leadProviderId);
  const [terminalError, setTerminalError] = useState("");
  const [doctorReport, setDoctorReport] = useState<CliDoctorReport | null>(null);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const doctorSeq = useRef(0);

  const runDoctor = useCallback(async () => {
    if (!bridge || !rpcAvailable) return;
    const seq = ++doctorSeq.current;
    setDoctorBusy(true);
    try {
      const report = await bridge.rpc("diagnostics.cliDoctor", {});
      if (doctorSeq.current === seq) setDoctorReport(report);
    } catch {
      // Doctor status is supplemental; keep provider list usable on transient errors.
    } finally {
      if (doctorSeq.current === seq) setDoctorBusy(false);
    }
  }, [bridge, rpcAvailable]);

  useEffect(() => {
    if (!bridge || !rpcAvailable) return;
    void runDoctor();
    return () => { doctorSeq.current += 1; };
  }, [bridge, rpcAvailable, runDoctor]);

  const doctorById = useMemo(() => {
    const map = new Map<string, CliDoctorEntry>();
    for (const entry of doctorReport?.entries ?? []) {
      map.set(entry.id, entry);
    }
    return map;
  }, [doctorReport]);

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
    void runDoctor();
  }

  function showTerminal(provider: Provider) {
    if (openProviderTerminal(provider.id)) onClose();
    else setTerminalError(`Не удалось открыть ${provider.name}. Обновите список подключений и повторите попытку.`);
  }

  function runLogin(provider: Provider, doctor: CliDoctorEntry) {
    if (!doctor.loginCommand?.length) return;
    const [binary, ...args] = doctor.loginCommand;
    const executable = doctor.command ?? binary;
    const title = doctor.id === "ollama" ? `${provider.name} · сервер` : `${provider.name} · вход`;
    if (openInteractiveTerminal(title, [executable, ...args], `login:${doctor.id}`)) {
      onClose();
    } else {
      setTerminalError(`Не удалось запустить терминал для ${provider.name}.`);
    }
  }

  function actions(provider: Provider, doctor?: CliDoctorEntry) {
    const current = effectiveLead?.id === provider.id;
    const pinned = current && leadId === provider.id;
    const guide = setupGuides[provider.id];
    const showLoginButton = Boolean(
      doctor?.installed && doctor.loginCommand?.length && doctor.authStatus !== "authenticated" && (
        doctor.authStatus === "unauthenticated"
        || doctor.authStatus === "limited"
        || doctor.id === "ollama"
        || doctor.id === "gemini"
      ),
    );
    return (
      <Group gap={6} px="xs" py={4} wrap="nowrap" style={{ flexShrink: 0 }}>
        {showLoginButton && doctor && (
          <Button
            size="compact-sm"
            variant={doctor.authStatus === "unauthenticated" ? "filled" : "light"}
            color={doctor.authStatus === "unauthenticated" ? "ink" : "yellow"}
            leftSection={<SignIn size={14} />}
            disabled={disabled}
            aria-label={doctor.id === "ollama" ? `Запустить ${provider.name}` : `Войти в ${provider.name}`}
            onClick={() => runLogin(provider, doctor)}
          >
            {doctor.id === "ollama" ? "Запустить" : "Войти"}
          </Button>
        )}
        {provider.available && provider.structured && (
          pinned ? (
            <Badge size="xs" variant="light" color="brand" leftSection={<Check size={12} />} title="Ведущий провайдер в агентском виде">
              Ведущий
            </Badge>
          ) : (
            <Button size="compact-sm" variant="light" color="ink" disabled={disabled}
              aria-label={`Выбрать ${provider.name} ведущим`} onClick={() => setLeadProvider(provider.id)}>
              {current ? "Закрепить ведущим" : "Выбрать ведущим"}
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
          <Button size="compact-sm" variant="subtle" color="gray" rightSection={<ArrowSquareOut size={13} />}
            aria-label={`Инструкция по подключению ${provider.name}`} onClick={() => void openExternalUrl(guide)}>
            Инструкция
          </Button>
        )}
        {provider.id.startsWith("custom-") && (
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
      </Group>
    );
  }

  function connection(provider: Provider) {
    const doctor = doctorById.get(doctorIdForProvider(provider.id));
    const badge = doctor ? authBadge(doctor) : undefined;
    const compactQuotas = compactQuotaBadges(doctor?.quotas);
    const help = providerHelp(provider);
    const capabilities = [
      provider.supportedModes?.includes("agent") ? "Изменения в проекте" : provider.supportedModes?.includes("read-only") ? "Чтение проекта" : null,
      provider.supportsImageInput ? "Изображения" : null,
      provider.supportsDocumentInput ? "PDF" : null,
      provider.supportsPersistentSession ? "Продолжение сессии CLI" : null,
    ].filter((label): label is string => Boolean(label));

    return (
      <Accordion.Item key={provider.id} value={provider.id}>
        <Group gap={0} pe={4} align="center">
          <Accordion.Control aria-label={`Подробности подключения ${provider.name}`}>
            <Group gap="sm" wrap="nowrap" align="center" style={{ minWidth: 0 }}>
              <ProviderIcon providerId={provider.id} size={20} />
              <Box style={{ minWidth: 0, flex: 1 }}>
                <Group gap={6} wrap="wrap" align="center" style={{ minWidth: 0 }}>
                  <Text span size="sm" fw={600}>{provider.name}</Text>
                  {doctor?.version && (
                    <Badge size="xs" variant="outline" color="gray" ff="monospace">v{doctor.version}</Badge>
                  )}
                  {badge && (
                    <Badge size="xs" variant="light" color={badge.color}>{badge.label}</Badge>
                  )}
                  {compactQuotas.length > 0 && (
                    <Badge
                      size="xs"
                      variant="light"
                      color={quotaColor(Math.min(...compactQuotas.map((item) => item.pct)))}
                      ff="monospace"
                    >
                      {compactQuotas.map((item) => `${item.label} ${item.pct}%`).join(" · ")}
                    </Badge>
                  )}
                </Group>
                <Text span display="block" size="xs" c="dimmed">
                  {doctor?.account ? `${doctor.account} · ` : ""}{describeProvider(provider)}
                  {effectiveLead?.id === provider.id && leadId !== provider.id && " · ведущий по умолчанию"}
                </Text>
              </Box>
            </Group>
          </Accordion.Control>
          {actions(provider, doctor)}
        </Group>
        <Accordion.Panel>
          <Stack gap="xs">
            {doctor?.detail && (
              <Group justify="space-between" gap="xs" wrap="wrap">
                <Text size="sm">{doctor.detail}</Text>
                {doctor.installed && doctor.loginCommand?.length && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<SignIn size={13} />}
                    disabled={disabled}
                    onClick={() => runLogin(provider, doctor)}
                  >
                    {doctor.id === "ollama" ? "Запустить сервер" : "Войти / сменить аккаунт"}
                  </Button>
                )}
              </Group>
            )}
            {doctor?.quotas && doctor.quotas.length > 0 && (
              <Stack gap={6}>
                <Text size="xs" fw={600} c="dimmed">Квоты</Text>
                {doctor.quotas.map((quota) => {
                  const resetLabel = formatResetTime(quota.resetAt);
                  return (
                    <Stack key={quota.label} gap={3}>
                      <Group justify="space-between" gap="xs" wrap="nowrap">
                        <Text size="xs">{quota.label}{resetLabel ? ` · ${resetLabel}` : ""}</Text>
                        <Text size="xs" fw={600} ff="monospace">
                          {quota.remainingPct !== undefined ? `${quota.remainingPct}%` : "—"}
                        </Text>
                      </Group>
                      {quota.remainingPct !== undefined && (
                        <Progress value={quota.remainingPct} color={quotaColor(quota.remainingPct)} size="sm" radius="sm" />
                      )}
                    </Stack>
                  );
                })}
              </Stack>
            )}
            {provider.command && (
              <Text size="sm">Исполняемый файл · <Code style={{ overflowWrap: "anywhere" }}>{provider.command}</Code></Text>
            )}
            {provider.defaultModel && <Text size="sm">Модель по умолчанию · {provider.defaultModel}</Text>}
            {capabilities.length > 0 && <Group gap={5}>{capabilities.map((label) => <Badge key={label} variant="light" color="gray" size="xs">{label}</Badge>)}</Group>}
            {help && <Text size="sm" c="dimmed">{help}</Text>}
            {!provider.command && !provider.defaultModel && !capabilities.length && !help && !doctor?.detail && (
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
        Uya находит установленные CLI, проверяет статус авторизации и живые квоты. Для входа в аккаунт нажмите «Войти» или откройте терминал CLI.
      </Text>
      <Group gap="xs">
        <Button variant="default" leftSection={<ArrowClockwise size={15} />} loading={busy || doctorBusy} disabled={!rpcAvailable} onClick={refresh}>
          Проверить подключения
        </Button>
        <Button color="ink" leftSection={<Plus size={15} />} disabled={disabled} onClick={onCreate}>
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
          <Accordion multiple variant="separated" chevronPosition="left" radius="md" order={4}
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
        <Accordion variant="separated" radius="md" order={3} defaultValue={detected.length ? null : "catalog"}>
          <Accordion.Item value="catalog">
            <Accordion.Control aria-label={`Доступно для подключения (${missing.length})`}>
              <Group component="span" gap="xs">
                <Text span size="sm" fw={600}>Доступно для подключения</Text>
                <Badge color="gray" variant="light" size="xs">{missing.length}</Badge>
              </Group>
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="sm">
                <Text size="sm" c="dimmed">Для Claude Code и Codex нужен соответствующий CLI. После установки или запуска сервера с локальной моделью обновите список.</Text>
                {missing.map((provider) => {
                  const doctor = doctorById.get(doctorIdForProvider(provider.id));
                  const help = providerHelp(provider);
                  return (
                    <Stack key={provider.id} gap="xs">
                      <Divider />
                      <Group gap="xs" justify="space-between" align="center">
                        <Group gap="xs" wrap="nowrap" style={{ flex: "1 1 13rem", minWidth: 0 }}>
                          <ProviderIcon providerId={provider.id} size={20} />
                          <Box style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                            <Group gap={6} wrap="wrap">
                              <Text size="sm" fw={600}>{provider.name}</Text>
                              <Badge size="xs" variant="light" color="gray">Не установлен</Badge>
                            </Group>
                            <Text size="xs" c="dimmed">{describeProvider(provider)}</Text>
                            {help && <Text size="xs" c="dimmed">{help}</Text>}
                          </Box>
                        </Group>
                        {actions(provider, doctor)}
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
