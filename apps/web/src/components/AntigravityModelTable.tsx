import { Loader, UnstyledButton } from "@mantine/core";
import { ArrowClockwise, ArrowDown, Check } from "@phosphor-icons/react";
import { Fragment, useId, useRef, useState } from "react";
import { shortModelName } from "../workbenchStore";
import { getPeriodicElementByName, PERIODIC_ELEMENTS } from "./periodicElements";
import type { PeriodicElement } from "./periodicElements";
import classes from "./AntigravityModelTable.module.css";

const groups = Array.from({ length: 18 }, (_, index) => index + 1);
const periods = Array.from({ length: 7 }, (_, index) => index + 1);
const detachedSeries = [
  { period: 6, row: 9, name: "Лантаноиды", range: "57–71" },
  { period: 7, row: 10, name: "Актиноиды", range: "89–103" },
];

export type AntigravityModelFamily = "Orchestrator" | "Claude" | "Gemini" | "Модель";

export interface AntigravityModelPartition {
  elementModels: Map<PeriodicElement, string>;
  otherModels: string[];
}

export function getAntigravityModelElement(model: string): PeriodicElement | undefined {
  const id = model.toLowerCase().split("/").at(-1) ?? "";
  const parts: string[] = id.match(/\d+(?:\.\d+)+[a-z0-9]*|[^-_.:]+/g) ?? [];
  if (parts.includes("orchestrator") || parts.includes("claude")) return undefined;

  let element: PeriodicElement | undefined;
  for (const token of parts) {
    const match = getPeriodicElementByName(token);
    if (!match) continue;
    if (element && element !== match) return undefined;
    element = match;
  }
  return element;
}

export function partitionAntigravityModels(
  models: readonly string[],
  selectedModel?: string,
): AntigravityModelPartition {
  const elementModels = new Map<PeriodicElement, string>();
  const otherModels: string[] = [];
  const seen = new Set<string>();

  for (const raw of models) {
    const model = raw.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);

    const element = getAntigravityModelElement(model);
    if (!element) {
      otherModels.push(model);
      continue;
    }

    const existing = elementModels.get(element);
    if (!existing) {
      elementModels.set(element, model);
    } else if (model === selectedModel) {
      elementModels.set(element, model);
      otherModels.push(existing);
    } else {
      otherModels.push(model);
    }
  }

  return { elementModels, otherModels };
}

export function getAntigravityModelFamily(model: string): AntigravityModelFamily {
  const id = (model.toLowerCase().split("/").at(-1) ?? "").trim();
  const parts: string[] = id.match(/\d+(?:\.\d+)+[a-z0-9]*|[^-_.:]+/g) ?? [];
  if (parts.includes("orchestrator")) return "Orchestrator";
  if (parts.includes("claude")) return "Claude";
  if (parts.includes("gemini")) return "Gemini";
  return "Модель";
}

function familyBadgeLabel(family: AntigravityModelFamily): string {
  return family === "Orchestrator" ? "Оркестратор" : family;
}

function familyTone(family: AntigravityModelFamily): "orchestrator" | "claude" | "gemini" | "other" {
  switch (family) {
    case "Orchestrator":
      return "orchestrator";
    case "Claude":
      return "claude";
    case "Gemini":
      return "gemini";
    default:
      return "other";
  }
}

export function formatAntigravityModelName(model: string): string {
  const id = (model.split("/").at(-1) ?? model).trim();
  if (!id) return model;
  const tokens = id.split(/[-_]+/).filter(Boolean);
  const formatted: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (/^\d{1,2}$/.test(token) && index + 1 < tokens.length && /^\d{1,2}$/.test(tokens[index + 1]!)) {
      formatted.push(`${token}.${tokens[index + 1]}`);
      index += 1;
      continue;
    }
    formatted.push(token.charAt(0).toUpperCase() + token.slice(1));
  }
  return formatted.join(" ");
}

export interface AntigravityModelTableProps {
  models: readonly string[];
  selectedModel?: string;
  defaultModel?: string;
  unlistedConfiguredModel?: string;
  selected?: boolean;
  onSelect: (model: string | undefined) => void;
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
}

