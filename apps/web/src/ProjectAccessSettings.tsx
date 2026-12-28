import { Badge, Button, Divider, Fieldset, Group, Select, Stack, Switch, Text } from "@mantine/core";
import { FolderOpen, TerminalWindow } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import type { ExecutionMode } from "@ide/protocol";
import { AGENT_ACCESS_META } from "./components/AccessModePicker";
import { hasUnsavedEditorDrafts, hasPendingEditorSaves } from "./editorDrafts";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { activeChatPane, providerForPane, resolveAccessMode, resolveLeadProvider, resolveRaceProviders } from "./workbenchStore";

const accessModes: readonly ExecutionMode[] = ["isolated", "read-only", "agent"];

function accessDescription(mode: ExecutionMode | undefined, hasProject: boolean) {
  if (!mode) return "С открытой папкой разрешены поддерживаемые моделью правки. Без папки используется изолированный режим.";
  if (!hasProject && mode !== "isolated") return "Для работы с файлами проекта откройте его папку.";
  return AGENT_ACCESS_META[mode].desc;
}

export function ProjectAccessSettings({ onClose }: { onClose: () => void }) {
  const { dock, pickProject, setPermissionMode, toggleProjectRules, openWorkspaceTerminal, readEditorDrafts } = useWorkbench();
  const {
    workspace, blocked, hasBridge, providers, providersReady, workMode, leadProviderId, raceProviderIds,
    permissionMode, permissionModeExplicit, classic, panes, projectRules, includeProjectRules,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    blocked: !state.bridge || state.choosingProject || state.submitting || state.submittingPanes.length > 0,
    hasBridge: Boolean(state.bridge),
    providers: state.providers,
    providersReady: state.providersReady,
    workMode: state.workMode,
    leadProviderId: state.leadProviderId,
    raceProviderIds: state.raceProviderIds,
    permissionMode: state.permissionMode,
    permissionModeExplicit: state.permissionModeExplicit,
    classic: state.uiMode === "classic",
    panes: state.dock,
    projectRules: state.projectRules,
    includeProjectRules: state.includeProjectRules,
  })));

  const pane = activeChatPane(panes);
  const classicProvider = pane && providerForPane(providers, pane.config, panes.chatPanes.indexOf(pane));
  const provider = classic ? classicProvider : resolveLeadProvider(providers, leadProviderId);
  const targets = !classic && workMode === "race" ? resolveRaceProviders(providers, raceProviderIds)
    : provider?.structured && !(classic && pane?.config.mode === "terminal") ? [provider] : [];
  const requested = classic ? pane?.config.accessMode : permissionModeExplicit ? permissionMode : undefined;
  const canSetAccess = !classic || targets.length > 0;
  const supportedModes = provider?.supportedModes ?? ["isolated"];
  const accessOptions = [
    { value: "auto", label: "Автоматически" },
    ...accessModes.map((mode) => ({
      value: mode,
      label: AGENT_ACCESS_META[mode].label,
      disabled: classic && !supportedModes.includes(mode),
    })),
  ];

  function changeAccess(value: string) {
    const mode = value === "auto" ? undefined : value as ExecutionMode;
    if (classic) {
      if (pane) dock.configure(pane.id, { accessMode: mode });
    } else {
      setPermissionMode(mode);
    }
  }

  function chooseFolder() {
    const drafts = readEditorDrafts();
    if (hasUnsavedEditorDrafts(drafts) || hasPendingEditorSaves(drafts)) onClose();
    void pickProject();
  }

  const effectiveAccessLabel = classic ? "Для активной панели"
    : workMode === "team" ? "Для ведущей модели"
    : workMode === "race" ? "Для участников сравнения" : "Для выбранной модели";

  return (
    <Stack gap="md">
      <Fieldset legend="Папка проекта" radius="md">
        <Stack gap="md">
          <Group justify="space-between">
            <Text size="sm" c="dimmed" flex="1 1 12rem" style={{ overflowWrap: "anywhere" }}>
              {workspace?.path ?? "Откройте существующую папку с файлами проекта."}
            </Text>
            <Button variant="default" leftSection={<FolderOpen size={15} />} disabled={blocked} onClick={chooseFolder}>
              {workspace ? "Сменить папку" : "Открыть папку"}
            </Button>
          </Group>
          {workspace && (
            <Switch
              label="Добавлять инструкции проекта к запросам"
              description={projectRules.length
                ? projectRules.map((rule) => rule.path).join(", ")
                : "Uya распознаёт файлы инструкций в папке проекта, в том числе AGENTS.md и CLAUDE.md."}
              checked={includeProjectRules}
              onChange={toggleProjectRules}
            />
          )}
        </Stack>
      </Fieldset>

      <Stack gap="sm">
        <Select
          label={classic ? "Доступ активной панели чата" : "Доступ агента"}
          description={classic ? "Режим задаётся для каждой панели отдельно."
            : workspace ? "Выбор запоминается для этой папки и применяется со следующего запроса."
              : "Выбор запоминается для чатов без проекта и применяется со следующего запроса."}
          value={requested ?? "auto"}
          disabled={!canSetAccess}
          allowDeselect={false}
          onChange={(value) => { if (value) changeAccess(value); }}
          data={accessOptions}
        />
        {canSetAccess && (
          <Text size="xs" c="dimmed">{accessDescription(requested, Boolean(workspace))}</Text>
        )}
        {targets.length > 0 ? (
          <Fieldset legend={effectiveAccessLabel} radius="md">
            <Stack gap={8}>
              {targets.map((item, idx) => (
                <Stack key={item.id} gap={8}>
                  {idx > 0 && <Divider />}
                  <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
                    <Text size="sm" c="dimmed">{item.name}</Text>
                    <Badge size="xs" color="gray" variant="light">
                      {AGENT_ACCESS_META[resolveAccessMode(item, requested, Boolean(workspace))].label}
                    </Badge>
                  </Group>
                </Stack>
              ))}
            </Stack>
          </Fieldset>
        ) : classic ? (
          <Text size="xs" c="dimmed">Выберите панель с моделью в режиме чата, чтобы настроить её доступ.</Text>
        ) : providersReady ? (
          <Text size="xs" c="dimmed">Выберите доступную модель в разделе «Подключения», чтобы увидеть её фактический режим.</Text>
        ) : null}
      </Stack>

      <Fieldset legend="Обычный терминал" radius="md">
        <Group align="center" justify="space-between">
          <Text size="sm" c="dimmed" flex="1 1 14rem">
            {workspace ? "Откроется в папке проекта." : "Откроется в домашней папке."} Команды выполняются от вашего имени. Интерактивный CLI применяет собственные разрешения.
          </Text>
          <Button variant="default" leftSection={<TerminalWindow size={15} />} disabled={!hasBridge}
            onClick={() => { onClose(); openWorkspaceTerminal(); }}>
            Открыть терминал
          </Button>
        </Group>
      </Fieldset>
    </Stack>
  );
}
