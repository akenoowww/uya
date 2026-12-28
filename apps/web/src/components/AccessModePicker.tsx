import { Combobox, Group, InputBase, Text, useCombobox } from "@mantine/core";
import { Check, Eye, Lock, Wrench } from "@phosphor-icons/react";
import type { ExecutionMode, Provider } from "@ide/protocol";
import { resolveAccessMode } from "../workbenchStore";

export const AGENT_ACCESS_META: Readonly<Record<ExecutionMode, { label: string; short: string; desc: string }>> = {
  isolated: { label: "Изолированно", short: "Изолир.", desc: "Без рабочей папки проекта. Можно приложить контекст." },
  "read-only": { label: "Только чтение", short: "Чтение", desc: "Читать и искать файлы проекта без правок." },
  agent: { label: "Агент", short: "Агент", desc: "Разрешить поддерживаемые моделью правки и инструменты." },
};

export const ACCESS_MODE_META: Readonly<Record<ExecutionMode, { label: string; short: string; hint: string }>> = {
  isolated: { label: AGENT_ACCESS_META.isolated.label, short: "Чат", hint: AGENT_ACCESS_META.isolated.desc },
  "read-only": { label: AGENT_ACCESS_META["read-only"].label, short: "Чтение", hint: AGENT_ACCESS_META["read-only"].desc },
  agent: { label: AGENT_ACCESS_META.agent.label, short: "Агент", hint: AGENT_ACCESS_META.agent.desc },
};

export function parseAccessModeArg(raw: string): ExecutionMode | undefined {
  const value = raw.trim().toLowerCase();
  if (value === "isolated" || value === "chat" || value === "sandbox") return "isolated";
  if (value === "read-only" || value === "readonly" || value === "ro" || value === "explore" || value === "ask") return "read-only";
  if (value === "agent" || value === "edit" || value === "write") return "agent";
  return undefined;
}

function ModeIcon({ mode, size = 12 }: { mode: ExecutionMode; size?: number }) {
  if (mode === "agent") return <Wrench size={size} weight="duotone" color="var(--uya-accent)" aria-hidden="true" />;
  if (mode === "read-only") return <Eye size={size} weight="duotone" color="var(--uya-positive)" aria-hidden="true" />;
  return <Lock size={size} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />;
}

const ALL_MODES: readonly ExecutionMode[] = ["isolated", "read-only", "agent"];

export function AccessModePicker({
  paneId,
  provider,
  accessMode,
  hasWorkspace,
  onChange,
}: {
  paneId: string;
  provider: Provider | undefined;
  accessMode: ExecutionMode | undefined;
  hasWorkspace: boolean;
  onChange: (mode: ExecutionMode) => void;
}) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
  });
  const effective = resolveAccessMode(provider, accessMode, hasWorkspace);
  const supported = provider?.supportedModes ?? ["isolated"];
  const meta = ACCESS_MODE_META[effective];

  if (!provider?.structured) return null;

  return (
    <Combobox
      store={combobox}
      withinPortal
      position="bottom-start"
      width={276}
      onOptionSubmit={(value) => {
        onChange(value as ExecutionMode);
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
          data-mode-trigger={paneId}
          aria-label={`Режим доступа · ${meta.label}`}
          title={`${meta.label} · ${meta.hint}`}
          leftSection={<ModeIcon mode={effective} size={12} />}
          leftSectionWidth={22}
          rightSection={<Combobox.Chevron size="xs" />}
          rightSectionWidth={18}
          onClick={() => combobox.toggleDropdown()}
        >
          <span>{meta.short}</span>
        </InputBase>
      </Combobox.Target>

      <Combobox.Dropdown>
        <Combobox.Header>
          <Text size="xs" fw={600} tt="uppercase" c="dimmed" style={{ letterSpacing: "0.05em" }}>
            Режим доступа
          </Text>
        </Combobox.Header>
        <Combobox.Options aria-label="Режимы доступа к проекту">
          {ALL_MODES.map((mode) => {
            const info = ACCESS_MODE_META[mode];
            const modeSupported = supported.includes(mode);
            const disabled = mode !== "isolated" && !modeSupported;
            const selected = effective === mode;
            return (
              <Combobox.Option key={mode} value={mode} disabled={disabled} active={selected} aria-selected={selected}>
                <Group gap={8} wrap="nowrap" align="flex-start">
                  <span style={{ marginTop: 2 }}><ModeIcon mode={mode} size={13} /></span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <Group gap={6} wrap="nowrap">
                      <Text size="xs" fw={selected ? 650 : 500}>{info.label}</Text>
                      {!modeSupported && mode !== "isolated" && (
                        <Text size="xs" c="dimmed">(недоступно)</Text>
                      )}
                    </Group>
                    <Text size="xs" c="dimmed" lh={1.4}>{info.hint}</Text>
                  </div>
                  {selected && <Check size={12} weight="bold" color="var(--uya-accent)" aria-hidden="true" />}
                </Group>
              </Combobox.Option>
            );
          })}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
