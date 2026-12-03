import { Combobox, Group, InputBase, Text, useCombobox } from "@mantine/core";
import { Brain, Check } from "@phosphor-icons/react";
import type { EffortLevel, Provider } from "@ide/protocol";

const AUTO_VALUE = "__uya_effort_auto__";

export const EFFORT_META: Readonly<Record<EffortLevel, { short: string; label: string; hint: string }>> = {
  minimal: { short: "Мин.", label: "Минимальное", hint: "Максимальная скорость, почти без рассуждения" },
  low: { short: "Низк.", label: "Низкое", hint: "Быстрые ответы с лёгким рассуждением" },
  medium: { short: "Сред.", label: "Среднее", hint: "Баланс скорости и глубины анализа" },
  high: { short: "Выс.", label: "Высокое", hint: "Глубокое рассуждение для сложных задач" },
  xhigh: { short: "Очень выс.", label: "Очень высокое", hint: "Расширенный глубокий анализ" },
  max: { short: "Макс.", label: "Максимальное", hint: "Максимальная глубина рассуждения" },
};

export const ALL_EFFORTS: readonly EffortLevel[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function resolveSupportedEfforts(provider: Provider | undefined, model: string | undefined): EffortLevel[] {
  if (!provider) return [];
  if (model && provider.modelEfforts && Object.hasOwn(provider.modelEfforts, model)) {
    return provider.modelEfforts[model];
  }
  return provider.supportedEfforts ?? [];
}

export function parseEffortArg(value: string): EffortLevel | "auto" | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "auto" || normalized === "default") return "auto";
  if (normalized === "min" || normalized === "off" || normalized === "none") return "minimal";
  if (normalized === "med") return "medium";
  if (ALL_EFFORTS.includes(normalized as EffortLevel)) return normalized as EffortLevel;
  return null;
}

interface Props {
  paneId: string;
  provider: Provider | undefined;
  model: string | undefined;
  effort: EffortLevel | undefined;
  onChange: (effort: EffortLevel | undefined) => void;
}

export function EffortPicker({ paneId, provider, model, effort, onChange }: Props) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
  });
  const supported = resolveSupportedEfforts(provider, model);
  if (!provider || !supported.length) return null;

  const activeEffort = effort && supported.includes(effort) ? effort : undefined;
  const triggerText = activeEffort ? EFFORT_META[activeEffort].short : "Auto";

  return (
    <Combobox
      store={combobox}
      withinPortal
      width={220}
      position="bottom-start"
      onOptionSubmit={(value) => {
        onChange(value === AUTO_VALUE ? undefined : (value as EffortLevel));
        combobox.closeDropdown();
      }}
    >
      <Combobox.Target targetType="button" withExpandedAttribute>
        <InputBase
          component="button"
          type="button"
          size="xs"
          pointer
          className="mantine-effort-trigger"
          data-effort-trigger={paneId}
          aria-label={`Reasoning effort for split: ${triggerText}`}
          title={
            activeEffort
              ? `Reasoning effort: ${EFFORT_META[activeEffort].label}`
              : `Reasoning effort: Auto${provider.defaultEffort ? ` (${EFFORT_META[provider.defaultEffort].label})` : ""}`
          }
          leftSection={<Brain size={12} weight={activeEffort ? "duotone" : "regular"} />}
          leftSectionWidth={22}
          rightSection={<Combobox.Chevron size="xs" />}
          rightSectionWidth={18}
          onClick={() => combobox.toggleDropdown()}
        >
          {triggerText}
        </InputBase>
      </Combobox.Target>

      <Combobox.Dropdown>
        <Combobox.Options aria-label="Reasoning efforts">
          <Combobox.Option value={AUTO_VALUE} active={!activeEffort} aria-selected={!activeEffort}>
            <Group gap={6} justify="space-between" wrap="nowrap">
              <div>
                <Text size="xs" fw={550}>
                  Auto{provider.defaultEffort ? ` (${EFFORT_META[provider.defaultEffort].label})` : ""}
                </Text>
                <Text size="10px" c="dimmed">Use provider default</Text>
              </div>
              {!activeEffort && <Check size={12} weight="bold" color="var(--uya-accent-text)" />}
            </Group>
          </Combobox.Option>
          {supported.map((level) => {
            const meta = EFFORT_META[level];
            const selected = activeEffort === level;
            return (
              <Combobox.Option value={level} key={level} active={selected} aria-selected={selected}>
                <Group gap={6} justify="space-between" wrap="nowrap">
                  <div>
                    <Text size="xs" fw={550}>{meta.label}</Text>
                    <Text size="10px" c="dimmed">{meta.hint}</Text>
                  </div>
                  {selected && <Check size={12} weight="bold" color="var(--uya-accent-text)" />}
                </Group>
              </Combobox.Option>
            );
          })}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