export function AntigravityModelTable({
  models,
  selectedModel,
  defaultModel,
  unlistedConfiguredModel,
  selected = true,
  onSelect,
  onRefresh,
  refreshing = false,
}: AntigravityModelTableProps) {
  const [internalRefreshing, setInternalRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const otherSectionRef = useRef<HTMLDivElement>(null);
  const otherHeadingId = useId();
  const isRefreshing = refreshing || internalRefreshing;
  const isAutoActive = selected && selectedModel === undefined;

  const choices = selectedModel && !models.includes(selectedModel) ? [selectedModel, ...models] : models;
  const { elementModels, otherModels } = partitionAntigravityModels(choices, selectedModel);
  const defaultLabel = defaultModel ? shortModelName(defaultModel) : undefined;

  async function handleRefresh() {
    if (!onRefresh || isRefreshing) return;
    setInternalRefreshing(true);
    setRefreshFailed(false);
    try {
      await onRefresh();
    } catch {
      setRefreshFailed(true);
    } finally {
      setInternalRefreshing(false);
    }
  }

  return (
    <div className={classes.wrapper} role="group" aria-label="Модели Antigravity">
      <div className={classes.header}>
        <div className={classes.headerTitleGroup}>
          <span className={classes.headerTitle}>Antigravity</span>
          {otherModels.length > 0 && (
            <UnstyledButton
              type="button"
              className={classes.jumpButton}
              onClick={() => otherSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
              title="Перейти к оркестраторам и другим моделям"
            >
              <span>Другие ({otherModels.length})</span>
              <ArrowDown size={11} aria-hidden="true" />
            </UnstyledButton>
          )}
        </div>
        <div className={classes.headerActions}>
          <UnstyledButton
            type="button"
            className={classes.autoButton}
            data-active={isAutoActive || undefined}
            aria-pressed={isAutoActive}
            title={defaultModel ? `Авто (по умолчанию) — ${defaultModel}` : "Использовать модель CLI по умолчанию"}
            onClick={() => onSelect(undefined)}
          >
            <span>Авто (по умолчанию)</span>
            {defaultLabel && <span className={classes.autoDefaultModel}>{defaultLabel}</span>}
            {isAutoActive && <Check size={12} weight="bold" className={classes.autoCheck} aria-hidden="true" />}
          </UnstyledButton>
          {onRefresh && (
            <UnstyledButton
              type="button"
              className={classes.refreshButton}
              disabled={isRefreshing}
              aria-busy={isRefreshing || undefined}
              aria-label="Обновить список моделей"
              title="Обновить список моделей"
              onClick={() => void handleRefresh()}
            >
              {isRefreshing
                ? <Loader size={12} aria-hidden="true" />
                : <ArrowClockwise size={13} aria-hidden="true" />}
              <span>Обновить</span>
            </UnstyledButton>
          )}
        </div>
      </div>

      {refreshFailed && (
        <p className={classes.noticeError} role="status">
          Не удалось обновить список моделей.
        </p>
      )}
      {unlistedConfiguredModel && (
        <p className={classes.noticeMuted}>
          В списке CLI нет {unlistedConfiguredModel}.
          {defaultModel ? ` В режиме «Авто» будет использована ${defaultModel}.` : ""}
        </p>
      )}

      <div
        className={classes.scroll}
        role="region"
        aria-label="Периодическая таблица моделей Antigravity"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.stopPropagation();
          }
        }}
      >
        <div className={classes.table}>
          {groups.map((group) => (
            <span
              key={group}
              aria-hidden="true"
              className={classes.coordinate}
              style={{ gridColumn: group + 1, gridRow: 1 }}
              title={`Группа ${group}`}
            >
              {group}
            </span>
          ))}
          {periods.map((period) => (
            <span
              key={period}
              aria-hidden="true"
              className={classes.coordinate}
              style={{ gridColumn: 1, gridRow: period + 1 }}
              title={`Период ${period}`}
            >
              {period}
            </span>
          ))}
          {detachedSeries.map(({ period, row, name, range }) => (
            <Fragment key={name}>
              <span
                className={classes.seriesRange}
                style={{ gridColumn: 4, gridRow: period + 1 }}
                title={name}
                aria-hidden="true"
              >
                {range}
              </span>
              <span className={classes.seriesName} style={{ gridColumn: "2 / 5", gridRow: row + 1 }} aria-hidden="true">
                {name}
              </span>
            </Fragment>
          ))}
          {PERIODIC_ELEMENTS.map((element) => {
            const { name, symbol, atomicNumber, group, period, column, row } = element;
            const model = elementModels.get(element);
            const style = { gridColumn: column + 1, gridRow: row + 1 };
            const series = group === undefined ? period : undefined;
            const mark = (
              <>
                <span className={classes.atomicNumber}>{atomicNumber}</span>
                <span className={classes.symbol}>{symbol}</span>
                <span className={classes.elementName}>{name}</span>
              </>
            );

            if (!model) {
              return (
                <span
                  key={symbol}
                  className={classes.cell}
                  data-element={symbol}
                  data-group={group}
                  data-series={series}
                  style={style}
                  title={name}
                  role="img"
                  aria-label={`${atomicNumber} · ${symbol} · ${name}, модель недоступна`}
                >
                  {mark}
                </span>
              );
            }

            const isSelected = selected && model === selectedModel;
            const isDefault = Boolean(defaultModel && model === defaultModel);

            return (
              <UnstyledButton
                key={symbol}
                type="button"
                className={classes.cell}
                data-element={symbol}
                data-group={group}
                data-series={series}
                data-default={isDefault || undefined}
                aria-label={`${symbol} · ${name}, ${model}${isDefault ? ", по умолчанию" : ""}`}
                aria-pressed={isSelected}
                title={isDefault ? `${model} · по умолчанию` : model}
                style={style}
                onClick={() => onSelect(model)}
              >
                {mark}
                {isSelected
                  ? <Check className={classes.stateMark} size={10} weight="bold" aria-hidden="true" />
                  : isDefault && <span className={classes.defaultDot} aria-hidden="true" />}
              </UnstyledButton>
            );
          })}
        </div>
      </div>
      <span className={classes.scrollHint}>Прокрутите таблицу по горизонтали</span>

      {otherModels.length > 0 && (
        <div ref={otherSectionRef} className={classes.otherSection} role="group" aria-labelledby={otherHeadingId}>
          <h3 id={otherHeadingId} className={classes.sectionHeading}>
            Оркестраторы и другие модели
          </h3>
          <div className={classes.otherGrid}>
            {otherModels.map((model) => {
              const isSelected = selected && model === selectedModel;
              const isDefault = Boolean(defaultModel && model === defaultModel);
              const family = getAntigravityModelFamily(model);
              const tone = familyTone(family);
              const readableName = formatAntigravityModelName(model);

              return (
                <UnstyledButton
                  key={model}
                  type="button"
                  className={classes.otherCard}
                  data-selected={isSelected || undefined}
                  data-family={tone}
                  aria-pressed={isSelected}
                  title={isDefault ? `${model} · по умолчанию` : model}
                  onClick={() => onSelect(model)}
                >
                  <span className={classes.otherCardHeader}>
                    <span className={classes.otherCardTitle}>{readableName}</span>
                    {isSelected && <Check size={13} weight="bold" className={classes.otherCheck} aria-hidden="true" />}
                  </span>
                  <span className={classes.otherCardMeta}>
                    <span className={classes.familyBadge} data-family={tone}>{familyBadgeLabel(family)}</span>
                    {isDefault && <span className={classes.defaultBadge}>По умолчанию</span>}
                    <span className={classes.modelId}>{model}</span>
                  </span>
                </UnstyledButton>
              );
            })}
          </div>
        </div>
      )}

      {elementModels.size === 0 && otherModels.length === 0 && (
        <p className={classes.noticeMuted} role="status">
          Список моделей пока пуст. Можно использовать режим «Авто» или обновить список.
        </p>
      )}
    </div>
  );
}
