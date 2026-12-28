import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ActionIcon, Button, Combobox, InputBase, Popover, Text, Tooltip } from "@mantine/core";
import { ArrowClockwise, CaretDown, Check, GridFour, List, MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { AntigravityModelTable, getAntigravityModelElement } from "./AntigravityModelTable";
import { ProviderIcon } from "./ProviderIcon";
import { HintTooltip } from "./Tooltip";
import { modelOptions } from "../modelCatalog";
import type { ModelOption } from "../modelCatalog";
import { shortModelName } from "../workbenchStore";

interface Props {
  paneId?: string;
  providers: readonly Provider[];
  lead?: Provider;
  unavailableLeadId?: string;
  selectedModel?: string;
  displayModel?: string;
  onSelect: (providerId: string, model?: string) => void;
  onRefresh?: () => Promise<void> | void;
}

function ModelCatalog({ providers, lead, selectedModel, onSelect, onRefresh }: Props) {
  const [previewId, setPreviewId] = useState(lead?.id);
  const [hoverId, setHoverId] = useState<string>();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<number>();
  const [table, setTable] = useState(false);
  const [refresh, setRefresh] = useState<"idle" | "busy" | "error">("idle");
  const input = useRef<HTMLInputElement>(null);
  const highlighted = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const preview = providers.find(({ id }) => id === previewId) ?? providers[0];
  const filter = query.trim();
  const acrossProviders = !!filter && providers.length > 1;
  const hasTable = preview?.id === "antigravity" && Boolean(preview.models?.some(getAntigravityModelElement));
  const showTable = table && hasTable && !filter;
  const options = preview ? modelOptions(providers, preview, lead?.id, selectedModel, filter) : [];
  const selected = (item: ModelOption) => item.provider.id === lead?.id && item.model === selectedModel;
  const initial = filter ? 0 : Math.max(0, options.findIndex(selected));
  const active = cursor !== undefined && cursor < options.length ? cursor : initial;

  useLayoutEffect(() => {
    highlighted.current?.scrollIntoView({ block: "nearest" });
  }, [active, filter, preview?.id, showTable]);

  // Crossing the provider rail on the way to the search box should not change its target.
  useEffect(() => {
    if (filter || showTable || !hoverId || hoverId === preview?.id) return;
    const timer = window.setTimeout(() => selectProvider(hoverId), 170);
    return () => window.clearTimeout(timer);
  }, [hoverId, preview?.id, filter, showTable]);

  if (!preview) return null;

  function selectProvider(id: string) {
    setHoverId(undefined);
    setPreviewId(id);
    setTable(false);
    setCursor(undefined);
  }

  async function refreshModels() {
    if (refresh === "busy" || !onRefresh) return;
    setRefresh("busy");
    try {
      await onRefresh();
      setRefresh("idle");
    } catch {
      setRefresh("error");
    }
  }

  function changeFilter(value: string) {
    setHoverId(undefined);
    setQuery(value);
    setCursor(undefined);
    setTable(false);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || showTable || !options.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setCursor((active + delta + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = options[active];
      if (item) onSelect(item.provider.id, item.model);
    }
  }

  const tableLabel = showTable ? "Список моделей" : "Периодическая таблица Antigravity";
  return (
    <div className="model-catalog" data-multi={providers.length > 1} data-table={!!showTable}>
      <div className="model-search">
        <MagnifyingGlass size={16} aria-hidden />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Поиск моделей"
          data-autofocus
          autoComplete="off"
          aria-expanded={!showTable}
          aria-controls={showTable ? undefined : listId}
          aria-autocomplete="list"
          aria-activedescendant={!showTable && options.length ? `${listId}-${active}` : undefined}
          placeholder={
            providers.length > 1
              ? "Найти модель или провайдера"
              : preview.kind === "cli"
                ? "Поиск или ID модели"
                : "Найти модель"
          }
          spellCheck={false}
          value={query}
          onChange={(e) => changeFilter(e.currentTarget.value)}
          onKeyDown={navigate}
        />
        {query && (
          <ActionIcon
            aria-label="Очистить поиск"
            size={25}
            onClick={() => {
              changeFilter("");
              input.current?.focus();
            }}
          >
            <X size={14} />
          </ActionIcon>
        )}
        {hasTable && !filter && (
          <Tooltip label={tableLabel}>
            <ActionIcon
              aria-label={tableLabel}
              aria-pressed={!!showTable}
              size={25}
              onClick={() => setTable(!showTable)}
            >
              {showTable ? <List size={16} /> : <GridFour size={16} />}
            </ActionIcon>
          </Tooltip>
        )}
        {onRefresh && (
          <Tooltip label="Обновить список моделей">
            <ActionIcon
              size={25}
              aria-label="Обновить список моделей"
              loading={refresh === "busy"}
              onClick={() => void refreshModels()}
            >
              <ArrowClockwise size={15} />
            </ActionIcon>
          </Tooltip>
        )}
      </div>
      {refresh === "error" && (
        <div className="model-refresh-error" role="status">Не удалось обновить список моделей.</div>
      )}
      <div className="model-catalog-body">
        {providers.length > 1 && !acrossProviders && (
          <div className="composer-provider-rail" role="group" aria-label="Провайдеры">
            {providers.map((provider) => (
              <button
                key={provider.id}
                type="button"
                className="composer-provider-tab"
                aria-pressed={preview.id === provider.id}
                aria-label={provider.id === lead?.id ? `${provider.name}, текущий провайдер` : provider.name}
                onClick={() => {
                  selectProvider(provider.id);
                  input.current?.focus();
                }}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse" && !showTable) setHoverId(provider.id);
                }}
                onPointerLeave={() => setHoverId(undefined)}
              >
                <ProviderIcon providerId={provider.id} size={16} framed={false} />
                <span>{provider.name}</span>
                {provider.id === lead?.id && <Check size={13} aria-hidden />}
              </button>
            ))}
          </div>
        )}
        {showTable ? (
          <div className="model-table">
            <AntigravityModelTable
              models={preview.models ?? []}
              selected={preview.id === lead?.id}
              selectedModel={preview.id === lead?.id ? selectedModel : undefined}
              defaultModel={preview.defaultModel}
              unlistedConfiguredModel={preview.unlistedConfiguredModel}
              onSelect={(model) => onSelect(preview.id, model)}
              onRefresh={onRefresh ? refreshModels : undefined}
              refreshing={refresh === "busy"}
            />
          </div>
        ) : (
          <div className="model-option-panel">
            {!filter && preview.unlistedConfiguredModel && (
              <p>В списке CLI нет {preview.unlistedConfiguredModel}. В режиме «Авто» используется {preview.defaultModel}.</p>
            )}
            <div role="listbox" aria-label="Модели" id={listId}>
              {options.map((item, i) => (
                <button
                  type="button"
                  role="option"
                  key={JSON.stringify([item.provider.id, item.model])}
                  ref={i === active ? highlighted : undefined}
                  id={`${listId}-${i}`}
                  tabIndex={-1}
                  className="composer-model-option"
                  data-highlighted={i === active}
                  aria-selected={selected(item)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(item.provider.id, item.model)}
                >
                  {item.custom && <Plus size={14} aria-hidden />}
                  <span>{item.custom ? `Использовать «${item.model}»` : item.model ?? "Авто"}</span>
                  {!item.model && <small>{item.provider.defaultModel ?? "По умолчанию в CLI"}</small>}
                  {acrossProviders && (
                    <small className="model-provider-hint">
                      <ProviderIcon providerId={item.provider.id} size={13} framed={false} />
                      {item.provider.name}
                    </small>
                  )}
                  {selected(item) && <Check size={15} weight="bold" aria-hidden />}
                </button>
              ))}
            </div>
            {!options.length && (
              <p role="status">{filter ? "Модели не найдены." : "Нет доступных моделей."}</p>
            )}
            {!filter && preview.kind === "cli" && !preview.models?.length && (
              <p>Введите ID модели или обновите список из CLI.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ComposerModelPicker(props: Props) {
  const { lead, displayModel, selectedModel, unavailableLeadId, paneId, providers, onSelect } = props;
  const [opened, setOpened] = useState(false);
  if (!providers.length) return null;
  const label = shortModelName(displayModel) || lead?.name || "Выбрать провайдера";
  const toggle = () => setOpened(!opened);
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position={paneId ? "bottom-start" : "top-start"}
      middlewares={{
        flip: { padding: 10 },
        shift: { padding: 10 },
        size: {
          padding: 10,
          apply({ availableHeight, elements }) {
            elements.floating.style.setProperty("--composer-model-available-height", `${Math.max(0, availableHeight - 2)}px`);
          },
        },
      }}
      transitionProps={{ duration: 90 }}
      trapFocus
      returnFocus
      withinPortal
      preventPositionChangeWhenVisible={false}
    >
      <Popover.Target>
        {paneId ? (
          <InputBase
            component="button"
            type="button"
            size="xs"
            pointer
            className="mantine-model-trigger"
            data-model-trigger={paneId}
            aria-label={`Модель · ${selectedModel ?? label}`}
            rightSection={<Combobox.Chevron size="xs" />}
            rightSectionWidth={20}
            onClick={toggle}
          >
            <span className="model-trigger-label">{selectedModel ? label : `Авто (${label})`}</span>
          </InputBase>
        ) : (
          <HintTooltip
            side="top"
            label={lead ? `${lead.name} · ${displayModel ?? "Авто"}` : "Выбрать модель"}
            shortcut="/model"
          >
            <Button
              data-agent-model-trigger="true"
              className="composer-select-trigger composer-model-settings"
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<ProviderIcon providerId={lead?.id ?? unavailableLeadId} size={14} framed={false} />}
              rightSection={<CaretDown size={11} aria-hidden className="composer-trigger-caret" />}
              onClick={toggle}
              aria-label={lead ? `Параметры модели — ${lead.name}${displayModel ? `, ${displayModel}` : ""}` : "Выбрать провайдера"}
            >
              <Text span size="xs" truncate="end">{label}</Text>
            </Button>
          </HintTooltip>
        )}
      </Popover.Target>
      <Popover.Dropdown p={0} className="model-chooser" aria-label="Выбор модели">
        <ModelCatalog
          {...props}
          onSelect={(providerId, model) => {
            onSelect(providerId, model);
            setOpened(false);
          }}
        />
      </Popover.Dropdown>
    </Popover>
  );
}
