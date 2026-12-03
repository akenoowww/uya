import { useEffect, useImperativeHandle, useState } from "react";
import type { FormEvent } from "react";
import {
  ActionIcon, Alert, Badge, Button, Checkbox, Code, Divider, Group, Kbd,
  Modal, NumberInput, Paper, Progress, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Tabs, Text, Textarea, TextInput,
} from "@mantine/core";
import {
  ArrowClockwise, CaretRight, ChartBar, Desktop, Keyboard, Moon, PencilSimple, PlugsConnected,
  Plus, SlidersHorizontal, Sun, Trash,
} from "@phosphor-icons/react";
import type { CustomProviderInput, Provider, RoutingRule, RpcCall, UsageStats } from "@ide/protocol";
import { errorMessage } from "./bridge";
import { ProviderIcon } from "./components/ProviderIcon";
import { isMac, SHORTCUTS } from "./shortcuts";
import { SLASH_COMMANDS } from "./slashCommands";
import { useColorScheme } from "./theme";
import type { ColorSchemePreference } from "./theme";

interface Props {
  providers: Provider[];
  rules: RoutingRule[];
  rpc: RpcCall | undefined;
  onRefresh: () => Promise<void>;
  onRules: (rules: RoutingRule[]) => void;
}

export interface SettingsControls {
  showProviders: () => void;
  showRules: () => void;
  showUsage: () => void;
  showShortcuts: () => void;
}

type SettingsTab = "providers" | "rules" | "usage" | "shortcuts";
type ProviderAction = { kind: "create" } | { kind: "edit" | "remove"; provider: Provider };

