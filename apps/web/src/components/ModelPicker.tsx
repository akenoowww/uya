import { useEffect, useState } from "react";
import { ActionIcon, Combobox, Group, InputBase, Popover, ScrollArea, Text, useCombobox } from "@mantine/core";
import { ArrowClockwise, Check, MagnifyingGlass, Plus, Sparkle } from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { resolveModel, shortModelName } from "../workbenchStore";
import { AntigravityModelTable } from "./AntigravityModelTable";

const DEFAULT_VALUE = "__uya_cli_default__";

interface Props {
  paneId: string;
  provider: Provider | undefined;
  configuredModel: string | undefined;
  onChange: (model: string | undefined) => void;
  onRefresh?: () => Promise<void> | void;
}

export function ModelPicker(props: Props) {
  if (props.provider?.id === "antigravity") {
    return <AntigravitySplitModelPicker {...props} provider={props.provider} />;
  }
  return <ModelCombobox {...props} />;
}

function AntigravitySplitModelPicker({ paneId, provider, configuredModel, onChange, onRefresh }: Props & { provider: Provider }) {
  const [opened, setOpened] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const model = resolveModel(provider, configuredModel);
  const label = model
    ? shortModelName(model)
    : provider.defaultModel
      ? `Авто (${shortModelName(provider.defaultModel)})`
      : "Авто";

  async function handleRefresh() {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      width="min(52rem, calc(100vw - 20px))"
      trapFocus
      returnFocus
      withinPortal
    >
      <Popover.Target>
        <InputBase
          component="button"
          type="button"
          size="xs"
          pointer
          className="mantine-model-trigger"
          data-model-trigger={paneId}
          aria-label={`Модель · ${model ?? label}`}
          title={model ?? `Авто (по умолчанию${provider.defaultModel ? `: ${provider.defaultModel}` : ""})`}
          rightSection={<Combobox.Chevron size="xs" />}
          rightSectionWidth={20}
          onClick={() => setOpened(!opened)}
        >
          <span className="model-trigger-label">{label}</span>
        </InputBase>
      </Popover.Target>
      <Popover.Dropdown
        aria-label="Модели Antigravity"
        style={{ maxHeight: "min(78vh, 36rem)", overflowY: "auto" }}
      >
        <AntigravityModelTable
          models={provider.models ?? []}
          selectedModel={model}
          defaultModel={provider.defaultModel}
          unlistedConfiguredModel={provider.unlistedConfiguredModel}
          onSelect={(nextModel) => {
            onChange(nextModel);
            setOpened(false);
          }}
          onRefresh={onRefresh ? handleRefresh : undefined}
          refreshing={refreshing}
        />
      </Popover.Dropdown>
    </Popover>
  );
}

