import { UnstyledButton } from "@mantine/core";
import { CaretDown, Check, X } from "@phosphor-icons/react";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { getPeriodicElementByName, PERIODIC_ELEMENTS } from "./periodicElements";
import type { PeriodicElement } from "./periodicElements";
import classes from "./AntigravityModelTable.module.css";

const groups = Array.from({ length: 18 }, (_, index) => index + 1);
const periods = Array.from({ length: 7 }, (_, index) => index + 1);
const detachedSeries = [
  { period: 6, row: 9, name: "Лантаноиды", range: "57–71" },
  { period: 7, row: 10, name: "Актиноиды", range: "89–103" },
];

function modelParts(model: string): string[] {
  const id = model.split("/").at(-1) ?? "";
  return id.match(/\d+(?:\.\d+)+[a-z0-9]*|[^-_.:]+/gi) ?? [];
}

export function getAntigravityModelElement(model: string): PeriodicElement | undefined {
  let element: PeriodicElement | undefined;
  for (const token of modelParts(model.toLowerCase())) {
    const match = getPeriodicElementByName(token);
    if (!match) continue;
    if (element && element !== match) return undefined;
    element = match;
  }
  return element;
}

function modelLabel(model: string, element: PeriodicElement): string {
  const parts = modelParts(model);
  const gemini = parts[0]?.toLowerCase() === "gemini";
  if (gemini) parts.shift();
  const variant = parts.filter((part) => getPeriodicElementByName(part) !== element);
  const hasVersion = /^\d/.test(variant[0] ?? "");
  const words = variant.map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  if (gemini && hasVersion) words.unshift("Gemini");
  return words.join(" ") || model;
}

interface Props {
  models: readonly string[];
  selectedModel?: string;
  onSelect: (model: string) => void;
}

export function AntigravityModelTable({ models, selectedModel, onSelect }: Props) {
  const [expandedElement, setExpandedElement] = useState<PeriodicElement>();
  const variantPanelId = useId();
  const variantTrigger = useRef<HTMLButtonElement>(null);
  const firstVariant = useRef<HTMLButtonElement>(null);
  const modelsByElement = new Map<PeriodicElement, string[]>();
  for (const model of new Set(models)) {
    const element = getAntigravityModelElement(model);
    if (!element) continue;
    const variants = modelsByElement.get(element);
    if (variants) variants.push(model);
    else modelsByElement.set(element, [model]);
  }

  const expandedVariants = expandedElement ? modelsByElement.get(expandedElement) ?? [] : [];
  const variantsOpen = expandedVariants.length > 1;
  const labels = expandedElement ? expandedVariants.map((model) => modelLabel(model, expandedElement)) : [];
  useEffect(() => {
    if (variantsOpen) firstVariant.current?.focus();
    else if (expandedElement) setExpandedElement(undefined);
  }, [expandedElement, variantsOpen]);

  function closeVariants() {
    setExpandedElement(undefined);
    variantTrigger.current?.focus();
  }

  return (
    <div className={classes.wrapper} role="group" aria-label="Модели Antigravity по элементам">
      {variantsOpen && expandedElement && (
        <div
          className={classes.variantPanel}
          id={variantPanelId}
          role="group"
          aria-label={`Варианты модели ${expandedElement.name}`}
        >
          <div className={classes.variantHeading}>
            <strong>{expandedElement.symbol} · {expandedElement.name}</strong>
            <UnstyledButton
              type="button" className={classes.close} aria-label="Закрыть варианты"
              onClick={closeVariants}
            >
              <X size={13} aria-hidden="true" />
            </UnstyledButton>
          </div>
          <div className={classes.variantChoices}>
            {expandedVariants.map((model, index) => {
              const shortLabel = labels[index];
              const collision = labels.indexOf(shortLabel) !== labels.lastIndexOf(shortLabel);
              const label = collision ? model : shortLabel;
              const selected = model === selectedModel;
              return (
                <UnstyledButton
                  key={model}
                  ref={index === 0 ? firstVariant : undefined}
                  type="button"
                  aria-label={collision ? model : `${label} (${model})`}
                  aria-pressed={selected}
                  title={model}
                  className={classes.variant}
                  onClick={() => onSelect(model)}
                >
                  <span>{label}</span>
                  {selected && <Check aria-hidden="true" size={12} weight="bold" />}
                </UnstyledButton>
              );
            })}
          </div>
        </div>
      )}
      <div
        className={classes.scroll}
        role="region"
        aria-label="Периодическая таблица"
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
                className={classes.seriesRange} style={{ gridColumn: 4, gridRow: period + 1 }}
                title={name} aria-hidden="true"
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
            const variants = modelsByElement.get(element);
            const style = { gridColumn: column + 1, gridRow: row + 1 };
            const series = group === undefined ? period : undefined;
            const mark = (
              <>
                <span className={classes.atomicNumber}>{atomicNumber}</span>
                <span className={classes.symbol}>{symbol}</span>
                <span className={classes.elementName}>{name}</span>
              </>
            );

            if (!variants) {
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

            const multiple = variants.length > 1;
            const model = variants[0];
            const selected = selectedModel !== undefined && variants.includes(selectedModel);
            const expanded = variantsOpen && expandedElement === element;
            const description = multiple
              ? `вариантов ${variants.length}${selected ? `, выбрана ${selectedModel}` : ""}`
              : model;

            return (
              <UnstyledButton
                key={symbol}
                type="button"
                className={classes.cell}
                data-element={symbol}
                data-group={group}
                data-series={series}
                data-selected={selected || undefined}
                aria-label={`${symbol} · ${name}, ${description}`}
                aria-pressed={multiple ? undefined : selected}
                aria-expanded={multiple ? expanded : undefined}
                aria-controls={expanded ? variantPanelId : undefined}
                title={multiple ? `Варианты модели ${name}` : model}
                style={style}
                onClick={(event) => {
                  if (!multiple) {
                    onSelect(model);
                    return;
                  }
                  variantTrigger.current = event.currentTarget;
                  setExpandedElement(expanded ? undefined : element);
                }}
              >
                {mark}
                {selected
                  ? <Check className={classes.stateMark} size={9} weight="bold" aria-hidden="true" />
                  : multiple && <CaretDown className={classes.stateMark} size={8} weight="bold" aria-hidden="true" />}
              </UnstyledButton>
            );
          })}
        </div>
      </div>
      <span className={classes.scrollHint}>Прокрутите таблицу по горизонтали</span>
    </div>
  );
}
