import { useMemo } from "react";
import {
  Alert, Button, Checkbox, Chip, Divider, Group, Modal, Select, Stack, Text, UnstyledButton,
} from "@mantine/core";
import { Crown, PlugsConnected, Sparkle } from "@phosphor-icons/react";
import type { EffortLevel } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { AntigravityModelTable } from "./AntigravityModelTable";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { ProviderIcon } from "./ProviderIcon";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import {
  providerDefaultRole, resolveLeadProvider, resolveModel, resolveRaceProviders, resolveTeamProviders,
} from "../workbenchStore";

export function TeamModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const {
    setLeadProvider, toggleTeamProvider, setRaceProviders, openSynapse, openProviders,
  } = useWorkbench();

  const {
    providers, providersReady, leadProviderId, leadModel, leadEffort, teamProviderIds, raceProviderIds,
  } = useWorkbenchState(useShallow((state) => ({
    providers: state.providers,
    providersReady: state.providersReady,
    leadProviderId: state.leadProviderId,
    leadModel: state.leadModel,
    leadEffort: state.leadEffort,
    teamProviderIds: state.teamProviderIds,
    raceProviderIds: state.raceProviderIds,
  })));

  const availableStructured = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const lead = useMemo(
    () => resolveLeadProvider(providers, leadProviderId),
    [providers, leadProviderId],
  );
  const unavailableLead = providersReady && leadProviderId && !lead
    ? (providers.find((provider) => provider.id === leadProviderId)?.name ?? leadProviderId)
    : undefined;
  const activeTeamIds = useMemo(
    () => new Set(resolveTeamProviders(providers, teamProviderIds).map((p) => p.id)),
    [providers, teamProviderIds],
  );
  const activeRaceIds = useMemo(
    () => resolveRaceProviders(providers, raceProviderIds).map((p) => p.id),
    [providers, raceProviderIds],
  );

  const effectiveLeadModel = resolveModel(lead, lead?.id === leadProviderId ? leadModel : undefined);
  const effortLookupModel = effectiveLeadModel ?? lead?.defaultModel ?? lead?.models?.[0];
  const reportedLeadModels = lead?.models ?? [];
  const leadModels = lead?.kind === "cli" && effectiveLeadModel && !reportedLeadModels.includes(effectiveLeadModel)
    ? [effectiveLeadModel, ...reportedLeadModels]
    : reportedLeadModels;
  const showModelList = lead?.id !== "antigravity" && leadModels.length > 0;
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
          Ведущий распределяет задачи между участниками команды.
        </Text>

        {unavailableLead && (
          <Alert color="yellow" variant="light" title={`Ведущий провайдер «${unavailableLead}» недоступен`}>
            {availableStructured.length > 0
              ? "Назначьте нового ведущего в списке или проверьте подключение текущего."
              : "Проверьте подключение ведущего или подключите новый провайдер."}
          </Alert>
        )}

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

        {lead?.id === "antigravity" && (
          <AntigravityModelTable
            models={reportedLeadModels}
            selectedModel={effectiveLeadModel}
            onSelect={(model) => setLeadProvider(lead.id, model, leadEffort)}
          />
        )}

        {lead && (showModelList || leadEfforts.length > 0) && (
          <Group gap="xs" grow>
            {showModelList && (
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
            <Text component="h3" id="race-participants-label" size="xs" fw={500} c="dimmed">Участники режима «Сравнить» (2–4 модели)</Text>
            <Chip.Group multiple value={activeRaceIds} onChange={setRaceProviders}>
              <Group gap={6} wrap="wrap" role="group" aria-labelledby="race-participants-label">
                {availableStructured.map((provider) => (
                  <Chip
                    key={provider.id}
                    value={provider.id}
                    size="xs"
                    radius="md"
                    disabled={activeRaceIds.includes(provider.id) ? activeRaceIds.length <= 2 : activeRaceIds.length >= 4}
                  >
                    <Group component="span" gap={5} wrap="nowrap">
                      <ProviderIcon providerId={provider.id} size={12} framed={false} />
                      {provider.name}
                    </Group>
                  </Chip>
                ))}
              </Group>
            </Chip.Group>
          </Stack>
        )}

        <Divider color="var(--uya-border-subtle)" />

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
              Рейтинг моделей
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
              Подключения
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
