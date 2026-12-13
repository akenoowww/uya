import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  ActionIcon, Alert, Badge, Button, Checkbox, Code, DataList, Divider, Fieldset, Grid, Group, Kbd, Switch,
  Modal, NumberInput, Paper, Progress, Radio, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Tabs, Text, Textarea, TextInput, Title,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  ChartBar, GearSix, Keyboard, PlugsConnected,
  Plus, ShieldCheck, SlidersHorizontal, Trash,
} from "@phosphor-icons/react";
import type { CustomProviderInput, Provider, RoutingRule, RpcCall, UsageStats } from "@ide/protocol";
import { browserOnly, errorMessage } from "./bridge";
import { ProviderIcon } from "./components/ProviderIcon";
import { useWelcomeSnow } from "./components/WelcomeLandscape";
import { ProviderConnections } from "./ProviderConnections";
import { ProjectAccessSettings } from "./ProjectAccessSettings";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import "./settings.css";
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
  showGeneral: () => void;
  showProviders: () => void;
  showRules: () => void;
  showUsage: () => void;
  showShortcuts: () => void;
}

const sections = [
  { value: "general", label: "Общие", icon: GearSix },
  { value: "providers", label: "Подключения", icon: PlugsConnected },
  { value: "project", label: "Проект и доступ", icon: ShieldCheck },
  { value: "rules", label: "Маршрутизация", icon: SlidersHorizontal },
  { value: "usage", label: "Статистика", icon: ChartBar },
  { value: "shortcuts", label: "Клавиши", icon: Keyboard },
] as const;
type SettingsTab = typeof sections[number]["value"];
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
      <Stack gap="sm">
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
          label="Использовать свой CLI в чате"
          description={isMac
            ? "Команда получает запрос через stdin и отвечает через stdout. В этом режиме macOS ограничивает запись временной папкой и блокирует сеть."
            : "Чат с произвольным CLI доступен на macOS. В Windows его можно запустить в терминале."}
          disabled={!isMac && !structured}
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
    setStats(null);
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
        <Text id="settings-stats-period" size="sm" fw={500}>Период</Text>
        <SegmentedControl
          size="xs"
          value={days}
          aria-labelledby="settings-stats-period"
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
      {rpc && stats && (!stats.byProvider.length ? (
        <Text size="xs" c="dimmed" py="md">За последние {stats.days} дн. запусков не было.</Text>
      ) : (
        <Stack gap="xs">
          <SimpleGrid type="container" cols={{ base: 2, "32rem": 4 }} spacing="xs">
            <Stack gap={2}>
              <Text size="xs" c="dimmed">Запуски</Text>
              <Text size="lg" fw={600}>{stats.totalRuns}</Text>
            </Stack>
            <Stack gap={2}>
              <Text size="xs" c="dimmed">Успешно</Text>
              <Text size="lg" fw={600} c={overallSuccess >= 90 ? "teal" : "yellow"}>{overallSuccess}%</Text>
            </Stack>
            <Stack gap={2}>
              <Text size="xs" c="dimmed">Сред. TTFT</Text>
              <Text size="lg" fw={600}>
                {overallTtft !== undefined
                  ? overallTtft < 1000 ? `${overallTtft} мс` : `${(overallTtft / 1000).toFixed(1)} с`
                  : "—"}
              </Text>
            </Stack>
            <Stack gap={2}>
              <Text size="xs" c="dimmed">
                {totals && totals.costUsd > 0 ? "Оценка" : "Токены"}
              </Text>
              <Text size="lg" fw={600}>
                {totals && totals.costUsd > 0
                  ? `~$${totals.costUsd < 0.01 ? totals.costUsd.toFixed(4) : totals.costUsd.toFixed(2)}`
                  : totals ? totals.tokens.toLocaleString() : 0}
              </Text>
              {overallCachePct > 0 && (
                <Text size="10px" c="teal" ff="monospace">{overallCachePct}% из кэша</Text>
              )}
            </Stack>
          </SimpleGrid>

          <Divider my="xs" />
          {stats.byProvider.map((row) => {
            const rate = row.runs > 0 ? Math.round((row.succeeded / row.runs) * 100) : 0;
            const share = stats.totalRuns > 0 ? Math.round((row.runs / stats.totalRuns) * 100) : 0;
            const rowCachePct = row.inputTokens > 0 && row.cachedInputTokens
              ? Math.min(100, Math.round((row.cachedInputTokens / row.inputTokens) * 100))
              : 0;
            const effortEntries = Object.entries(row.efforts);
            return (
              <Paper key={row.providerId} p="sm" withBorder>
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
                      {rate}% успешно
                    </Badge>
                  </Group>
                </Group>
                <Progress value={share} aria-label={`Доля запусков: ${share}%`} size={4} color="brand" mb={6} radius="xl" />
                <Group gap="md" wrap="wrap">
                  <Text size="xs" c="dimmed" ff="monospace">
                    TTFT: {row.avgTtftMs !== undefined
                      ? row.avgTtftMs < 1000 ? `${row.avgTtftMs} мс` : `${(row.avgTtftMs / 1000).toFixed(1)} с`
                      : "—"}
                  </Text>
                  <Text size="xs" c="dimmed" ff="monospace">
                    Вход: {row.inputTokens.toLocaleString()}{rowCachePct > 0 ? ` (${rowCachePct}% кэш)` : ""}
                  </Text>
                  <Text size="xs" c="dimmed" ff="monospace">
                    Выход: {row.outputTokens.toLocaleString()}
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
      ))}
    </Stack>
  );
}

export function SettingsDialog({ controls, providers, rules, rpc, onRefresh, onRules }: Props & {
  controls: React.RefObject<SettingsControls | null>;
}) {
  const [opened, setOpened] = useState(false);
  const [tab, setTab] = useState<SettingsTab>("general");
  const { setUiMode } = useWorkbench();
  const uiMode = useWorkbenchState((state) => state.uiMode);
  const { preference: themePreference, setPreference: setThemePreference } = useColorScheme();
  const [welcomeSnow, setWelcomeSnow] = useWelcomeSnow();
  const compact = useMediaQuery("(max-width: 700px)");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<ProviderAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ section: SettingsTab; message: string } | null>(null);
  const [draft, setDraft] = useState<RoutingRule[]>([]);
  const candidates = providers.filter((provider) => provider.available && provider.structured);

  function open(nextTab: SettingsTab) {
    setTab(nextTab);
    if (!opened) {
      setAction(null);
      setError(null);
      setDraft(rules);
    }
    setOpened(true);
  }

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab, action?.kind]);

  useImperativeHandle(controls, () => ({
    showGeneral: () => open("general"),
    showProviders: () => open("providers"),
    showRules: () => open("rules"),
    showUsage: () => open("usage"),
    showShortcuts: () => open("shortcuts"),
  }), [opened, rules]);

  async function perform(operation: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError({ section: tab, message: errorMessage(reason) });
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
      setDraft((current) => current.filter((rule) => rule.providerId !== provider.id));
      setAction(null);
      await onRefresh();
    });
  }

  function updateRule(index: number, patch: Partial<RoutingRule>) {
    setDraft((current) => current.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
  }

  const shortcutCategories = ["Навигация", "Чат и агенты", "Рабочая область"] as const;
  const heading = sections.find((section) => section.value === tab)!.label;

  return (
    <Modal
      opened={opened}
      onClose={() => setOpened(false)}
      title="Настройки"
      closeButtonProps={{ "aria-label": "Закрыть настройки" }}
      size="58rem"
      centered
      classNames={{ content: "preferences-window", body: "preferences-body" }}
    >
      <Tabs
        className="preferences-layout"
        value={tab}
        onChange={(value) => {
          const section = sections.find((item) => item.value === value);
          if (section) setTab(section.value);
        }}
        orientation={compact ? "horizontal" : "vertical"}
        variant="pills"
      >
        <Tabs.List className="preferences-nav" p="xs" aria-label="Разделы настроек">
          {sections.filter(({ value }) => !browserOnly || value === "general" || value === "shortcuts").map(({ value, label, icon: Icon }) => (
            <Tabs.Tab key={value} value={value} data-autofocus={value === tab || undefined}
              styles={compact ? undefined : { tabLabel: { textAlign: "start" } }}
              leftSection={<Icon size={16} aria-hidden="true" />}>
              {label}
            </Tabs.Tab>
          ))}
        </Tabs.List>

        <ScrollArea
          className="preferences-scroll"
          type="auto"
          scrollbars="y"
          offsetScrollbars="present"
          overscrollBehavior="contain"
          viewportRef={bodyRef}
          classNames={{ viewport: "mantine-focus-auto" }}
          viewportProps={{ role: "region", tabIndex: 0, "aria-labelledby": "settings-page-heading" }}
        >
          <Stack gap="lg" p={compact ? "md" : "lg"}>
            <Title order={2} size="h3" id="settings-page-heading">{heading}</Title>
            {error?.section === tab && <Alert color="red" role="alert" variant="light">{error.message}</Alert>}
            <Tabs.Panel value="general">
              <Stack gap="md">
                <Fieldset legend="Тема интерфейса" radius="md">
                  <SegmentedControl
                    fullWidth
                    size="sm"
                    value={themePreference}
                    aria-label="Тема интерфейса"
                    onChange={(value) => setThemePreference(value as ColorSchemePreference)}
                    data={[{ value: "auto", label: "Системная" }, { value: "light", label: "Светлая" }, { value: "dark", label: "Тёмная" }]}
                  />
                  <Switch mt="md" label="Снег над горами в новом чате" checked={welcomeSnow}
                    onChange={(event) => setWelcomeSnow(event.currentTarget.checked)} />
                </Fieldset>
                {browserOnly ? <Fieldset legend="Режим черновиков" radius="md">
                  <Text size="sm">Текст и импортированные файлы хранятся в памяти вкладки. Скопируйте нужные черновики или скачайте их из предпросмотра перед обновлением страницы.</Text>
                  <Text size="sm" mt="xs" c="dimmed">Доступ к проектам, моделям и терминалу есть в настольной версии Uya.</Text>
                </Fieldset> : <Fieldset legend="Рабочий интерфейс" radius="md">
                  <Radio.Group value={uiMode} aria-label="Рабочий интерфейс"
                    onChange={(value) => setUiMode(value === "classic" ? "classic" : "agent")}>
                    <Stack gap="md">
                      <Radio value="agent" label="Агент" description="Чат с панелью файлов и изменений." />
                      <Radio value="classic" label="Классический" description="Редактор с отдельными панелями чатов и терминала." />
                    </Stack>
                  </Radio.Group>
                </Fieldset>}
              </Stack>
            </Tabs.Panel>

            <Tabs.Panel value="providers">
              {action?.kind === "remove" ? (
                <Stack gap="sm">
                  <Text fw={600}>Удалить {action.provider.name}?</Text>
                  <Text size="sm" c="dimmed">Также будут удалены правила маршрутизации для этого подключения.</Text>
                  <Group justify="flex-end">
                    <Button variant="default" disabled={busy} onClick={() => setAction(null)}>Отмена</Button>
                    <Button color="red" loading={busy} onClick={() => removeProvider(action.provider)}>Удалить</Button>
                  </Group>
                </Stack>
              ) : action ? (
                <>
                  <Title order={3} size="h5" mb="md">{action.kind === "create" ? "Добавить свой CLI" : "Изменить подключение"}</Title>
                  <CustomProviderForm key={action.kind === "edit" ? action.provider.id : "create"}
                    provider={action.kind === "edit" ? action.provider : undefined}
                    onSave={saveProvider} onCancel={() => setAction(null)} busy={busy} />
                </>
              ) : (
                <ProviderConnections providers={providers} rpcAvailable={Boolean(rpc)} busy={busy}
                  onRefresh={() => { if (rpc && !busy) void perform(onRefresh); }}
                  onCreate={() => setAction({ kind: "create" })}
                  onEdit={(provider) => setAction({ kind: "edit", provider })}
                  onRemove={(provider) => setAction({ kind: "remove", provider })}
                  onClose={() => setOpened(false)} />
              )}
            </Tabs.Panel>

            <Tabs.Panel value="project">
              <ProjectAccessSettings onClose={() => setOpened(false)} />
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
                <Stack gap="sm">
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
                      <Fieldset key={index} legend={`Правило ${index + 1}`} radius="md">
                        <Grid align="flex-end" gap="sm">
                          <Grid.Col span={{ base: 12, sm: 4 }}>
                            <TextInput label="Тег" value={rule.tag ?? ""}
                              onChange={(event) => updateRule(index, { tag: event.currentTarget.value || undefined })} />
                          </Grid.Col>
                          <Grid.Col span={{ base: 12, sm: 4 }}>
                            <TextInput label="Расширение" placeholder=".ts" value={rule.extension ?? ""}
                              onChange={(event) => updateRule(index, { extension: event.currentTarget.value || undefined })} />
                          </Grid.Col>
                          <Grid.Col span={{ base: 12, sm: 4 }}>
                            <NumberInput label="Мин. символов" min={0} value={rule.minContextChars ?? ""}
                              onChange={(value) => updateRule(index, { minContextChars: value === "" ? undefined : Number(value) })} />
                          </Grid.Col>
                          <Grid.Col span="auto">
                            <Select label="Провайдер" data={providerOptions} value={rule.providerId}
                              searchable={providerOptions.length > 5} nothingFoundMessage="Нет совпадений"
                              allowDeselect={false} onChange={(value) => { if (value) updateRule(index, { providerId: value }); }} />
                          </Grid.Col>
                          <Grid.Col span="content">
                            <ActionIcon color="red" variant="subtle" size="lg" aria-label={`Удалить правило ${index + 1}`}
                              onClick={() => setDraft((current) => current.filter((_, i) => i !== index))}>
                              <Trash size={16} />
                            </ActionIcon>
                          </Grid.Col>
                        </Grid>
                      </Fieldset>
                    );
                  })}
                </Stack>
                <Divider my="md" />
                <Group justify="flex-end" gap="xs">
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
              <Stack gap="lg">
                {shortcutCategories.filter((category) => SHORTCUTS.some((item) => item.category === category)).map((category) => (
                  <Stack component="section" gap="xs" key={category}>
                    <Title order={3} size="h5">{category}</Title>
                    <DataList size="sm" gap="xs" withDivider labelWidth="55%">
                      {SHORTCUTS.filter((item) => item.category === category).map((item) => (
                        <DataList.Item key={item.id}>
                          <DataList.ItemLabel>{item.label}</DataList.ItemLabel>
                          <DataList.ItemValue>
                            <Group gap={4}>{(isMac ? item.mac : item.other).map((keycap) => <Kbd key={keycap}>{keycap}</Kbd>)}</Group>
                          </DataList.ItemValue>
                        </DataList.Item>
                      ))}
                    </DataList>
                  </Stack>
                ))}
                <Stack component="section" gap="xs">
                  <Title order={3} size="h5">Команды в поле ввода (/)</Title>
                  <DataList size="sm" gap="xs" withDivider labelWidth="55%">
                    {SLASH_COMMANDS.map((cmd) => (
                      <DataList.Item key={cmd.name}>
                        <DataList.ItemLabel>{cmd.description}</DataList.ItemLabel>
                        <DataList.ItemValue><Code style={{ overflowWrap: "anywhere" }}>{cmd.usage}</Code></DataList.ItemValue>
                      </DataList.Item>
                    ))}
                  </DataList>
                </Stack>
              </Stack>
            </Tabs.Panel>
          </Stack>
        </ScrollArea>
      </Tabs>
    </Modal>
  );
}
