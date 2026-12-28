import { useRef, useState } from "react";
import { ActionIcon, Button, Group, NavLink, Popover, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { ArrowClockwise, CaretDown, CaretRight, Check, MagnifyingGlass } from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { AntigravityModelTable } from "./AntigravityModelTable";
import { ProviderIcon } from "./ProviderIcon";
import { shortModelName } from "../workbenchStore";

interface Props {
  providers: readonly Provider[];
  lead?: Provider;
  unavailableLeadId?: string;
  selectedModel?: string;
  displayModel?: string;
  onSelect: (providerId: string, model?: string) => void;
  onRefresh: () => Promise<void>;
}

function ProviderModels({ provider, selected, selectedModel, onChoose, onRefresh }: {
  provider: Provider;
  selected: boolean;
  selectedModel?: string;
  onChoose: (model?: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const models = provider.models ?? [];
  const choices = selectedModel && !models.includes(selectedModel) ? [selectedModel, ...models] : models;
  const filter = query.trim().toLowerCase();
  const filtered = choices.filter((model) => model.toLowerCase().includes(filter));

  async function refreshModels() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      await onRefresh();
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Stack gap={8}>
      <Group justify="space-between" gap={6} wrap="nowrap">
        <Text size="md" fw={650} truncate="end">{provider.name}</Text>
        <Group gap={4} wrap="nowrap">
          {provider.kind === "cli" && (
            <Button
              size="compact-xs" color="gray" variant={selected && !selectedModel ? "light" : "subtle"}
              rightSection={selected && !selectedModel ? <Check size={12} aria-hidden="true" /> : undefined}
              aria-pressed={selected && !selectedModel}
              title={provider.defaultModel ? `Модель CLI по умолчанию: ${provider.defaultModel}` : "Модель CLI по умолчанию"}
              onClick={() => onChoose()}
            >
              Авто
            </Button>
          )}
          <ActionIcon
            size="sm" variant="subtle" color="gray" loading={refreshing} onClick={() => void refreshModels()}
            aria-label="Обновить список моделей" title="Обновить список моделей"
          >
            <ArrowClockwise size={14} aria-hidden="true" />
          </ActionIcon>
        </Group>
      </Group>
      {refreshFailed && <Text size="xs" c="var(--uya-danger)" role="status">Не удалось обновить список моделей.</Text>}
      {provider.unlistedConfiguredModel && (
        <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
          В списке CLI нет {provider.unlistedConfiguredModel}. В режиме «Авто» будет использована {provider.defaultModel}.
        </Text>
      )}
      {choices.length > 6 && (
        <TextInput
          size="xs" placeholder="Найти модель" aria-label="Найти модель" spellCheck={false}
          leftSection={<MagnifyingGlass size={13} aria-hidden="true" />}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)}
        />
      )}
      {filtered.length > 0 && (
        <Stack gap={2}>
          {filtered.map((model) => {
            const isSelected = selected && model === selectedModel;
            const isDefault = provider.kind === "cli" && provider.defaultModel === model;
            return (
              <NavLink
                key={model} component="button" type="button" label={model}
                description={isDefault ? "По умолчанию" : undefined}
                title={isDefault ? `${model} · по умолчанию` : model}
                variant="subtle" color="gray" active={isSelected} aria-pressed={isSelected} className="composer-model-option"
                rightSection={isSelected ? <Check size={14} aria-hidden="true" /> : undefined}
                onClick={() => onChoose(model)}
              />
            );
          })}
        </Stack>
      )}
      {filtered.length === 0 && (
        <Text size="xs" c="dimmed" role="status">
          {filter ? "Модели не найдены." : provider.kind === "cli"
            ? "Можно выбрать модель CLI по умолчанию." : "Нет доступных моделей."}
        </Text>
      )}
    </Stack>
  );
}

