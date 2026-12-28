import { Badge, Combobox, Group, InputBase, ScrollArea, Text, useCombobox } from "@mantine/core";
import { Check } from "@phosphor-icons/react";
import type { Provider } from "@ide/protocol";
import { ProviderIcon } from "./ProviderIcon";

interface Props {
  value: string | undefined;
  providers: Provider[];
  onChange: (providerId: string) => void;
}

export function ProviderPicker({ value, providers, onChange }: Props) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
  });
  const available = providers.filter((entry) => entry.available);
  const current = available.find((entry) => entry.id === value);
  const label = current?.name ?? (available.length ? "Выбрать провайдера" : "Нет доступных провайдеров");

  return (
    <Combobox
      store={combobox}
      withinPortal
      width={230}
      position="bottom-start"
      onOptionSubmit={(next) => {
        onChange(next);
        combobox.closeDropdown();
      }}
    >
      <Combobox.Target targetType="button" withExpandedAttribute>
        <InputBase
          component="button"
          type="button"
          size="xs"
          className="mantine-provider-trigger"
          disabled={!available.length}
          aria-label={`Провайдер · ${label}`}
          title={label}
          pointer
          onClick={() => combobox.toggleDropdown()}
          rightSection={<Combobox.Chevron size="xs" />}
          rightSectionPointerEvents="none"
          rightSectionWidth={20}
        >
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <ProviderIcon providerId={current?.id} size={13} framed={false} />
            <Text size="xs" fw={600} truncate="end">
              {label}
            </Text>
          </Group>
        </InputBase>
      </Combobox.Target>

      <Combobox.Dropdown>
        <Combobox.Options aria-label="Провайдеры">
          <ScrollArea.Autosize mah={280} type="auto">
            {available.map((entry) => {
              const selected = entry.id === value;
              const badgeLabel = entry.structured ? (entry.kind === "runtime" ? "Локально" : "CLI") : "TUI";
              return (
                <Combobox.Option value={entry.id} key={entry.id} active={selected} aria-selected={selected} title={entry.name}>
                  <Group gap={8} wrap="nowrap" justify="space-between">
                    <Group gap={8} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                      <ProviderIcon providerId={entry.id} size={13} framed={false} />
                      <Text size="xs" fw={520} truncate="end">{entry.name}</Text>
                    </Group>
                    <Group gap={6} wrap="nowrap">
                      <Badge size="xs" variant="light" color={entry.kind === "runtime" ? "teal" : "gray"} radius="sm">
                        {badgeLabel}
                      </Badge>
                      {selected && <Check size={12} weight="bold" color="var(--uya-accent)" />}
                    </Group>
                  </Group>
                </Combobox.Option>
              );
            })}
          </ScrollArea.Autosize>
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
