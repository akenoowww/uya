import { UnstyledButton } from "@mantine/core";
import { Check } from "@phosphor-icons/react";
import { Fragment } from "react";
import { getPeriodicElementByName, PERIODIC_ELEMENTS } from "./periodicElements";
import type { PeriodicElement } from "./periodicElements";
import classes from "./AntigravityModelTable.module.css";

const groups = Array.from({ length: 18 }, (_, index) => index + 1);
const periods = Array.from({ length: 7 }, (_, index) => index + 1);
const detachedSeries = [
  { period: 6, row: 9, name: "Лантаноиды", range: "57–71" },
  { period: 7, row: 10, name: "Актиноиды", range: "89–103" },
];

export function getAntigravityModelElement(model: string): PeriodicElement | undefined {
  const id = model.toLowerCase().split("/").at(-1) ?? "";
  const parts: string[] = id.match(/\d+(?:\.\d+)+[a-z0-9]*|[^-_.:]+/g) ?? [];
  if (parts.includes("orchestrator")) return undefined;

  let element: PeriodicElement | undefined;
  for (const token of parts) {
    const match = getPeriodicElementByName(token);
    if (!match) continue;
    if (element && element !== match) return undefined;
    element = match;
  }
  return element;
}

interface Props {
  models: readonly string[];
  selectedModel?: string;
  onSelect: (model: string) => void;
}

export function AntigravityModelTable({ models, selectedModel, onSelect }: Props) {
  const modelsByElement = new Map<PeriodicElement, string>();
  for (const model of models) {
    const element = getAntigravityModelElement(model);
    if (element && (!modelsByElement.has(element) || model === selectedModel)) {
      modelsByElement.set(element, model);
    }
  }

  return (
    <div className={classes.wrapper} role="group" aria-label="Модели Antigravity по элементам">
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
            const model = modelsByElement.get(element);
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

            const selected = model === selectedModel;

            return (
              <UnstyledButton
                key={symbol}
                type="button"
                className={classes.cell}
                data-element={symbol}
                data-group={group}
                data-series={series}
                aria-label={`${symbol} · ${name}, ${model}`}
                aria-pressed={selected}
                title={model}
                style={style}
                onClick={() => onSelect(model)}
              >
                {mark}
                {selected && <Check className={classes.stateMark} size={9} weight="bold" aria-hidden="true" />}
              </UnstyledButton>
            );
          })}
        </div>
      </div>
      <span className={classes.scrollHint}>Прокрутите таблицу по горизонтали</span>
    </div>
  );
}