export function ComposerModelPicker({ providers, lead, unavailableLeadId, selectedModel, displayModel, onSelect, onRefresh }: Props) {
  const [opened, setOpened] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [refreshingAntigravity, setRefreshingAntigravity] = useState(false);
  const compact = useMediaQuery("(max-width: 560px)");
  const panel = useRef<HTMLDivElement>(null);
  const currentTab = useRef<HTMLButtonElement>(null);
  const preview = providers.find(({ id }) => id === previewId) ?? lead ?? providers[0];
  const antigravity = providers.find(({ id }) => id === "antigravity");

  if (!preview) return null;

  function selectProvider() {
    setPreviewId(lead?.id ?? null);
    setOpened(true);
  }

  function chooseModel(model?: string) {
    onSelect(preview.id, model);
    setOpened(false);
  }

  async function refreshAntigravityModels() {
    if (refreshingAntigravity) return;
    setRefreshingAntigravity(true);
    try {
      await onRefresh();
    } finally {
      setRefreshingAntigravity(false);
    }
  }

  return (
    <>
      <Popover
        opened={opened} onChange={setOpened}
        position="top-start" width={antigravity ? "min(58rem, calc(100vw - 20px))" : "min(34rem, calc(100vw - 20px))"}
        middlewares={{
          flip: { padding: 10 },
          shift: { padding: 10 },
          size: {
            padding: 10,
            apply({ availableHeight, elements }) {
              elements.floating.style.setProperty("--composer-model-available-height", `${Math.max(0, availableHeight)}px`);
            },
          },
        }}
        transitionProps={{ duration: 0 }}
        trapFocus returnFocus withinPortal
        preventPositionChangeWhenVisible={false}
      >
        <Popover.Target>
          <Button
            data-agent-model-trigger="true"
            className="composer-select-trigger composer-model-settings"
            size="compact-xs" variant="subtle" color="gray"
            leftSection={<ProviderIcon providerId={lead?.id ?? unavailableLeadId ?? undefined} size={14} framed={false} />}
            rightSection={<CaretDown size={11} aria-hidden="true" className="composer-trigger-caret" />}
            onClick={() => opened ? setOpened(false) : selectProvider()}
            aria-label={lead ? `Параметры модели — ${lead.name}${displayModel ? `, ${displayModel}` : ""}` : "Выбрать провайдера"}
            title="Выбрать провайдера и модель"
          >
            <Text span size="xs" truncate="end">
              {shortModelName(displayModel) || lead?.name || "Выбрать провайдера"}
            </Text>
          </Button>
        </Popover.Target>
        <Popover.Dropdown p={0} aria-label="Выбор провайдера и модели">
          <Tabs
            orientation={compact ? "horizontal" : "vertical"} variant="pills" color="ink"
            value={preview.id} onChange={setPreviewId} keepMounted={false}
            className={`composer-model-discovery${antigravity ? " has-periodic-table" : ""}`}
            classNames={{ tab: "composer-provider-tab", tabLabel: "composer-provider-name" }}
          >
            <div className="composer-provider-rail">
              <Text size="xs" c="dimmed" fw={650} className="composer-provider-caption">Провайдеры</Text>
              <Tabs.List className="composer-provider-tabs" aria-label="Провайдеры">
                {providers.map((provider) => (
                  <Tabs.Tab
                    key={provider.id} value={provider.id}
                    ref={provider.id === preview.id ? currentTab : undefined}
                    data-autofocus={provider.id === preview.id || undefined}
                    leftSection={<ProviderIcon providerId={provider.id} size={16} framed={false} />}
                    rightSection={provider.id === lead?.id
                      ? <Check size={13} aria-hidden="true" />
                      : !compact ? <CaretRight size={11} aria-hidden="true" /> : undefined}
                    aria-label={provider.id === lead?.id ? `${provider.name}, текущий провайдер` : provider.name}
                    onPointerEnter={(event) => { if (event.pointerType === "mouse") setPreviewId(provider.id); }}
                    onKeyDown={(event) => {
                      if (compact || event.key !== "ArrowRight") return;
                      event.preventDefault();
                      panel.current?.querySelector<HTMLElement>("button, input")?.focus();
                    }}
                  >
                    {provider.name}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </div>
            {providers.map((provider) => (
              <Tabs.Panel
                key={provider.id} value={provider.id}
                ref={provider.id === preview.id ? panel : undefined}
                className="composer-model-option-panel"
                onKeyDown={(event) => {
                  if (compact || event.key !== "ArrowLeft" || event.target instanceof HTMLInputElement) return;
                  event.preventDefault();
                  currentTab.current?.focus();
                }}
              >
                {provider.id === preview.id && (provider.id === "antigravity" ? (
                  <AntigravityModelTable
                    models={provider.models ?? []}
                    selected={provider.id === lead?.id}
                    selectedModel={provider.id === lead?.id ? selectedModel : undefined}
                    defaultModel={provider.defaultModel}
                    unlistedConfiguredModel={provider.unlistedConfiguredModel}
                    onSelect={chooseModel}
                    onRefresh={refreshAntigravityModels}
                    refreshing={refreshingAntigravity}
                  />
                ) : (
                  <ProviderModels
                    provider={provider}
                    selected={provider.id === lead?.id}
                    selectedModel={provider.id === lead?.id ? selectedModel : undefined}
                    onRefresh={onRefresh}
                    onChoose={chooseModel}
                  />
                ))}
              </Tabs.Panel>
            ))}
          </Tabs>
        </Popover.Dropdown>
      </Popover>
    </>
  );
}