function ModelCombobox({ paneId, provider, configuredModel, onChange, onRefresh }: Props) {
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const combobox = useCombobox({
    onDropdownClose: (source) => {
      combobox.resetSelectedOption();
      setQuery("");
      if (source === "keyboard") combobox.focusTarget();
    },
    onDropdownOpen: () => {
      combobox.focusSearchInput();
    },
  });

  const activeModel = resolveModel(provider, configuredModel);
  const models = provider?.models ?? [];
  const isCli = provider?.kind === "cli";
  const choices = isCli && activeModel && !models.includes(activeModel) ? [activeModel, ...models] : models;
  const trimmedQuery = query.trim();
  const filtered = choices.filter((name) => name.toLowerCase().includes(trimmedQuery.toLowerCase()));
  const { dropdownOpened, selectFirstOption, selectActiveOption } = combobox;
  useEffect(() => {
    if (!dropdownOpened) return;
    if (trimmedQuery) selectFirstOption();
    else selectActiveOption();
  }, [dropdownOpened, trimmedQuery, selectFirstOption, selectActiveOption]);

  if (!provider || (!models.length && !isCli)) return null;

  const validCustom = isCli
    && trimmedQuery.length > 0
    && !trimmedQuery.startsWith("-")
    && !/\s/.test(trimmedQuery)
    && !choices.includes(trimmedQuery);

  const label = activeModel
    ? shortModelName(activeModel)
    : provider.defaultModel
      ? `Авто (${shortModelName(provider.defaultModel)})`
      : "Авто";

  function handleSelect(val: string) {
    onChange(val === DEFAULT_VALUE ? undefined : val.slice("model:".length));
    combobox.closeDropdown();
    combobox.focusTarget();
  }

  return (
    <Combobox
      store={combobox}
      withinPortal
      width={275}
      position="bottom-start"
      onOptionSubmit={handleSelect}
    >
      <Combobox.Target targetType="button" withExpandedAttribute>
        <InputBase
          component="button"
          type="button"
          size="xs"
          pointer
          className="mantine-model-trigger"
          data-model-trigger={paneId}
          aria-label={`Модель · ${activeModel ?? label}`}
          title={activeModel ?? `Авто (по умолчанию${provider.defaultModel ? `: ${provider.defaultModel}` : ""})`}
          rightSection={<Combobox.Chevron size="xs" />}
          rightSectionWidth={20}
          onClick={() => combobox.toggleDropdown()}
        >
          <span className="model-trigger-label">{label}</span>
        </InputBase>
      </Combobox.Target>

      <Combobox.Dropdown>
        <Combobox.Search
          value={query}
          aria-label="Поиск моделей"
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={isCli ? "Поиск или свой ID модели…" : "Поиск локальных моделей…"}
          leftSection={<MagnifyingGlass size={13} aria-hidden="true" />}
          rightSection={onRefresh ? (
            <ActionIcon
              size="xs"
              variant="subtle"
              color="gray"
              aria-label="Обновить список моделей"
              title={isCli ? "Обновить модели из CLI" : "Обновить локальные модели"}
              loading={refreshing}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (refreshing) return;
                setRefreshing(true);
                void Promise.resolve(onRefresh())
                  .catch(() => undefined)
                  .finally(() => setRefreshing(false));
              }}
            >
              <ArrowClockwise size={12} aria-hidden="true" />
            </ActionIcon>
          ) : undefined}
          rightSectionPointerEvents={onRefresh ? "all" : "none"}
          spellCheck={false}
        />
        <Combobox.Options aria-label="Модели">
          <ScrollArea.Autosize mah={250} type="auto">
            {isCli && !trimmedQuery && (
              <Combobox.Option value={DEFAULT_VALUE} active={!activeModel} aria-selected={!activeModel}>
                <Group gap={7} wrap="nowrap" justify="space-between">
                  <Group gap={6} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                    <Sparkle size={12} weight="duotone" color="var(--uya-accent)" aria-hidden="true" />
                    <div style={{ minWidth: 0 }}>
                      <Text size="xs">Авто (по умолчанию)</Text>
                      {provider.defaultModel && (
                        <Text size="xs" c="dimmed" ff="monospace" truncate="end" title={provider.defaultModel}>{provider.defaultModel}</Text>
                      )}
                    </div>
                  </Group>
                  {!activeModel && <Check size={12} weight="bold" color="var(--uya-accent)" aria-hidden="true" />}
                </Group>
              </Combobox.Option>
            )}

            {filtered.map((item) => {
              const selected = activeModel === item;
              return (
                <Combobox.Option value={`model:${item}`} key={item} active={selected} aria-selected={selected} title={item}>
                  <Group gap={6} wrap="nowrap" justify="space-between">
                    <Text size="xs" ff="monospace" truncate="end">{item}</Text>
                    {selected && <Check size={12} weight="bold" color="var(--uya-accent)" aria-hidden="true" />}
                  </Group>
                </Combobox.Option>
              );
            })}

            {validCustom && (
              <Combobox.Option value={`model:${trimmedQuery}`}>
                <Group gap={6} wrap="nowrap">
                  <Plus size={12} weight="bold" color="var(--uya-accent)" aria-hidden="true" />
                  <Text size="xs" c="var(--uya-accent-text)" truncate="end" title={trimmedQuery}>Свой ID модели: «{trimmedQuery}»</Text>
                </Group>
              </Combobox.Option>
            )}

            {!filtered.length && !validCustom && (
              <Combobox.Empty>
                {isCli && !models.length && !trimmedQuery
                  ? "CLI не вернул модели. Введите свой ID модели или обновите список."
                  : "Модели не найдены"}
              </Combobox.Empty>
            )}
          </ScrollArea.Autosize>
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
