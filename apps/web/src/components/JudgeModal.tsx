import { useMemo, useState } from "react";
import { Badge, Button, Group, Modal, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { GitBranch, Scales } from "@phosphor-icons/react";
import type { ArenaSummary, EffortLevel, Provider, RunDetail } from "@ide/protocol";
import { EFFORT_META, resolveSupportedEfforts } from "./EffortPicker";
import { raceModelAvailable } from "../workbenchStore";

export type JudgePreset = "review" | "synthesize" | "pick-winner";

const PRESET_PROMPTS: Readonly<Record<JudgePreset, { label: string; instruction: string }>> = {
  review: {
    label: "Найти ошибки",
    instruction:
      "Cross-review the candidate responses below against the original user request. Identify factual errors, subtle bugs, missing edge cases, contradictions between responses, and false assumptions. Be skeptical and concrete.",
  },
  synthesize: {
    label: "Объединить лучшее",
    instruction:
      "Synthesize the strongest unified answer to the original user request by combining the best parts of the candidate responses below while correcting any mistakes or gaps.",
  },
  "pick-winner": {
    label: "Выбрать победителя",
    instruction:
      "Evaluate the candidate responses below against the original user request. Rank them from best to worst with concise reasoning, then explain what the winning answer still misses if anything.",
  },
};

export function extractRunReplyText(detail: RunDetail): string {
  const attempts: RunDetail["events"][] = [[]];
  let currentProvider = detail.run.providerId;
  for (const event of detail.events) {
    if (event.type === "status") {
      if (event.run.providerId !== currentProvider) {
        currentProvider = event.run.providerId;
        attempts.push([]);
      }
      continue;
    }
    attempts[attempts.length - 1].push(event);
  }
  return (attempts.at(-1) ?? [])
    .flatMap((event) => (event.type === "text" ? [event.text] : []))
    .join("")
    .trim();
}

const MAX_JUDGE_PROMPT_CHARS = 220_000;

export function buildJudgePrompt(
  preset: JudgePreset,
  originalPrompt: string,
  candidates: Array<{ label: string; text: string; diff?: string; verifySummary?: string }>,
): string {
  const instruction = PRESET_PROMPTS[preset].instruction;
  const boundedOriginal = originalPrompt.length > 40_000
    ? `${originalPrompt.slice(0, 40_000)}\n[...truncated...]`
    : originalPrompt;
  const remaining = Math.max(4_000, MAX_JUDGE_PROMPT_CHARS - instruction.length - boundedOriginal.length - 512);
  const perCandidateLimit = Math.max(1_000, Math.floor(remaining / Math.max(1, candidates.length)));
  const sections = candidates.map(({ label, text, diff, verifySummary }, index) => {
    const parts: string[] = [];
    if (verifySummary) parts.push(`**Verification:** ${verifySummary}`);
    if (diff?.trim()) parts.push(`#### Unified Git Diff\n\`\`\`diff\n${diff.trim()}\n\`\`\``);
    if (text.trim()) parts.push(`#### Agent Summary\n${text.trim()}`);
    const combined = parts.join("\n\n");
    const body = combined.length > perCandidateLimit
      ? `${combined.slice(0, perCandidateLimit)}\n[...truncated for review budget...]`
      : combined;
    return `### Candidate ${index + 1}: ${label}\n${body}`;
  });
  return [
    instruction,
    "## Original Request",
    boundedOriginal,
    "## Candidates",
    ...sections,
  ].join("\n\n");
}

interface Props {
  opened: boolean;
  onClose: () => void;
  providers: Provider[];
  candidates: RunDetail[];
  arena?: ArenaSummary | null;
  onRunJudge: (options: {
    providerId: string;
    model?: string;
    effort?: EffortLevel;
    preset: JudgePreset;
    useArenaPatches?: boolean;
  }) => void;
}

export function JudgeModal({ opened, onClose, providers, candidates, arena, onRunJudge }: Props) {
  const structured = useMemo(
    () => providers.filter((provider) => provider.available && provider.structured),
    [providers],
  );
  const [providerId, setProviderId] = useState<string | null>(null);
  const [model, setModel] = useState<string>("");
  const [effort, setEffort] = useState<string>("auto");
  const [preset, setPreset] = useState<JudgePreset>("review");

  const arenaPatchSlots = (arena?.slots ?? []).filter((slot) => slot.filesChanged > 0);
  const useArenaPatches = arenaPatchSlots.length >= 2;
  const candidateCount = useArenaPatches ? arenaPatchSlots.length : candidates.length;

  const activeProvider = providerId ? structured.find((provider) => provider.id === providerId) : structured[0];
  const unavailableProvider = providerId && !activeProvider
    ? (providers.find((provider) => provider.id === providerId)?.name ?? providerId)
    : undefined;
  const models = activeProvider?.models ?? [];
  const resolvedModel = model || (activeProvider?.kind === "runtime" ? models[0] : undefined);
  const missingModel = activeProvider && !raceModelAvailable(activeProvider, resolvedModel);
  const efforts = resolveSupportedEfforts(activeProvider, resolvedModel);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={useArenaPatches ? "Сравнение изменений" : "Оценка ответов"}
      closeButtonProps={{ "aria-label": "Закрыть оценку" }}
      size={480}
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          {useArenaPatches
            ? "Выбранная модель получит исходную задачу, изменения из отмеченных веток, комментарии и результаты проверок."
            : "Выбранная модель получит исходную задачу и готовые ответы. Укажите, что нужно сделать с этими вариантами."}
        </Text>

        <Group gap={6} wrap="wrap">
          {useArenaPatches
            ? arenaPatchSlots.map((slot) => (
              <Badge key={slot.id} size="xs" variant="light" color="teal" leftSection={<GitBranch size={10} />}>
                {slot.providerName} · {slot.filesChanged} ф. (+{slot.additions}/−{slot.deletions})
                {slot.verify?.status === "passed" ? " · ✓" : slot.verify?.status === "failed" ? " · ✗" : ""}
              </Badge>
            ))
            : candidates.map((detail) => (
              <Badge key={detail.run.id} size="xs" variant="light" color="brand">
                {detail.run.providerName ?? detail.run.providerId}
                {detail.run.model ? ` · ${detail.run.model.split("/").at(-1)}` : ""}
              </Badge>
            ))}
        </Group>

        <div>
          <Text size="xs" fw={550} mb={4}>Режим оценки</Text>
          <SegmentedControl
            fullWidth
            size="xs"
            value={preset}
            onChange={(value) => setPreset(value as JudgePreset)}
            data={[
              { value: "review", label: PRESET_PROMPTS.review.label },
              { value: "synthesize", label: PRESET_PROMPTS.synthesize.label },
              { value: "pick-winner", label: PRESET_PROMPTS["pick-winner"].label },
            ]}
          />
        </div>

        <Select
          label="Подключение для оценки"
          size="xs"
          value={activeProvider?.id ?? null}
          placeholder="Выберите провайдера"
          error={unavailableProvider && `Провайдер «${unavailableProvider}» недоступен для чата.`}
          allowDeselect={false}
          data={structured.map((provider) => ({ value: provider.id, label: provider.name }))}
          onChange={(value) => {
            if (value) {
              setProviderId(value);
              setModel("");
              setEffort("auto");
            }
          }}
        />

        {(models.length > 0 || missingModel) && (
          <Select
            label="Модель"
            size="xs"
            placeholder={activeProvider?.defaultModel ? `По умолчанию (${activeProvider.defaultModel})` : "По умолчанию"}
            clearable={activeProvider?.kind === "cli" || missingModel}
            error={missingModel && "Эта модель недоступна. Выберите другую."}
            value={model || null}
            data={models.map((item) => ({ value: item, label: item }))}
            onChange={(value) => {
              if (activeProvider) setProviderId(activeProvider.id);
              setModel(value ?? "");
              setEffort("auto");
            }}
          />
        )}

        {efforts.length > 0 && (
          <Select
            label="Усилие рассуждения"
            size="xs"
            value={effort}
            data={[
              { value: "auto", label: "Авто (по умолчанию)" },
              ...efforts.map((level) => ({ value: level, label: EFFORT_META[level].label })),
            ]}
            onChange={(value) => {
              if (activeProvider) setProviderId(activeProvider.id);
              setEffort(value ?? "auto");
            }}
          />
        )}

        <Group justify="flex-end" gap="xs" pt="xs">
          <Button variant="default" onClick={onClose}>Отмена</Button>
          <Button
            color="ink"
            disabled={!activeProvider || missingModel || candidateCount < 2}
            leftSection={<Scales size={14} weight="duotone" />}
            onClick={() => {
              if (!activeProvider || missingModel) return;
              onRunJudge({
                providerId: activeProvider.id,
                model: resolvedModel,
                effort: effort === "auto" ? undefined : (effort as EffortLevel),
                preset,
                useArenaPatches,
              });
              onClose();
            }}
          >
            Запустить оценку
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
