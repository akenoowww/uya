import { useState } from "react";
import { ActionIcon, Button, Group, NativeSelect, Stack, Text } from "@mantine/core";
import { ArrowClockwise, Key, PlugsConnected, TerminalWindow, WarningCircle } from "@phosphor-icons/react";
import type { Provider, RunSummary } from "@ide/protocol";
import { workspaceAttachmentPath } from "../fileAttachments";
import {
  classifyRunFailure,
  modelFailureText,
  recoveryModels,
  recoveryProviders,
} from "../modelRecovery";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { ProviderIcon } from "./ProviderIcon";

export function ModelRecovery({ run }: { run: RunSummary }) {
  const {
    core,
    retryAgentRun,
    sendAgentMessage,
    setLeadProvider,
    editPromptInComposer,
    openProviderTerminal,
    openProviders,
  } = useWorkbench();
  const providers = useWorkbenchState((state) => state.providers);
  const submitting = useWorkbenchState((state) => state.submitting);
  const provider = providers.find((entry) => entry.id === run.providerId);
  const [choice, setChoice] = useState("");
  const [providerChoice, setProviderChoice] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const kind = classifyRunFailure(run);
  const models = recoveryModels(run, provider);
  const selectedModel = models.includes(choice) ? choice : models[0];
  const alternativeProviders = recoveryProviders(run, providers);
  const selectedAlternative = alternativeProviders.find((entry) => entry.id === providerChoice) ?? alternativeProviders[0];
  const canOpenTerminal = Boolean(provider?.kind === "cli" && provider.available && provider.terminal && provider.command);

  async function refresh() {
    setRefreshing(true);
    try {
      await core.refreshProviders();
    } catch {
      core.reportError("Не удалось обновить список провайдеров и моделей.");
    } finally {
      setRefreshing(false);
    }
  }

  function openLoginTerminal() {
    if (provider && openProviderTerminal(provider.id)) return;
    openProviders();
  }

  async function switchAndRetryProvider(targetProvider: Provider) {
    setLeadProvider(targetProvider.id);
    const promptText = run.prompt?.trim() ?? "";
    const attachments = run.attachments ?? [];
    if (!promptText && !attachments.length) return;
    const workspaceFiles = attachments
      .map(workspaceAttachmentPath)
      .filter((path): path is string => path !== undefined);
    const hasNonRestorableAttachments = workspaceFiles.length !== attachments.length;
    if (hasNonRestorableAttachments) {
      editPromptInComposer(promptText);
      core.reportError(`Провайдер переключён на ${targetProvider.name}. Прикрепите заново изображения, PDF или внешние файлы и отправьте запрос.`);
      return;
    }
    await sendAgentMessage(promptText, {
      forceMode: run.broadcastGroupId ? "single" : undefined,
      skipDraftContext: true,
      contextPathsOverride: workspaceFiles,
      providerIdOverride: targetProvider.id,
      modelOverride: undefined,
      effortOverride: undefined,
      accessModeOverride: run.accessMode,
    });
  }

  const icon = kind === "authentication"
    ? <Key size={17} color="var(--uya-warning)" weight="bold" aria-hidden="true" />
    : <WarningCircle size={17} color="var(--uya-warning)" weight="bold" aria-hidden="true" />;

  return (
    <Stack gap={9} mt={8} className="model-recovery">
      <Group gap={7} wrap="nowrap" align="flex-start" role="status">
        {icon}
        <Text size="sm" style={{ overflowWrap: "anywhere" }}>{modelFailureText(run, provider?.name)}</Text>
      </Group>

      {kind === "authentication" ? (
        <Group gap={7} wrap="wrap">
          {canOpenTerminal && (
            <Button
              variant="default"
              leftSection={<TerminalWindow size={14} aria-hidden="true" />}
              onClick={openLoginTerminal}
            >
              Открыть терминал для входа
            </Button>
          )}
          <Button
            variant={canOpenTerminal ? "subtle" : "default"}
            color={canOpenTerminal ? "gray" : undefined}
            leftSection={<PlugsConnected size={14} aria-hidden="true" />}
            onClick={openProviders}
          >
            Подключения
          </Button>
          <Button
            variant="subtle"
            color="gray"
            leftSection={<ArrowClockwise size={14} aria-hidden="true" />}
            disabled={submitting}
            onClick={() => void retryAgentRun(run)}
          >
            Повторить
          </Button>
        </Group>
      ) : kind === "quota" || kind === "rate-limit" ? (
        <Group gap={7} wrap="wrap">
          {alternativeProviders.length > 0 && alternativeProviders.length <= 3 ? (
            alternativeProviders.map((alternative) => (
              <Button
                key={alternative.id}
                variant="default"
                leftSection={<ProviderIcon providerId={alternative.id} size={13} framed={false} />}
                disabled={refreshing || submitting}
                title={`Переключиться на ${alternative.name} и повторить запрос`}
                onClick={() => void switchAndRetryProvider(alternative)}
              >
                Переключить на {alternative.name}
              </Button>
            ))
          ) : selectedAlternative ? (
            <>
              <NativeSelect
                size="xs"
                aria-label="Другой провайдер для повтора"
                data={alternativeProviders.map((entry) => ({ value: entry.id, label: entry.name }))}
                style={{ minWidth: 0, maxWidth: "100%" }}
                value={selectedAlternative.id}
                disabled={refreshing || submitting}
                onChange={(event) => setProviderChoice(event.currentTarget.value)}
              />
              <Button
                variant="default"
                leftSection={<ProviderIcon providerId={selectedAlternative.id} size={13} framed={false} />}
                disabled={refreshing || submitting}
                onClick={() => void switchAndRetryProvider(selectedAlternative)}
              >
                Переключить и повторить
              </Button>
            </>
          ) : (
            <>
              <Text size="xs" c="dimmed">Других доступных провайдеров пока нет.</Text>
              <Button
                variant="default"
                loading={refreshing}
                onClick={() => void refresh()}
              >
                Обновить список
              </Button>
            </>
          )}
          <Button
            variant="subtle"
            color="gray"
            leftSection={<ArrowClockwise size={14} aria-hidden="true" />}
            disabled={refreshing || submitting}
            onClick={() => void retryAgentRun(run)}
          >
            Повторить
          </Button>
          <Button
            variant="subtle"
            color="gray"
            leftSection={<PlugsConnected size={14} aria-hidden="true" />}
            onClick={openProviders}
          >
            Подключения
          </Button>
        </Group>
      ) : (
        <Group gap={7} wrap="wrap">
          {selectedModel ? (
            <>
              <NativeSelect
                size="xs"
                aria-label="Другая модель для повтора"
                data={models}
                style={{ minWidth: 0, maxWidth: "100%" }}
                value={selectedModel}
                disabled={refreshing || submitting}
                onChange={(event) => setChoice(event.currentTarget.value)}
              />
              <Button
                variant="default"
                disabled={refreshing || submitting}
                onClick={() => void retryAgentRun(run, selectedModel)}
              >
                Повторить с этой моделью
              </Button>
            </>
          ) : (
            <Text size="xs" c="dimmed">Других моделей пока нет в списке.</Text>
          )}
          <ActionIcon
            variant="subtle"
            color="gray"
            loading={refreshing}
            onClick={() => void refresh()}
            aria-label="Обновить список моделей"
            title="Обновить список моделей"
          >
            <ArrowClockwise size={15} aria-hidden="true" />
          </ActionIcon>
        </Group>
      )}
    </Stack>
  );
}
