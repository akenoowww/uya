import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, Group, Modal, NavLink, Popover, Stack, Tabs, Text, TextInput } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { ArrowClockwise, ArrowsOutSimple, CaretDown, CaretRight, Check, MagnifyingGlass } from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { AntigravityModelTable, getAntigravityModelElement } from "./AntigravityModelTable";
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

function ProviderModels({ provider, selected, selectedModel, onChoose, onRefresh, onExpand, expanded = false }: {
  provider: Provider;
  selected: boolean;
  selectedModel?: string;
  onChoose: (model?: string) => void;
  onRefresh: () => Promise<void>;
  onExpand?: () => void;
  expanded?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const periodic = provider.id === "antigravity";
  const models = provider.models ?? [];
  const choices = !periodic && selectedModel && !models.includes(selectedModel) ? [selectedModel, ...models] : models;
  const filter = query.trim().toLowerCase();
  const filtered = choices.filter((model) => model.toLowerCase().includes(filter));
  const otherModels = periodic ? filtered.filter((model) => !getAntigravityModelElement(model)) : filtered;
  const showPeriodic = periodic && (!filter || filtered.some((model) => getAntigravityModelElement(model)));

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
      <Group justify={expanded ? "flex-end" : "space-between"} gap={6} wrap="nowrap">
        {!expanded && <Text size="md" fw={650} truncate="end">{provider.name}</Text>}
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
          {periodic && onExpand && (
            <ActionIcon
              size="sm" variant="subtle" color="gray" onClick={onExpand}
              aria-label="Развернуть таблицу" title="Развернуть таблицу"
            >
              <ArrowsOutSimple size={15} aria-hidden="true" />
            </ActionIcon>
          )}
        </Group>
      </Group>
      {refreshFailed && <Text size="xs" c="var(--uya-danger)" role="status">Не удалось обновить список моделей.</Text>}
      {choices.length > 6 && (
        <TextInput
          size="xs" placeholder="Найти модель" aria-label="Найти модель" spellCheck={false}
          leftSection={<MagnifyingGlass size={13} aria-hidden="true" />}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)}
        />
      )}
      {showPeriodic && (
        <AntigravityModelTable models={filtered} selectedModel={selectedModel} onSelect={onChoose} />
      )}
      {otherModels.length > 0 && (
        <Stack gap={2}>
          {showPeriodic && <Text size="xs" c="dimmed" fw={600}>Другие модели</Text>}
          {otherModels.map((model) => {
            const isSelected = model === selectedModel;
            return (
              <NavLink
                key={model} component="button" type="button" label={model} title={model}
                color="brand" active={isSelected} aria-pressed={isSelected} className="composer-model-option"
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
  const [expanded, setExpanded] = useState(false);
  const compact = useMediaQuery("(max-width: 560px)");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const currentTab = useRef<HTMLButtonElement>(null);
  const preview = providers.find(({ id }) => id === previewId) ?? lead ?? providers[0];
  const antigravity = providers.find(({ id }) => id === "antigravity");

  useEffect(() => {
    if (!antigravity) setExpanded(false);
  }, [antigravity]);

  if (!preview) return null;

  function selectProvider() {
    setPreviewId(lead?.id ?? null);
    setOpened(true);
  }

  function closeExpanded() {
    setExpanded(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return (
    <>
      <Popover
        opened={opened} onChange={setOpened}
        position="top-start" width={antigravity ? "min(54rem, calc(100vw - 20px))" : "min(34rem, calc(100vw - 20px))"}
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
        trapFocus returnFocus={!expanded} withinPortal
        preventPositionChangeWhenVisible={false}
      >
        <Popover.Target>
          <Button
            ref={trigger}
            data-agent-model-trigger="true"
            className="composer-model-settings"
            size="xs" variant="subtle" color="gray"
            leftSection={<ProviderIcon providerId={lead?.id ?? unavailableLeadId ?? undefined} size={14} framed={false} />}
            rightSection={<CaretDown size={11} aria-hidden="true" />}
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
                {provider.id === preview.id && (
                  <ProviderModels
                    provider={provider}
                    selected={provider.id === lead?.id}
                    selectedModel={provider.id === lead?.id ? selectedModel : undefined}
                    onRefresh={onRefresh}
                    onExpand={() => {
                      setOpened(false);
                      setExpanded(true);
                    }}
                    onChoose={(model) => {
                      onSelect(provider.id, model);
                      setOpened(false);
                    }}
                  />
                )}
              </Tabs.Panel>
            ))}
          </Tabs>
        </Popover.Dropdown>
      </Popover>
      {expanded && antigravity && (
        <Modal
          opened onClose={closeExpanded}
          title="Модели Antigravity" fullScreen returnFocus={false}
          transitionProps={{ duration: 0 }}
        >
          <div className="composer-periodic-expanded">
            <ProviderModels
              provider={antigravity} selected={lead?.id === antigravity.id}
              selectedModel={lead?.id === antigravity.id ? selectedModel : undefined}
              onRefresh={onRefresh} expanded
              onChoose={(model) => {
                onSelect(antigravity.id, model);
                closeExpanded();
              }}
            />
          </div>
        </Modal>
      )}
    </>
  );
}
