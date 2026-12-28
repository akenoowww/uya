import { Badge, Button, Divider, Fieldset, Group, Select, Stack, Switch, Text } from "@mantine/core";
import { FolderOpen, TerminalWindow } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { CHAT_MODE_META, useChatModes } from "./components/AccessModePicker";
import { chatAccess, chatProviders, modeForRun, selectedApproval } from "./sessionControls";
import { hasUnsavedEditorDrafts, hasPendingEditorSaves } from "./editorDrafts";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { activeChatPane, resolveAccessMode } from "./workbenchStore";

export function ProjectAccessSettings({ onClose }: { onClose: () => void }) {
  const { pickProject, setChatMode, toggleProjectRules, openWorkspaceTerminal, readEditorDrafts } = useWorkbench();
  const {
    workspace, blocked, hasBridge, providersReady, workMode,
    permissionModeExplicit, classic, panes, projectRules, includeProjectRules,
  } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    blocked: !state.bridge || state.choosingProject || state.submitting || state.submittingPanes.length > 0,
    hasBridge: Boolean(state.bridge),
    providersReady: state.providersReady,
    workMode: state.workMode,
    permissionModeExplicit: state.permissionModeExplicit,
    classic: state.uiMode === "classic",
    panes: state.dock,
    projectRules: state.projectRules,
    includeProjectRules: state.includeProjectRules,
  })));

  const pane = activeChatPane(panes);
  const paneId = classic ? pane?.id : undefined;
  const targets = useWorkbenchState(useShallow((state) => classic && !paneId ? [] : chatProviders(state, paneId)));
  const { current, choices } = useChatModes(paneId);
  const requested = useWorkbenchState((state) => chatAccess(state, paneId));
  const policy = useWorkbenchState((state) => selectedApproval(state, paneId));
  const canSetAccess = !classic || targets.length > 0;
  const saved = classic ? !!pane?.config.accessMode : permissionModeExplicit;
  const sessionOnly = policy !== "ask" || current === "plan";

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
              color="ink"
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
          label={classic ? "Режим активного чата" : "Режим чата"}
          description={sessionOnly ? "Действует только в этом чате. Сохранённые настройки доступа не меняются."
            : classic ? "Выбор сохраняется для этой панели."
              : workspace ? "Обычный режим сохраняется для этой папки." : "Выбор сохраняется для чатов без проекта."}
          value={current}
          disabled={!canSetAccess}
          allowDeselect={false}
          onChange={(value) => {
            const selected = choices.find((id) => id === value);
            if (selected) setChatMode(selected, paneId);
          }}
          data={choices.map((value) => ({ value, label: CHAT_MODE_META[value].label }))}
        />
        {canSetAccess && (
          <Group justify="space-between" gap="xs">
            <Text size="xs" c="dimmed" flex="1 1 12rem">{CHAT_MODE_META[current].hint}</Text>
            {(saved || sessionOnly) && (
              <Button size="compact-xs" variant="subtle" onClick={() => setChatMode(sessionOnly ? "saved" : "default", paneId)}>
                {sessionOnly ? "Вернуть сохранённый режим" : "Вернуть по умолчанию"}
              </Button>
            )}
          </Group>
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
                      {CHAT_MODE_META[modeForRun(resolveAccessMode(item, requested, Boolean(workspace)), policy, current === "plan")].label}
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
