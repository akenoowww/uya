import { useMemo } from "react";
import {
  Button, Checkbox, Divider, Group, Modal, SegmentedControl, Select, Stack, Text, UnstyledButton,
} from "@mantine/core";
import { Crown, PlugsConnected, Sparkle } from "@phosphor-icons/react";
import type { EffortLevel } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { ProviderIcon } from "./ProviderIcon";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  providerDefaultRole, resolveLeadProvider, resolveModel, resolveRaceProviders, resolveTeamProviders,
} from "../workbenchStore";
import type { UiLayoutMode } from "../workbenchStore";

export function TeamModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const {
    setLeadProvider, toggleTeamProvider, toggleRaceProvider, setUiMode, openSynapse, openProviders,
  } = useWorkbench();

  const {
    providers, leadProviderId, leadModel, leadEffort, teamProviderIds, raceProviderIds, uiMode,
  } = useWorkbenchState(useShallow((state) => ({
    providers: state.providers,
    leadProviderId: state.leadProviderId,
    leadModel: state.leadModel,
    leadEffort: state.leadEffort,
    teamProviderIds: state.teamProviderIds,
    raceProviderIds: state.raceProviderIds,
    uiMode: state.uiMode,
  })));

  const availableStructured = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const lead = useMemo(
    () => resolveLeadProvider(providers, leadProviderId),
    [providers, leadProviderId],
  );
  const activeTeamIds = useMemo(
    () => new Set(resolveTeamProviders(providers, teamProviderIds).map((p) => p.id)),
    [providers, teamProviderIds],
  );
  const activeRaceIds = useMemo(
    () => new Set(resolveRaceProviders(providers, raceProviderIds).map((p) => p.id)),
    [providers, raceProviderIds],
  );

  const effectiveLeadModel = resolveModel(lead, lead?.id === leadProviderId ? leadModel : undefined);
  const effortLookupModel = effectiveLeadModel ?? lead?.defaultModel ?? lead?.models?.[0];
  const leadModels = lead?.models ?? [];
  const leadEfforts = resolveSupportedEfforts(lead, effortLookupModel);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Команда моделей"
      closeButtonProps={{ "aria-label": "Закрыть" }}
      size={500}
    >
      <Stack gap="md">
        <Text size="xs" c="dimmed" lh={1.5}>
          Выберите ведущего оркестратора и моделей-участников. В режиме «Команда» лид сам распределяет шаги, зовёт коллег на ревью и проверяет результат.
        </Text>

        {availableStructured.length === 0 ? (
          <Stack gap="xs" py="sm" align="center">
            <Text size="xs" c="dimmed">Пока не обнаружено ни одной подключённой CLI- или локальной модели.</Text>
            <Button
              size="xs"
              variant="default"
              leftSection={<PlugsConnected size={13} />}
              onClick={() => {
                onClose();
                openProviders();
              }}
            >
              Подключить провайдеры
            </Button>
          </Stack>
        ) : (
          <Stack gap={0} className="team-roster-list">
            {availableStructured.map((provider) => {
              const isLead = lead?.id === provider.id;
              const inTeam = activeTeamIds.has(provider.id);
              return (
                <div key={provider.id} className="team-roster-row">
                  <Group gap={10} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                    <ProviderIcon providerId={provider.id} size={18} framed={false} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Group gap={6} wrap="nowrap">
                        <Text size="sm" fw={500} truncate="end">{provider.name}</Text>
                        <Text size="xs" c="dimmed">· {providerDefaultRole(provider.id, isLead)}</Text>
                      </Group>
                      <Text size="xs" c="dimmed" truncate="end">
                        {provider.defaultModel ?? provider.models?.[0] ?? "Модель по умолчанию"}
                      </Text>
                    </div>
                  </Group>

                  <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
                    {isLead ? (
                      <span className="team-lead-badge">
                        <Crown size={11} weight="fill" />
                        <span>Лид</span>
                      </span>
                    ) : (
                      <UnstyledButton
                        className="team-make-lead-btn"
                        onClick={() => setLeadProvider(provider.id)}
                        title={`Назначить ${provider.name} оркестратором`}
                      >
                        Сделать лидом
                      </UnstyledButton>
                    )}

                    <Checkbox
                      size="xs"
                      color="ink"
                      checked={inTeam}
                      aria-label={`Включить ${provider.name} в команду`}
                      onChange={() => toggleTeamProvider(provider.id)}
                    />
                  </Group>
                </div>
              );
            })}
          </Stack>
        )}

        {lead && (leadModels.length > 0 || leadEfforts.length > 0) && (
          <Group gap="xs" grow>
            {leadModels.length > 0 && (
              <Select
                size="xs"
                label={`Модель для ${lead.name}`}
                comboboxProps={{ withinPortal: true, zIndex: 400 }}
                data={[
                  ...(lead.kind === "cli" ? [{ value: "__default__", label: lead.defaultModel ? `Авто (${lead.defaultModel})` : "Авто" }] : []),
                  ...leadModels.map((m) => ({ value: m, label: m })),
                ]}
                value={effectiveLeadModel ?? "__default__"}
                onChange={(val) => {
                  if (!val) return;
                  setLeadProvider(lead.id, val === "__default__" ? undefined : val, leadEffort);
                }}
              />
            )}
            {leadEfforts.length > 0 && (
              <Select
                size="xs"
                label="Усилие (глубина рассуждений)"
                comboboxProps={{ withinPortal: true, zIndex: 400 }}
                data={[
                  { value: "auto", label: lead.defaultEffort ? `Авто (${EFFORT_META[lead.defaultEffort].label})` : "Авто" },
                  ...leadEfforts.map((level) => ({ value: level, label: EFFORT_META[level].label })),
                ]}
                value={leadEffort && leadEfforts.includes(leadEffort) ? leadEffort : "auto"}
                onChange={(val) => {
                  setLeadProvider(
                    lead.id,
                    lead.id === leadProviderId ? leadModel : undefined,
                    !val || val === "auto" ? undefined : (val as EffortLevel),
                  );
                }}
              />
            )}
          </Group>
        )}

        {availableStructured.length >= 2 && (
          <Stack gap={6}>
            <Text size="xs" fw={500} c="dimmed">Участники режима «Сравнить» (2–4 модели)</Text>
            <Group gap={6} wrap="wrap">
              {availableStructured.map((provider) => {
                const selected = activeRaceIds.has(provider.id);
                return (
                  <Button
                    key={provider.id}
                    size="compact-xs"
                    radius="md"
                    variant={selected ? "light" : "default"}
                    color={selected ? "ink" : "gray"}
                    leftSection={<ProviderIcon providerId={provider.id} size={12} framed={false} />}
                    onClick={() => toggleRaceProvider(provider.id)}
                  >
                    {provider.name}
                  </Button>
                );
              })}
            </Group>
          </Stack>
        )}

        <Divider color="var(--uya-border-subtle)" />

        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Stack gap={2}>
            <Text size="xs" fw={500}>Режим интерфейса</Text>
            <Text size="xs" c="dimmed">Новый единый экран или классические сплиты</Text>
          </Stack>
          <SegmentedControl
            size="xs"
            value={uiMode}
            onChange={(val) => setUiMode(val as UiLayoutMode)}
            data={[
              { value: "agent", label: "Единый" },
              { value: "classic", label: "Сплиты" },
            ]}
          />
        </Group>

        <Group justify="space-between" pt={4}>
          <Group gap={6}>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<Sparkle size={12} />}
              onClick={() => {
                onClose();
                openSynapse("matrix");
              }}
            >
              Рейтинг Elo (Pro)
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<PlugsConnected size={12} />}
              onClick={() => {
                onClose();
                openProviders();
              }}
            >
              Провайдеры
            </Button>
          </Group>
          <Button size="xs" color="ink" onClick={onClose}>
            Готово
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
