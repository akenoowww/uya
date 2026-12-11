import { useState } from "react";
import { ActionIcon, Button, Group, NativeSelect, Stack, Text } from "@mantine/core";
import { ArrowClockwise, WarningCircle } from "@phosphor-icons/react";
import type { RunSummary } from "@ide/protocol";
import { modelFailureText, recoveryModels } from "../modelRecovery";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";

export function ModelRecovery({ run }: { run: RunSummary }) {
  const { core, retryAgentRun } = useWorkbench();
  const provider = useWorkbenchState((state) => state.providers.find((entry) => entry.id === run.providerId));
  const submitting = useWorkbenchState((state) => state.submitting);
  const [choice, setChoice] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const models = recoveryModels(run, provider);
  const selected = models.includes(choice) ? choice : models[0];

  async function refresh() {
    setRefreshing(true);
    try {
      await core.refreshProviders();
    } catch {
      core.reportError("Не удалось обновить список моделей.");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Stack gap={9} mt={8} className="model-recovery">
      <Group gap={7} wrap="nowrap" align="flex-start" role="status">
        <WarningCircle size={17} color="var(--uya-warning)" weight="bold" aria-hidden="true" />
        <Text size="sm" style={{ overflowWrap: "anywhere" }}>{modelFailureText(run)}</Text>
      </Group>
      <Group gap={7}>
        {selected ? (
          <>
            <NativeSelect size="xs" aria-label="Другая модель для повтора" data={models}
              style={{ minWidth: 0, maxWidth: "100%" }} value={selected} disabled={refreshing || submitting}
              onChange={(event) => setChoice(event.currentTarget.value)} />
            <Button variant="default" disabled={refreshing || submitting}
              onClick={() => void retryAgentRun(run, selected)}>Повторить с этой моделью</Button>
          </>
        ) : <Text size="xs" c="dimmed">Других моделей пока нет в списке.</Text>}
        <ActionIcon variant="subtle" color="gray" loading={refreshing} onClick={() => void refresh()}
          aria-label="Обновить список моделей" title="Обновить список моделей">
          <ArrowClockwise size={15} />
        </ActionIcon>
      </Group>
    </Stack>
  );
}
