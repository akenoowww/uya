import { useContext, useEffect, useState } from "react";
import {
  ActionIcon, Alert, Badge, Button, Collapse, Divider, Group, Menu, Modal, ScrollArea, Stack, Text, Textarea,
  TextInput, UnstyledButton,
} from "@mantine/core";
import {
  Archive, ArrowClockwise, ArrowCounterClockwise, CaretDown, CaretRight, Check, ClockCounterClockwise,
  GitBranch, GitDiff, Minus, Paperclip, PaperPlaneTilt, Plus, Sparkle, Trash, TrayArrowDown, TrayArrowUp,
  Warning,
} from "@phosphor-icons/react";
import type {
  GitBranch as GitBranchInfo, GitCommit, GitCommitDetail, GitFileChange, GitStashEntry, GitStatus, RpcCall,
} from "@ide/protocol";
import { WorkbenchContext } from "./workbenchContext";
import { isImeComposing } from "./workbenchStore";
import "./editor.css";

interface Props {
  root: string | null;
  api: RpcCall;
  refreshKey: number;
  onOpenDiff: (path: string, staged: boolean) => void;
  onAttachDiff: (staged: boolean) => void;
  onChooseProject: () => void;
  onGenerateCommitMessage?: (staged: boolean) => Promise<string | null>;
  onGitChanged?: () => void;
}

const STATUS_BADGE: Readonly<Record<GitFileChange["status"], { code: string; color: string; label: string }>> = {
  modified: { code: "M", color: "yellow", label: "Изменён" },
  added: { code: "A", color: "teal", label: "Добавлен" },
  deleted: { code: "D", color: "red", label: "Удалён" },
  renamed: { code: "R", color: "brand", label: "Переименован" },
  untracked: { code: "U", color: "gray", label: "Неотслеживаемый" },
  conflicted: { code: "C", color: "red", label: "Конфликт" },
};

function ChangeSection({
  title,
  items,
  staged,
  busy,
  onOpenDiff,
  onStage,
  onUnstage,
  onRequestDiscard,
  onStageAll,
  onUnstageAll,
}: {
  title: string;
  items: GitFileChange[];
  staged: boolean;
  busy: boolean;
  onOpenDiff: (path: string, staged: boolean) => void;
  onStage: (path: string) => void;
  onUnstage: (path: string) => void;
  onRequestDiscard: (path: string) => void;
  onStageAll: () => void;
  onUnstageAll: () => void;
}) {
  if (!items.length) return null;
  return (
    <Stack gap={2}>
      <Group justify="space-between" px={8} pt={4} wrap="nowrap">
        <Text fz="var(--uya-text-2xs)" fw={650} tt="uppercase" c="dimmed" style={{ letterSpacing: "0.05em" }}>
          {title} ({items.length})
        </Text>
        {staged ? (
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            disabled={busy}
            aria-label="Убрать все изменения из индекса"
            title="Убрать все из индекса"
            onClick={onUnstageAll}
          >
            <Minus size={11} weight="bold" />
          </ActionIcon>
        ) : (
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            disabled={busy}
            aria-label="Подготовить все изменения"
            title="Подготовить все"
            onClick={onStageAll}
          >
            <Plus size={11} weight="bold" />
          </ActionIcon>
        )}
      </Group>
      {items.map((item) => {
        const badge = STATUS_BADGE[item.status];
        const name = item.path.split("/").at(-1) ?? item.path;
        return (
          <div key={`${staged ? "s" : "u"}:${item.path}`} className="git-row-wrap">
            <UnstyledButton
              className="file-row git-file-row"
              title={`${item.path} · ${badge.label}`}
              style={{ flex: 1, minWidth: 0 }}
              onClick={() => onOpenDiff(item.path, staged)}
            >
              <Group gap={7} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                <Badge size="xs" variant="light" color={badge.color} radius="xs" px={5} w={20}>
                  {badge.code}
                </Badge>
                <Text size="xs" truncate="end">{name}</Text>
              </Group>
            </UnstyledButton>
            <Group gap={2} wrap="nowrap" className="git-row-actions">
              {staged ? (
                <ActionIcon
                  size="xs"
                  variant="subtle"
                  color="gray"
                  disabled={busy}
                  aria-label={`Убрать ${item.path} из индекса`}
                  title="Убрать из индекса"
                  onClick={() => onUnstage(item.path)}
                >
                  <Minus size={11} weight="bold" />
                </ActionIcon>
              ) : (
                <>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    disabled={busy}
                    aria-label={`Отменить изменения в ${item.path}`}
                    title="Отменить изменения"
                    onClick={() => onRequestDiscard(item.path)}
                  >
                    <ArrowCounterClockwise size={11} />
                  </ActionIcon>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="teal"
                    disabled={busy}
                    aria-label={`Подготовить ${item.path}`}
                    title="В индекс"
                    onClick={() => onStage(item.path)}
                  >
                    <Plus size={11} weight="bold" />
                  </ActionIcon>
                </>
              )}
            </Group>
          </div>
        );
      })}
    </Stack>
  );
}