function CustomProviderForm({ provider, busy, onSave, onCancel }: {
  provider?: Provider;
  busy: boolean;
  onSave: (input: CustomProviderInput) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(provider?.name ?? "");
  const [command, setCommand] = useState(provider?.configuredCommand ?? provider?.command ?? "");
  const [argsText, setArgsText] = useState(provider?.terminalArgs?.join("\n") ?? "");
  const [structured, setStructured] = useState(provider?.structuredArgs !== undefined);
  const [structuredText, setStructuredText] = useState(provider?.structuredArgs?.join("\n") ?? "");

  function splitArgs(text: string, previous?: string[]) {
    if (previous && text === previous.join("\n").replace(/\r\n?/g, "\n")) return previous;
    return text ? text.split(/\r?\n/) : [];
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    onSave({
      name: name.trim(),
      command: command.trim(),
      args: splitArgs(argsText, provider?.terminalArgs),
      structuredArgs: structured ? splitArgs(structuredText, provider?.structuredArgs) : undefined,
    });
  }

  return (
    <form onSubmit={submit}>
      <Divider my="sm" />
      <Stack gap="xs">
        <TextInput
          label="Название"
          required
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="Мой CLI"
          size="xs"
          autoFocus
        />
        <TextInput
          label="Исполняемый файл"
          required
          value={command}
          onChange={(event) => setCommand(event.currentTarget.value)}
          placeholder="команда или абсолютный путь"
          spellCheck={false}
          size="xs"
        />
        <Textarea
          label="Аргументы терминала (по одному на строку)"
          description="Используйте авторизацию самого CLI. Не передавайте секреты в аргументах."
          rows={2}
          spellCheck={false}
          value={argsText}
          onChange={(event) => setArgsText(event.currentTarget.value)}
          size="xs"
        />
        <Checkbox
          size="xs"
          label="Включить структурированный режим"
          description="Команда читает запрос из stdin и возвращает ответ в stdout в локальной песочнице."
          checked={structured}
          onChange={(event) => setStructured(event.currentTarget.checked)}
        />
        {structured && (
          <Textarea
            label="Аргументы структурированного режима (по одному на строку)"
            rows={2}
            spellCheck={false}
            value={structuredText}
            onChange={(event) => setStructuredText(event.currentTarget.value)}
            size="xs"
          />
        )}
        <Group justify="flex-end" gap="xs" pt="xs">
          <Button variant="default" onClick={onCancel} disabled={busy}>Отмена</Button>
          <Button type="submit" color="brand" loading={busy}>
            {provider ? "Сохранить" : "Добавить"}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function UsagePanel({ rpc, active }: { rpc: RpcCall | undefined; active: boolean }) {
  const [days, setDays] = useState("30");
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!active || !rpc) return;
    let current = true;
    setError("");
    void rpc("runs.usage", { days: Number(days) }).then((result) => {
      if (current) setStats(result);
    }).catch((reason: unknown) => {
      if (current) setError(errorMessage(reason));
    });
    return () => { current = false; };
  }, [active, days, rpc]);

  const totals = stats ? stats.byProvider.reduce(
    (acc, row) => ({
      succeeded: acc.succeeded + row.succeeded,
      inputTokens: acc.inputTokens + row.inputTokens,
      cachedInputTokens: acc.cachedInputTokens + (row.cachedInputTokens ?? 0),
      tokens: acc.tokens + row.inputTokens + row.outputTokens,
      costUsd: acc.costUsd + (row.estimatedCostUsd ?? 0),
      ttftWeighted: acc.ttftWeighted + (row.avgTtftMs ?? 0) * (row.avgTtftMs !== undefined ? row.runs : 0),
      ttftRuns: acc.ttftRuns + (row.avgTtftMs !== undefined ? row.runs : 0),
    }),
    { succeeded: 0, inputTokens: 0, cachedInputTokens: 0, tokens: 0, costUsd: 0, ttftWeighted: 0, ttftRuns: 0 },
  ) : null;
  const overallSuccess = stats && stats.totalRuns > 0 && totals ? Math.round((totals.succeeded / stats.totalRuns) * 100) : 0;
  const overallTtft = totals && totals.ttftRuns > 0 ? Math.round(totals.ttftWeighted / totals.ttftRuns) : undefined;
  const overallCachePct = totals && totals.inputTokens > 0 && totals.cachedInputTokens > 0
    ? Math.min(100, Math.round((totals.cachedInputTokens / totals.inputTokens) * 100))
    : 0;

  return (
    <Stack gap="sm">
      <Group justify="space-between" align="center">
        <Text size="xs" c="dimmed">
          Локальная статистика скорости, токенов и уровней рассуждения из истории SQLite.
        </Text>
        <SegmentedControl
          size="xs"
          value={days}
          onChange={setDays}
          data={[
            { value: "7", label: "7 дн." },
            { value: "30", label: "30 дн." },
            { value: "90", label: "90 дн." },
          ]}
        />
      </Group>

      {error && <Alert color="red" variant="light">{error}</Alert>}
      {!rpc && !error && <Text size="xs" c="dimmed">Подключитесь к локальному ядру, чтобы увидеть метрики.</Text>}
      {rpc && !stats && !error && <Text size="xs" c="dimmed">Загрузка метрик…</Text>}
      {stats && (
        <ScrollArea.Autosize mah="46vh" type="auto">
          {!stats.byProvider.length ? (
            <Text size="xs" c="dimmed" py="md">За последние {stats.days} дн. запусков не было.</Text>
          ) : (
            <Stack gap="xs">
              <SimpleGrid cols={4} spacing="xs">
                <Paper p="xs" withBorder bg="var(--uya-bg-sidebar)">
                  <Text size="10px" c="dimmed" tt="uppercase">Запуски</Text>
                  <Text size="md" fw={650} ff="monospace">{stats.totalRuns}</Text>
                </Paper>
                <Paper p="xs" withBorder bg="var(--uya-bg-sidebar)">
                  <Text size="10px" c="dimmed" tt="uppercase">Успешно</Text>
                  <Text size="md" fw={650} ff="monospace" c={overallSuccess >= 90 ? "teal" : "yellow"}>{overallSuccess}%</Text>
                </Paper>
                <Paper p="xs" withBorder bg="var(--uya-bg-sidebar)">
                  <Text size="10px" c="dimmed" tt="uppercase">Сред. TTFT</Text>
                  <Text size="md" fw={650} ff="monospace">
                    {overallTtft !== undefined
                      ? overallTtft < 1000 ? `${overallTtft} мс` : `${(overallTtft / 1000).toFixed(1)} с`
                      : "—"}
                  </Text>
                </Paper>
                <Paper p="xs" withBorder bg="var(--uya-bg-sidebar)">
                  <Text size="10px" c="dimmed" tt="uppercase">
                    {totals && totals.costUsd > 0 ? "Оценка" : "Токены"}
                  </Text>
                  <Text size="md" fw={650} ff="monospace">
                    {totals && totals.costUsd > 0
                      ? `~$${totals.costUsd < 0.01 ? totals.costUsd.toFixed(4) : totals.costUsd.toFixed(2)}`
                      : totals ? totals.tokens.toLocaleString() : 0}
                  </Text>
                  {overallCachePct > 0 && (
                    <Text size="10px" c="var(--uya-positive)" ff="monospace">{overallCachePct}% из кэша</Text>
                  )}
                </Paper>
              </SimpleGrid>

              {stats.byProvider.map((row) => {
                const rate = row.runs > 0 ? Math.round((row.succeeded / row.runs) * 100) : 0;
                const share = stats.totalRuns > 0 ? Math.round((row.runs / stats.totalRuns) * 100) : 0;
                const rowCachePct = row.inputTokens > 0 && row.cachedInputTokens
                  ? Math.min(100, Math.round((row.cachedInputTokens / row.inputTokens) * 100))
                  : 0;
                const effortEntries = Object.entries(row.efforts);
                return (
                  <Paper key={row.providerId} p="xs" withBorder radius="sm" bg="var(--uya-bg-sidebar)">
                    <Group justify="space-between" wrap="nowrap" mb={4}>
                      <Group gap={8} wrap="nowrap">
                        <ProviderIcon providerId={row.providerId} size={14} framed={false} />
                        <Text size="xs" fw={620}>{row.providerName}</Text>
                      </Group>
                      <Group gap={6}>
                        {row.estimatedCostUsd !== undefined && row.estimatedCostUsd > 0 && (
                          <Badge size="xs" variant="outline" color="gray" ff="monospace">
                            ~${row.estimatedCostUsd < 0.01 ? row.estimatedCostUsd.toFixed(4) : row.estimatedCostUsd.toFixed(2)}
                          </Badge>
                        )}
                        <Badge size="xs" variant="light" color="brand">{row.runs} зап.</Badge>
                        <Badge size="xs" variant="light" color={rate >= 90 ? "teal" : rate >= 70 ? "yellow" : "red"}>
                          {rate}% ok
                        </Badge>
                      </Group>
                    </Group>
                    <Progress value={share} size={4} color="brand" mb={6} radius="xl" />
                    <Group gap="md" wrap="wrap">
                      <Text size="11px" c="dimmed" ff="monospace">
                        TTFT: {row.avgTtftMs !== undefined
                          ? row.avgTtftMs < 1000 ? `${row.avgTtftMs} мс` : `${(row.avgTtftMs / 1000).toFixed(1)} с`
                          : "—"}
                      </Text>
                      <Text size="11px" c="dimmed" ff="monospace">
                        Вход: {row.inputTokens.toLocaleString()}{rowCachePct > 0 ? ` (${rowCachePct}% кэш)` : ""}
                      </Text>
                      <Text size="11px" c="dimmed" ff="monospace">
                        Выход: {row.outputTokens.toLocaleString()} tok
                      </Text>
                    </Group>
                    {effortEntries.length > 0 && (
                      <Group gap={4} mt={6} wrap="wrap">
                        {effortEntries.map(([level, count]) => (
                          <Badge key={level} size="xs" variant="outline" color="gray" radius="sm">
                            {level}: {count}
                          </Badge>
                        ))}
                      </Group>
                    )}
                  </Paper>
                );
              })}
            </Stack>
          )}
        </ScrollArea.Autosize>
      )}
    </Stack>
  );
}

