import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Grid, Group, Modal, Select, Stack, Text, Textarea } from "@mantine/core";
import { ArrowBendUpRight, ArrowClockwise, NotePencil } from "@phosphor-icons/react";
import type { ExecutionMode } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import { AGENT_ACCESS_META } from "./AccessModePicker";
import { buildHandoffBrief } from "../threadExport";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import { activeChatPane, conversationKey, resolveLeadProvider, resolveModel, utf8Bytes } from "../workbenchStore";

export function HandoffModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const { startHandoffThread } = useWorkbench();
  useTopModal(opened);

  const {
    workspace, providers, activeConversationId, leadProviderId, leadModel,
    permissionMode, permissionModeExplicit, paneRuns, details,
  } = useWorkbenchState(useShallow((state) => {
    const classicConvId = state.uiMode === "classic" ? activeChatPane(state.dock)?.config.conversationId : undefined;
    return {
      workspace: state.workspace,
      providers: state.providers,
      activeConversationId: classicConvId ?? state.activeConversationId,
      leadProviderId: state.leadProviderId,
      leadModel: state.leadModel,
      permissionMode: state.permissionMode,
      permissionModeExplicit: state.permissionModeExplicit,
      paneRuns: state.paneRuns,
      details: state.details,
    };
  }));

  const root = workspace?.path ?? null;
  const threadRuns = useMemo(() => {
    const ids = paneRuns[conversationKey(root, activeConversationId)] ?? [];
    return ids.map((id) => details[id]).filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [paneRuns, root, activeConversationId, details]);

  const structuredProviders = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const currentLead = useMemo(
    () => resolveLeadProvider(providers, leadProviderId),
    [providers, leadProviderId],
  );

  const generatedBrief = useMemo(
    () => buildHandoffBrief(threadRuns, workspace?.name ?? null),
    [threadRuns, workspace?.name],
  );

  const changedFilesCount = useMemo(() => {
    const set = new Set<string>();
    for (const detail of threadRuns) {
      for (const file of detail.run.changedFiles ?? []) {
        set.add(file.path);
      }
    }
    return set.size;
  }, [threadRuns]);

  const [brief, setBrief] = useState("");
  const [providerId, setProviderId] = useState<string | null>(null);
  const [model, setModel] = useState<string>("");
  const [accessMode, setAccessMode] = useState<ExecutionMode | "auto">("auto");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!opened) return;
    setBrief(generatedBrief);
    const defaultProvider = currentLead ?? structuredProviders[0] ?? null;
    setProviderId(defaultProvider?.id ?? null);
    const initialModel = defaultProvider
      ? resolveModel(defaultProvider, defaultProvider.id === leadProviderId ? leadModel : undefined)
      : undefined;
    setModel(initialModel ?? "");
    setAccessMode(permissionModeExplicit ? permissionMode : "auto");
  }, [opened]);

  const selectedProvider = useMemo(
    () => structuredProviders.find((item) => item.id === providerId) ?? currentLead ?? structuredProviders[0],
    [structuredProviders, providerId, currentLead],
  );
  const models = selectedProvider?.models ?? [];
  const approxTokens = Math.max(0, Math.round(utf8Bytes(brief) / 4));

  async function handleStart(sendImmediately: boolean) {
    if (!brief.trim() || submitting) return;
    setSubmitting(true);
    try {
      const resolvedModel = model.trim() || (selectedProvider?.kind === "runtime" ? models[0] : undefined);
      onClose();
      await startHandoffThread({
        brief,
        providerId: selectedProvider?.id,
        model: resolvedModel,
        accessMode,
        sendImmediately,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Передать контекст в новый чат"
      size="lg"
      centered
      className="handoff-modal"
      closeButtonProps={{ "aria-label": "Закрыть окно передачи контекста" }}
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          Соберите сжатую выжимку текущего диалога и продолжите работу с чистого контекстного окна (0%) в той же модели или переключитесь на другой агент.
        </Text>

        <Group gap={6} wrap="wrap">
          <Badge size="xs" variant="light" color="gray">
            Ходов: {threadRuns.length}
          </Badge>
          {changedFilesCount > 0 && (
            <Badge size="xs" variant="light" color="teal">
              Изменённых файлов: {changedFilesCount}
            </Badge>
          )}
          <Badge size="xs" variant="light" color="brand">
            ~{approxTokens.toLocaleString("ru")} токенов
          </Badge>
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            ml="auto"
            leftSection={<ArrowClockwise size={12} aria-hidden="true" />}
            onClick={() => setBrief(generatedBrief)}
          >
            Пересобрать
          </Button>
        </Group>

        <Textarea
          label="Сводка контекста для нового чата"
          size="xs"
          value={brief}
          onChange={(event) => setBrief(event.currentTarget.value)}
          autosize
          minRows={7}
          maxRows={15}
          data-autofocus
          styles={{
            input: {
              fontFamily: "var(--uya-font-mono)",
              lineHeight: 1.5,
            },
          }}
        />

        <Grid columns={24} gap="xs">
          <Grid.Col span={{ base: 24, sm: models.length > 0 ? 7 : 12 }}>
            <Select
              label="Провайдер"
              size="xs"
              allowDeselect={false}
              placeholder="Выберите провайдера"
              value={selectedProvider?.id ?? null}
              data={structuredProviders.map((provider) => ({
                value: provider.id,
                label: provider.name,
              }))}
              onChange={(value) => {
                if (!value) return;
                setProviderId(value);
                const nextProvider = structuredProviders.find((item) => item.id === value);
                setModel(nextProvider?.kind === "runtime" ? (nextProvider.models?.[0] ?? "") : "");
              }}
            />
          </Grid.Col>

          {models.length > 0 && (
            <Grid.Col span={{ base: 24, sm: 10 }}>
              <Select
                label="Модель"
                size="xs"
                placeholder={selectedProvider?.defaultModel ? `Авто · ${selectedProvider.defaultModel}` : "Авто"}
                clearable={selectedProvider?.kind === "cli"}
                value={model || null}
                data={models.map((item) => ({ value: item, label: item }))}
                onChange={(value) => setModel(value ?? "")}
              />
            </Grid.Col>
          )}

          <Grid.Col span={{ base: 24, sm: models.length > 0 ? 7 : 12 }}>
            <Select
              label="Режим доступа"
              size="xs"
              allowDeselect={false}
              value={accessMode}
              data={[
                { value: "auto", label: "Автоматически" },
                { value: "agent", label: AGENT_ACCESS_META.agent.label },
                { value: "read-only", label: AGENT_ACCESS_META["read-only"].label },
                { value: "isolated", label: AGENT_ACCESS_META.isolated.label },
              ]}
              onChange={(value) => {
                if (value) setAccessMode(value as ExecutionMode | "auto");
              }}
            />
          </Grid.Col>
        </Grid>

        <Group justify="space-between" gap="xs" pt="xs" wrap="wrap">
          <Button variant="subtle" color="gray" size="xs" onClick={onClose}>
            Отмена
          </Button>
          <Group gap="xs" wrap="wrap">
            <Button
              variant="default"
              size="xs"
              disabled={!brief.trim() || submitting}
              leftSection={<NotePencil size={13} aria-hidden="true" />}
              onClick={() => void handleStart(false)}
            >
              Вставить в поле ввода
            </Button>
            <Button
              variant="filled"
              color="ink"
              size="xs"
              loading={submitting}
              disabled={!brief.trim() || !selectedProvider}
              leftSection={<ArrowBendUpRight size={13} weight="bold" aria-hidden="true" />}
              onClick={() => void handleStart(true)}
            >
              Начать новый чат с контекстом
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