export function GitPanel({
  root, api, refreshKey, onOpenDiff, onAttachDiff, onChooseProject, onGenerateCommitMessage, onGitChanged,
}: Props) {
  const workbench = useContext(WorkbenchContext);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [stashes, setStashes] = useState<GitStashEntry[]>([]);
  const [stashOpen, setStashOpen] = useState(false);
  const [stashMessage, setStashMessage] = useState("");
  const [dropStashTarget, setDropStashTarget] = useState<GitStashEntry | null>(null);
  const [commitsOpen, setCommitsOpen] = useState(false);
  const [selectedCommit, setSelectedCommit] = useState<GitCommit | null>(null);
  const [commitDetail, setCommitDetail] = useState<GitCommitDetail | null>(null);
  const [commitLoading, setCommitLoading] = useState(false);
  const [commitError, setCommitError] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  const anyModalOpen = discardTarget !== null || dropStashTarget !== null || selectedCommit !== null;
  useEffect(() => {
    if (!workbench || !anyModalOpen) return;
    workbench.store.setState((state) => ({ topModalCount: state.topModalCount + 1 }));
    return () => {
      workbench.store.setState((state) => ({ topModalCount: Math.max(0, state.topModalCount - 1) }));
    };
  }, [workbench, anyModalOpen]);

  useEffect(() => {
    if (!root) {
      setStatus(null);
      setBranches([]);
      setCommits([]);
      setStashes([]);
      setSelectedCommit(null);
      setCommitDetail(null);
      setError("");
      setNotice("");
      return;
    }
    let current = true;
    setError("");
    void Promise.all([
      api("git.status", { workspacePath: root }),
      api("git.branches", { workspacePath: root }).catch(() => []),
      api("git.log", { limit: 15, workspacePath: root }).catch(() => []),
      api("git.stash", { action: "list", workspacePath: root }).then((res) => res.entries).catch(() => []),
    ]).then(([nextStatus, nextBranches, nextLog, nextStashes]) => {
      if (!current) return;
      setStatus(nextStatus);
      setBranches(nextBranches);
      setCommits(nextLog);
      setStashes(nextStashes);
    }).catch((reason: unknown) => {
      if (current) setError(reason instanceof Error ? reason.message : "Не удалось получить статус Git.");
    });
    return () => { current = false; };
  }, [api, root, refreshKey, tick]);

  const conflictedPaths = Array.from(new Set(
    (status?.changes ?? []).filter((entry) => entry.status === "conflicted").map((entry) => entry.path),
  ));
  const staged = (status?.changes ?? []).filter((entry) => entry.staged && entry.status !== "conflicted");
  const unstaged = (status?.changes ?? []).filter((entry) => !entry.staged && entry.status !== "conflicted");

  async function mutate(operation: () => Promise<GitStatus | void>, successNote?: string) {
    if (!root || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await operation();
      if (next) setStatus(next);
      if (successNote) setNotice(successNote);
      setTick((value) => value + 1);
      onGitChanged?.();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Операция Git завершилась с ошибкой.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCommit() {
    if (!root || !commitMessage.trim() || !staged.length || busy) return;
    await mutate(async () => {
      const committed = await api("git.commit", { message: commitMessage.trim(), workspacePath: root });
      setCommitMessage("");
      setNotice(`Коммит ${committed.shortHash} создан в ветке ${committed.branch}`);
    });
  }

  async function handleGenerateMessage() {
    if (!onGenerateCommitMessage || generating || (!staged.length && !unstaged.length)) return;
    setGenerating(true);
    setError("");
    try {
      const suggestion = await onGenerateCommitMessage(staged.length > 0);
      if (suggestion) setCommitMessage(suggestion);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Не удалось сгенерировать сообщение коммита.");
    } finally {
      setGenerating(false);
    }
  }

  async function submitNewBranch() {
    if (!root || !newBranchName.trim() || busy) return;
    const branchName = newBranchName.trim();
    await mutate(async () => {
      const next = await api("git.createBranch", { name: branchName, checkout: true, workspacePath: root });
      setNewBranchName("");
      setNewBranchOpen(false);
      return next;
    }, `Переключено на новую ветку ${branchName}`);
  }

  async function pushStash() {
    if (!root || !status?.changes.length || busy) return;
    const msg = stashMessage.trim();
    await mutate(async () => {
      const result = await api("git.stash", {
        action: "push",
        ...(msg ? { message: msg } : {}),
        workspacePath: root,
      });
      setStashes(result.entries);
      setStashMessage("");
      return result.status;
    }, "Отложенное изменение сохранено");
  }

  async function popStash(entry: GitStashEntry) {
    if (!root || busy) return;
    await mutate(async () => {
      const result = await api("git.stash", { action: "pop", ref: entry.ref, workspacePath: root });
      setStashes(result.entries);
      return result.status;
    }, `Применено из ${entry.ref}`);
  }

  async function dropStash(entry: GitStashEntry) {
    if (!root || busy) return;
    await mutate(async () => {
      const result = await api("git.stash", { action: "drop", ref: entry.ref, workspacePath: root });
      setStashes(result.entries);
      return result.status;
    }, `Удалена запись ${entry.ref}`);
  }

  async function openCommitPreview(commit: GitCommit) {
    if (!root) return;
    setSelectedCommit(commit);
    setCommitDetail(null);
    setCommitError("");
    setCommitLoading(true);
    try {
      const detail = await api("git.showCommit", { hash: commit.hash, workspacePath: root });
      setCommitDetail(detail);
    } catch (reason: unknown) {
      setCommitError(reason instanceof Error ? reason.message : "Не удалось загрузить diff коммита.");
    } finally {
      setCommitLoading(false);
    }
  }

  function sendCommitDiffToChat() {
    if (!commitDetail || !workbench) return;
    const label = `@git-commit-${commitDetail.shortHash}`;
    const content = [
      `Коммит: ${commitDetail.hash}`,
      `Тема: ${commitDetail.subject}`,
      `Автор: ${commitDetail.author} · Дата: ${commitDetail.date}`,
      "",
      commitDetail.truncated ? "### Diff (обрезан)" : "### Diff",
      "```diff",
      commitDetail.diff,
      "```",
    ].join("\n");
    workbench.attachContextToComposer(
      label,
      content,
      `Разбери изменения коммита ${commitDetail.shortHash} («${commitDetail.subject}»).`,
    );
    setSelectedCommit(null);
    setCommitDetail(null);
  }

  return (
    <section className="tool-pane" aria-label="Управление версиями Git">
      <header className="tool-heading">
        <h2>Git</h2>
        {root && (
          <ActionIcon
            size="sm"
            aria-label="Обновить статус Git"
            title="Обновить статус Git"
            onClick={() => setTick((value) => value + 1)}
          >
            <ArrowClockwise size={13} />
          </ActionIcon>
        )}
      </header>

      {!root ? (
        <Stack align="center" justify="center" gap="xs" flex={1} p="md">
          <GitBranch size={22} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />
          <Button variant="default" size="compact-xs" onClick={onChooseProject}>Открыть папку</Button>
        </Stack>
      ) : !status && error ? (
        <Alert color="red" variant="light" m="xs">{error}</Alert>
      ) : !status ? (
        <Text size="xs" c="dimmed" p="sm" role="status">Читаем репозиторий…</Text>
      ) : !status.isRepo ? (
        <Stack align="center" justify="center" gap="xs" flex={1} p="md">
          <GitBranch size={20} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />
          <Text size="xs" c="dimmed" ta="center">Эта папка не является Git-репозиторием.</Text>
        </Stack>
      ) : (
        <ScrollArea className="tool-scroll" type="auto">
          <Stack gap="xs" p={8}>
            <Group justify="space-between" wrap="nowrap" px={2}>
              <Menu position="bottom-start" width={230}>
                <Menu.Target>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    disabled={busy}
                    leftSection={<GitBranch size={13} weight="duotone" color="var(--uya-accent)" />}
                    rightSection={<CaretDown size={10} weight="bold" />}
                  >
                    <Text size="xs" fw={620} truncate="end" maw={120}>{status.branch ?? "HEAD"}</Text>
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Локальные ветки</Menu.Label>
                  {branches.map((branch) => (
                    <Menu.Item
                      key={branch.name}
                      leftSection={branch.current ? <Check size={12} weight="bold" color="var(--uya-accent)" /> : <GitBranch size={12} />}
                      rightSection={branch.commit ? <Text fz="var(--uya-text-2xs)" c="dimmed" ff="monospace">{branch.commit}</Text> : undefined}
                      onClick={() => {
                        if (!branch.current) {
                          void mutate(
                            () => api("git.checkout", { branch: branch.name, workspacePath: root }),
                            `Переключено на ветку ${branch.name}`,
                          );
                        }
                      }}
                    >
                      <Text size="xs" truncate="end" maw={140}>{branch.name}</Text>
                    </Menu.Item>
                  ))}
                  <Menu.Divider />
                  <Menu.Item leftSection={<Plus size={12} />} onClick={() => setNewBranchOpen((v) => !v)}>
                    Создать ветку…
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>

              {(status.ahead || status.behind) ? (
                <Badge size="xs" variant="outline" color="gray" ff="monospace">
                  {status.ahead ? `↑${status.ahead}` : ""}{status.ahead && status.behind ? " " : ""}{status.behind ? `↓${status.behind}` : ""}
                </Badge>
              ) : null}
            </Group>

            <Collapse expanded={newBranchOpen}>
              <Group gap={4} wrap="nowrap">
                <TextInput
                  size="xs"
                  style={{ flex: 1 }}
                  aria-label="Имя новой ветки"
                  placeholder="feat/new-branch"
                  value={newBranchName}
                  onChange={(event) => setNewBranchName(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      if (isImeComposing(event)) return;
                      event.preventDefault();
                      void submitNewBranch();
                    }
                  }}
                />
                <Button size="compact-xs" color="ink" loading={busy} disabled={!newBranchName.trim()} onClick={() => void submitNewBranch()}>
                  Создать
                </Button>
              </Group>
            </Collapse>

            {conflictedPaths.length > 0 && (
              <Alert
                color="red"
                variant="light"
                py={6}
                px={8}
                icon={<Warning size={15} weight="duotone" />}
                title={`Конфликты слияния (${conflictedPaths.length})`}
              >
                <Stack gap={3} mt={4}>
                  {conflictedPaths.map((path) => {
                    const name = path.split("/").at(-1) ?? path;
                    return (
                      <div key={`conflict:${path}`} className="git-row-wrap">
                        <UnstyledButton
                          className="file-row git-file-row"
                          title={path}
                          style={{ flex: 1, minWidth: 0 }}
                          onClick={() => onOpenDiff(path, false)}
                        >
                          <Group gap={7} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                            <Badge size="xs" variant="light" color="red" radius="xs" px={5} w={20}>C</Badge>
                            <Text size="xs" truncate="end">{name}</Text>
                          </Group>
                        </UnstyledButton>
                        <ActionIcon
                          size="xs"
                          variant="subtle"
                          color="teal"
                          disabled={busy}
                          aria-label={`Отметить конфликт ${path} как решённый`}
                          title="В индекс (конфликт решён)"
                          onClick={() => void mutate(() => api("git.stage", { paths: [path], workspacePath: root }))}
                        >
                          <Check size={11} weight="bold" />
                        </ActionIcon>
                      </div>
                    );
                  })}
                </Stack>
              </Alert>
            )}

            {error && <Alert color="red" variant="light" py={5} px={8}>{error}</Alert>}
            {notice && <Alert color="teal" variant="light" py={5} px={8}>{notice}</Alert>}

            <Stack gap={5}>
              <Textarea
                size="xs"
                minRows={2}
                maxRows={4}
                autosize
                aria-label="Сообщение коммита"
                placeholder={staged.length ? "Сообщение коммита…" : "Подготовьте изменения для коммита…"}
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.currentTarget.value)}
              />
              <Group gap={5} wrap="nowrap">
                <Button
                  size="compact-xs"
                  color="ink"
                  variant="filled"
                  style={{ flex: 1 }}
                  loading={busy}
                  disabled={!staged.length || !commitMessage.trim() || conflictedPaths.length > 0}
                  onClick={() => void submitCommit()}
                >
                  Коммит ({staged.length})
                </Button>
                {onGenerateCommitMessage && (
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="gray"
                    loading={generating}
                    disabled={busy || (!staged.length && !unstaged.length)}
                    aria-label="Сгенерировать сообщение коммита с помощью ИИ"
                    title="Сгенерировать сообщение коммита с помощью ИИ"
                    onClick={() => void handleGenerateMessage()}
                  >
                    <Sparkle size={13} weight="duotone" />
                  </ActionIcon>
                )}
              </Group>
            </Stack>

            <Group gap={5} wrap="nowrap">
              <Button
                size="compact-xs"
                variant="default"
                style={{ flex: 1 }}
                disabled={!unstaged.length}
                leftSection={<Paperclip size={11} />}
                onClick={() => onAttachDiff(false)}
              >
                @git-diff ({unstaged.length})
              </Button>
              {staged.length > 0 && (
                <Button
                  size="compact-xs"
                  variant="default"
                  style={{ flex: 1 }}
                  leftSection={<GitDiff size={11} />}
                  onClick={() => onAttachDiff(true)}
                >
                  @git-staged ({staged.length})
                </Button>
              )}
            </Group>

            <Divider color="var(--uya-border-subtle)" />

            {!status.changes.length ? (
              <Text size="xs" c="dimmed" ta="center" py="sm">Рабочее дерево чистое.</Text>
            ) : (
              <Stack gap="xs">
                <ChangeSection
                  title="Подготовлено"
                  items={staged}
                  staged
                  busy={busy}
                  onOpenDiff={onOpenDiff}
                  onStage={(path) => void mutate(() => api("git.stage", { paths: [path], workspacePath: root }))}
                  onUnstage={(path) => void mutate(() => api("git.unstage", { paths: [path], workspacePath: root }))}
                  onRequestDiscard={(path) => setDiscardTarget(path)}
                  onStageAll={() => void mutate(() => api("git.stage", { all: true, workspacePath: root }))}
                  onUnstageAll={() => void mutate(() => api("git.unstage", { all: true, workspacePath: root }))}
                />
                <ChangeSection
                  title="Изменения"
                  items={unstaged}
                  staged={false}
                  busy={busy}
                  onOpenDiff={onOpenDiff}
                  onStage={(path) => void mutate(() => api("git.stage", { paths: [path], workspacePath: root }))}
                  onUnstage={(path) => void mutate(() => api("git.unstage", { paths: [path], workspacePath: root }))}
                  onRequestDiscard={(path) => setDiscardTarget(path)}
                  onStageAll={() => void mutate(() => api("git.stage", { all: true, workspacePath: root }))}
                  onUnstageAll={() => void mutate(() => api("git.unstage", { all: true, workspacePath: root }))}
                />
              </Stack>
            )}

            <Divider color="var(--uya-border-subtle)" />
            <UnstyledButton
              className="git-section-toggle"
              w="100%"
              px={4}
              py={2}
              aria-expanded={stashOpen}
              onClick={() => setStashOpen((v) => !v)}
            >
              <Group gap={6} wrap="nowrap">
                {stashOpen ? <CaretDown size={11} weight="bold" /> : <CaretRight size={11} weight="bold" />}
                <Archive size={12} color="var(--uya-text-muted)" aria-hidden="true" />
                <Text fz="var(--uya-text-2xs)" fw={650} tt="uppercase" c="dimmed" style={{ letterSpacing: "0.05em" }}>
                  Отложенные изменения ({stashes.length})
                </Text>
              </Group>
            </UnstyledButton>
            <Collapse expanded={stashOpen}>
              <Stack gap={6} pt={4}>
                <Group gap={4} wrap="nowrap">
                  <TextInput
                    size="xs"
                    style={{ flex: 1 }}
                    aria-label="Комментарий к отложенному изменению"
                    placeholder="Комментарий (необязательно)…"
                    value={stashMessage}
                    onChange={(event) => setStashMessage(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        if (isImeComposing(event)) return;
                        event.preventDefault();
                        void pushStash();
                      }
                    }}
                  />
                  <Button
                    size="compact-xs"
                    variant="default"
                    leftSection={<TrayArrowDown size={11} />}
                    loading={busy}
                    disabled={!status.changes.length}
                    onClick={() => void pushStash()}
                  >
                    Отложить
                  </Button>
                </Group>
                {!stashes.length ? (
                  <Text size="xs" c="dimmed" px={4}>Отложенных записей нет.</Text>
                ) : (
                  <Stack gap={3}>
                    {stashes.map((entry) => (
                      <div key={entry.ref} className="git-row-wrap" title={`${entry.ref} · ${entry.date}\n${entry.message}`}>
                        <Stack gap={0} style={{ flex: 1, minWidth: 0 }} px={6} py={3}>
                          <Group gap={5} wrap="nowrap">
                            <Text fz="var(--uya-text-2xs)" c="var(--uya-accent-text)" ff="monospace" style={{ flexShrink: 0 }}>{entry.ref}</Text>
                            <Text size="xs" truncate="end" style={{ flex: 1 }}>{entry.message}</Text>
                          </Group>
                          {entry.date && <Text fz="var(--uya-text-2xs)" c="dimmed">{entry.date}</Text>}
                        </Stack>
                        <Group gap={2} wrap="nowrap" className="git-row-actions">
                          <ActionIcon
                            size="xs"
                            variant="subtle"
                            color="teal"
                            disabled={busy}
                            aria-label={`Восстановить ${entry.ref}`}
                            title="Восстановить"
                            onClick={() => void popStash(entry)}
                          >
                            <TrayArrowUp size={11} />
                          </ActionIcon>
                          <ActionIcon
                            size="xs"
                            variant="subtle"
                            color="red"
                            disabled={busy}
                            aria-label={`Удалить ${entry.ref}`}
                            title="Удалить"
                            onClick={() => setDropStashTarget(entry)}
                          >
                            <Trash size={11} />
                          </ActionIcon>
                        </Group>
                      </div>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Collapse>

            {commits.length > 0 && (
              <>
                <Divider color="var(--uya-border-subtle)" />
                <UnstyledButton
                  className="git-section-toggle"
                  w="100%"
                  px={4}
                  py={2}
                  aria-expanded={commitsOpen}
                  onClick={() => setCommitsOpen((v) => !v)}
                >
                  <Group gap={6} wrap="nowrap">
                    {commitsOpen ? <CaretDown size={11} weight="bold" /> : <CaretRight size={11} weight="bold" />}
                    <ClockCounterClockwise size={12} color="var(--uya-text-muted)" aria-hidden="true" />
                    <Text fz="var(--uya-text-2xs)" fw={650} tt="uppercase" c="dimmed" style={{ letterSpacing: "0.05em" }}>
                      Недавние коммиты ({commits.length})
                    </Text>
                  </Group>
                </UnstyledButton>
                <Collapse expanded={commitsOpen}>
                  <Stack gap={4} pt={2}>
                    {commits.map((commit) => (
                      <UnstyledButton
                        key={commit.hash}
                        className="git-commit-row"
                        w="100%"
                        title={`${commit.hash}\n${commit.author} · ${commit.date}\nНажмите, чтобы посмотреть diff`}
                        onClick={() => void openCommitPreview(commit)}
                      >
                        <Group gap={6} wrap="nowrap">
                          <Text fz="var(--uya-text-2xs)" c="var(--uya-accent-text)" ff="monospace" style={{ flexShrink: 0 }}>{commit.shortHash}</Text>
                          <Text size="xs" truncate="end" style={{ flex: 1 }}>{commit.subject}</Text>
                        </Group>
                      </UnstyledButton>
                    ))}
                  </Stack>
                </Collapse>
              </>
            )}
          </Stack>
        </ScrollArea>
      )}

      <Modal
        opened={discardTarget !== null}
        onClose={() => setDiscardTarget(null)}
        closeButtonProps={{ "aria-label": "Закрыть" }}
        title="Отменить локальные изменения?"
        size="sm"
      >
        <Text size="xs" c="dimmed" mb="md">
          Несохранённые правки в файле <strong>{discardTarget}</strong> будут безвозвратно удалены (неотслеживаемые файлы будут удалены с диска).
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={() => setDiscardTarget(null)}>Отмена</Button>
          <Button
            color="red"
            loading={busy}
            onClick={() => {
              if (!discardTarget || !root) return;
              const target = discardTarget;
              setDiscardTarget(null);
              void mutate(() => api("git.discard", { paths: [target], workspacePath: root }));
            }}
          >
            Отменить изменения
          </Button>
        </Group>
      </Modal>

      <Modal
        opened={dropStashTarget !== null}
        onClose={() => setDropStashTarget(null)}
        closeButtonProps={{ "aria-label": "Закрыть" }}
        title="Удалить отложенное изменение?"
        size="sm"
      >
        <Text size="xs" c="dimmed" mb="md">
          Отложенное изменение <strong>{dropStashTarget?.ref}</strong> ({dropStashTarget?.message}) будет безвозвратно удалено.
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={() => setDropStashTarget(null)}>Отмена</Button>
          <Button
            color="red"
            loading={busy}
            onClick={() => {
              if (!dropStashTarget) return;
              const target = dropStashTarget;
              setDropStashTarget(null);
              void dropStash(target);
            }}
          >
            Удалить
          </Button>
        </Group>
      </Modal>

      <Modal
        opened={selectedCommit !== null}
        onClose={() => { setSelectedCommit(null); setCommitDetail(null); setCommitError(""); }}
        closeButtonProps={{ "aria-label": "Закрыть" }}
        title={selectedCommit ? `Коммит ${selectedCommit.shortHash}` : "Просмотр коммита"}
        size="xl"
      >
        <Stack gap="sm">
          {selectedCommit && (
            <Stack gap={2}>
              <Text size="sm" fw={600}>{commitDetail?.subject ?? selectedCommit.subject}</Text>
              <Group gap="xs" wrap="wrap">
                <Badge size="xs" variant="light" color="gray" ff="monospace">
                  {commitDetail?.hash ?? selectedCommit.hash}
                </Badge>
                <Text size="xs" c="dimmed">
                  {commitDetail?.author ?? selectedCommit.author} · {commitDetail?.date ?? selectedCommit.date}
                </Text>
              </Group>
            </Stack>
          )}
          {commitError && <Alert color="red" variant="light">{commitError}</Alert>}
          {commitLoading ? (
            <Text size="xs" c="dimmed" role="status">Загружаем diff коммита…</Text>
          ) : commitDetail ? (
            <Stack gap={6}>
              {commitDetail.truncated && (
                <Text size="xs" c="var(--uya-warning)">Diff был обрезан из-за большого размера.</Text>
              )}
              <ScrollArea.Autosize mah={420} type="auto">
                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 8,
                    background: "var(--uya-bg-code)",
                    border: "1px solid var(--uya-border-subtle)",
                    fontFamily: "var(--uya-font-mono)",
                    fontSize: 12,
                    lineHeight: 1.55,
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                  }}
                >
                  {commitDetail.diff || "Diff отсутствует."}
                </pre>
              </ScrollArea.Autosize>
            </Stack>
          ) : null}
          <Group justify="flex-end" gap="xs">
            {workbench && commitDetail && (
              <Button
                variant="filled"
                color="ink"
                leftSection={<PaperPlaneTilt size={14} />}
                onClick={sendCommitDiffToChat}
              >
                Отправить diff коммита в чат
              </Button>
            )}
            <Button variant="default" onClick={() => { setSelectedCommit(null); setCommitDetail(null); }}>
              Закрыть
            </Button>
          </Group>
        </Stack>
      </Modal>
    </section>
  );
}