export function SettingsDialog({ controls, providers, rules, rpc, onRefresh, onRules }: Props & {
  controls: React.RefObject<SettingsControls | null>;
}) {
  const [opened, setOpened] = useState(false);
  const [tab, setTab] = useState<SettingsTab>("providers");
  const { preference: themePreference, system: systemTheme, setPreference: setThemePreference } = useColorScheme();
  const [action, setAction] = useState<ProviderAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<RoutingRule[]>([]);
  const candidates = providers.filter((provider) => provider.available && provider.structured);

  function open(nextTab: SettingsTab) {
    setTab(nextTab);
    setAction(null);
    setError("");
    setDraft(rules);
    setOpened(true);
  }

  useImperativeHandle(controls, () => ({
    showProviders: () => open("providers"),
    showRules: () => open("rules"),
    showUsage: () => open("usage"),
    showShortcuts: () => open("shortcuts"),
  }), [rules]);

  async function perform(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  function saveProvider(input: CustomProviderInput) {
    if (!rpc || busy) return;
    void perform(async () => {
      if (action?.kind === "edit") await rpc("providers.update", { ...input, id: action.provider.id });
      else await rpc("providers.add", input);
      setAction(null);
      await onRefresh();
    });
  }

  function removeProvider(provider: Provider) {
    if (!rpc || busy) return;
    void perform(async () => {
      await rpc("providers.remove", { id: provider.id });
      setAction(null);
      await onRefresh();
    });
  }

  function updateRule(index: number, patch: Partial<RoutingRule>) {
    setDraft((current) => current.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
  }

  const shortcutCategories = ["Навигация", "Чат и агенты", "Рабочая область"] as const;
  const title = action?.kind === "remove"
    ? `Удалить ${action.provider.name}?`
    : tab === "providers"
      ? "Настройки и провайдеры"
      : tab === "rules"
        ? "Правила маршрутизации"
        : tab === "usage"
          ? "Статистика и скорость"
          : "Горячие клавиши";

  return (
    <Modal
      opened={opened}
      onClose={() => setOpened(false)}
      title={title}
      closeButtonProps={{ "aria-label": "Закрыть настройки" }}
      size={660}
    >
      {action?.kind === "remove" ? (
        <Stack gap="md" pt="sm">
          <Text size="xs" c="dimmed">
            Провайдер и связанные с ним правила маршрутизации будут удалены.
          </Text>
          {error && <Alert color="red" variant="light">{error}</Alert>}
          <Group justify="flex-end" gap="xs">
            <Button variant="default" disabled={busy} onClick={() => setAction(null)}>Отмена</Button>
            <Button color="red" variant="light" loading={busy} onClick={() => removeProvider(action.provider)}>
              Удалить провайдер
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Group
            justify="space-between"
            align="center"
            gap="sm"
            wrap="wrap"
            px="xs"
            py={8}
            style={{
              borderRadius: "var(--uya-radius-md)",
              border: "1px solid var(--uya-border-subtle)",
              background: "var(--uya-bg-sidebar)",
            }}
          >
            <div>
              <Text size="xs" fw={600}>Тема интерфейса</Text>
              <Text size="xs" c="dimmed">
                {themePreference === "auto"
                  ? `Как в системе (сейчас ${systemTheme === "dark" ? "тёмная" : "светлая"})`
                  : themePreference === "light"
                    ? "Закреплена светлая тема"
                    : "Закреплена тёмная тема"}
              </Text>
            </div>
            <SegmentedControl
              size="xs"
              value={themePreference}
              onChange={(value) => setThemePreference(value as ColorSchemePreference)}
              aria-label="Тема интерфейса"
              data={[
                {
                  value: "auto",
                  label: (
                    <Group gap={5} wrap="nowrap">
                      <Desktop size={12} aria-hidden="true" />
                      <span>Система</span>
                    </Group>
                  ),
                },
                {
                  value: "light",
                  label: (
                    <Group gap={5} wrap="nowrap">
                      <Sun size={12} aria-hidden="true" />
                      <span>Светлая</span>
                    </Group>
                  ),
                },
                {
                  value: "dark",
                  label: (
                    <Group gap={5} wrap="nowrap">
                      <Moon size={12} aria-hidden="true" />
                      <span>Тёмная</span>
                    </Group>
                  ),
                },
              ]}
            />
          </Group>

          <Tabs
            color="ink"
            value={tab}
            onChange={(value) => {
              if (value) setTab(value as SettingsTab);
              setAction(null);
              setError("");
            }}
          >
          <Tabs.List mb="sm">
            <Tabs.Tab value="providers" leftSection={<PlugsConnected size={14} weight="duotone" />}>
              Провайдеры
            </Tabs.Tab>
            <Tabs.Tab value="rules" leftSection={<SlidersHorizontal size={14} weight="duotone" />}>
              Правила
            </Tabs.Tab>
            <Tabs.Tab value="usage" leftSection={<ChartBar size={14} weight="duotone" />}>
              Статистика
            </Tabs.Tab>
            <Tabs.Tab value="shortcuts" leftSection={<Keyboard size={14} weight="duotone" />}>
              Клавиши
            </Tabs.Tab>
          </Tabs.List>

          {error && <Alert color="red" variant="light" mb="sm">{error}</Alert>}

          <Tabs.Panel value="providers">
            <Text size="xs" c="dimmed" mb="xs">
              Установленные CLI-агенты, локальные серверы (Ollama / LM Studio / llama.cpp) и доступные модели.
            </Text>
            <ScrollArea.Autosize mah="46vh" type="auto" offsetScrollbars>
              <Stack gap={0}>
                {providers.map((provider) => (
                  <div className="provider-row" key={provider.id}>
                    <span className={`state-dot ${provider.available ? "connected" : ""}`} />
                    <ProviderIcon providerId={provider.id} size={16} />
                    <div className="provider-row-info">
                      <strong>{provider.name}</strong>
                      <small>
                        {provider.detail
                          ? provider.detail
                          : provider.models?.length
                            ? `${provider.models.length} мод.${provider.defaultModel ? ` · по умолч. ${provider.defaultModel}` : ""}`
                            : provider.command}
                        {provider.available && provider.supportedModes && provider.supportedModes.length > 1
                          ? ` · ${provider.supportedModes.includes("agent") ? "Чтение и Агент" : "Чтение"}`
                          : ""}
                        {provider.available && provider.supportsImageInput ? " · Фото" : ""}
                        {provider.available && provider.supportsDocumentInput ? " · PDF" : ""}
                        {provider.available && provider.supportsPersistentSession ? " · Сессия" : ""}
                      </small>
                    </div>
                    <Badge
                      size="xs"
                      variant="light"
                      color={provider.available ? (provider.structured ? "brand" : "gray") : "red"}
                    >
                      {provider.structured && provider.terminal
                        ? "Чат · TUI"
                        : provider.structured
                          ? "Чат"
                          : provider.terminal
                            ? "Терминал"
                            : "Недоступен"}
                    </Badge>
                    <Group gap={2} justify="flex-end" wrap="nowrap">
                      {provider.id.startsWith("custom-") && (
                        <>
                          <ActionIcon
                            aria-label={`Изменить ${provider.name}`}
                            disabled={busy || !rpc}
                            onClick={() => setAction({ kind: "edit", provider })}
                          >
                            <PencilSimple size={14} />
                          </ActionIcon>
                          <ActionIcon
                            color="red"
                            aria-label={`Удалить ${provider.name}`}
                            disabled={busy || !rpc}
                            onClick={() => setAction({ kind: "remove", provider })}
                          >
                            <Trash size={14} />
                          </ActionIcon>
                        </>
                      )}
                    </Group>
                  </div>
                ))}
                {!providers.length && <Text size="xs" c="dimmed" py="md">Провайдеры не найдены.</Text>}
              </Stack>
            </ScrollArea.Autosize>

            {action && (
              <CustomProviderForm
                key={action.kind === "edit" ? action.provider.id : "create"}
                provider={action.kind === "edit" ? action.provider : undefined}
                onSave={saveProvider}
                onCancel={() => setAction(null)}
                busy={busy}
              />
            )}

            {!action && (
              <Group justify="flex-end" gap="xs" pt="md" mt="xs" style={{ borderTop: "1px solid var(--uya-border-subtle)" }}>
                <Button
                  variant="default"
                  leftSection={<ArrowClockwise size={14} />}
                  disabled={busy || !rpc}
                  onClick={() => void perform(onRefresh)}
                >
                  Обновить
                </Button>
                <Button
                  color="brand"
                  leftSection={<Plus size={14} weight="bold" />}
                  disabled={busy || !rpc}
                  onClick={() => setAction({ kind: "create" })}
                >
                  Свой CLI
                </Button>
              </Group>
            )}
          </Tabs.Panel>

          <Tabs.Panel value="rules">
            <Text size="xs" c="dimmed" mb="xs">
              Первое подходящее правило выбирает провайдер при маршрутизации по правилам.
            </Text>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (rpc) void perform(async () => {
                  const saved = await rpc("runs.setRules", { rules: draft });
                  onRules(saved);
                  setOpened(false);
                });
              }}
            >
              <ScrollArea.Autosize mah="46vh" type="auto">
                <Stack gap="xs">
                  {!draft.length && (
                    <Text size="xs" c="dimmed" py="sm">Правил пока нет — используется выбранный провайдер.</Text>
                  )}
                  {draft.map((rule, index) => {
                    const providerOptions = [
                      ...(!candidates.some((item) => item.id === rule.providerId)
                        ? [{ value: rule.providerId, label: rule.providerId }]
                        : []),
                      ...candidates.map((provider) => ({ value: provider.id, label: provider.name })),
                    ];
                    return (
                      <Paper key={index} p="xs" withBorder radius="sm" bg="var(--uya-bg-sidebar)">
                        <div className="rule-row-mantine">
                          <TextInput
                            label="Тег"
                            size="xs"
                            value={rule.tag ?? ""}
                            onChange={(event) => updateRule(index, { tag: event.currentTarget.value || undefined })}
                          />
                          <TextInput
                            label="Расширение"
                            size="xs"
                            placeholder=".ts"
                            value={rule.extension ?? ""}
                            onChange={(event) => updateRule(index, { extension: event.currentTarget.value || undefined })}
                          />
                          <NumberInput
                            label="Мин. символов"
                            size="xs"
                            min={0}
                            hideControls
                            value={rule.minContextChars ?? ""}
                            onChange={(value) => updateRule(index, {
                              minContextChars: value === "" ? undefined : Number(value),
                            })}
                          />
                          <CaretRight size={14} weight="bold" style={{ marginBottom: 8, color: "var(--uya-text-muted)" }} />
                          <Select
                            label="Провайдер"
                            size="xs"
                            value={rule.providerId}
                            data={providerOptions}
                            onChange={(value) => { if (value) updateRule(index, { providerId: value }); }}
                          />
                          <ActionIcon
                            color="red"
                            aria-label={`Удалить правило ${index + 1}`}
                            onClick={() => setDraft((current) => current.filter((_, i) => i !== index))}
                            style={{ marginBottom: 2 }}
                          >
                            <Trash size={14} />
                          </ActionIcon>
                        </div>
                      </Paper>
                    );
                  })}
                </Stack>
              </ScrollArea.Autosize>
              <Group justify="flex-end" gap="xs" pt="md" mt="xs" style={{ borderTop: "1px solid var(--uya-border-subtle)" }}>
                <Button
                  variant="default"
                  leftSection={<Plus size={14} weight="bold" />}
                  disabled={!candidates.length}
                  onClick={() => setDraft((current) => [...current, { providerId: candidates[0].id }])}
                >
                  Добавить правило
                </Button>
                <Button type="submit" color="brand" loading={busy} disabled={!rpc}>
                  Сохранить
                </Button>
              </Group>
            </form>
          </Tabs.Panel>

          <Tabs.Panel value="usage">
            <UsagePanel rpc={rpc} active={opened && tab === "usage"} />
          </Tabs.Panel>

          <Tabs.Panel value="shortcuts">
            <ScrollArea.Autosize mah="52vh" type="auto" offsetScrollbars>
              <Stack gap="md" pr="xs">
                {shortcutCategories.map((category) => (
                  <section className="shortcut-section" key={category}>
                    <h3>{category}</h3>
                    {SHORTCUTS.filter((item) => item.category === category).map((item) => (
                      <div className="shortcut-row" key={item.id}>
                        <span>{item.label}</span>
                        <Group gap={4} wrap="nowrap">
                          {(isMac ? item.mac : item.other).map((keycap) => (
                            <Kbd key={keycap}>{keycap}</Kbd>
                          ))}
                        </Group>
                      </div>
                    ))}
                  </section>
                ))}
                <section className="shortcut-section">
                  <h3>Команды в поле ввода (/)</h3>
                  {SLASH_COMMANDS.map((cmd) => (
                    <div className="shortcut-row" key={cmd.name}>
                      <span>{cmd.description}</span>
                      <Code>{cmd.usage}</Code>
                    </div>
                  ))}
                </section>
              </Stack>
            </ScrollArea.Autosize>
          </Tabs.Panel>
        </Tabs>
        </Stack>
      )}
    </Modal>
  );
}
