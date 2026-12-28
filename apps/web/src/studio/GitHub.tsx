import { useEffect, useState } from "react";
import { Badge, Button, Checkbox, Group, Modal, Stack, Text, Textarea, TextInput } from "@mantine/core";
import {
  ArrowClockwise, ArrowLeft, ArrowSquareOut, CheckCircle, CircleDashed, CloudArrowDown, GitBranch,
  GithubLogo, GitMerge, GitPullRequest, LockSimple, PaperPlaneTilt, PlayCircle, Plus, SignIn,
  WarningCircle, XCircle,
} from "@phosphor-icons/react";
import type {
  CliDoctorEntry, GitHubFeed, GitHubItem, GitHubItemDetail, GitHubRepo, GitHubRunLog, GitHubStatusCheck,
} from "@ide/protocol";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import { Failure, Loading, messageOf, openGit, Panel, type PanelProps } from "./IntegrationUI";

const feeds = {
  issues: { icon: CircleDashed, label: "Задачи", section: "issues", item: "issues", detail: "Открытые задачи среди 50 последних обновлений" },
  pulls: { icon: GitPullRequest, label: "Запросы PR", section: "pulls", item: "pull", detail: "Последние обновлённые запросы на слияние" },
  actions: { icon: PlayCircle, label: "Проверки", section: "actions", item: "actions/runs", detail: "Последние запуски рабочих процессов" },
};
const labels: Record<string, string> = {
  draft: "Черновик", open: "Открыто", OPEN: "Открыто", CLOSED: "Закрыто", MERGED: "Слито",
  success: "Успешно", SUCCESS: "Успешно", failure: "Ошибка", FAILURE: "Ошибка",
  cancelled: "Отменено", CANCELLED: "Отменено", in_progress: "В работе", IN_PROGRESS: "В работе",
  queued: "В очереди", QUEUED: "В очереди", waiting: "Ожидание", timed_out: "Тайм-аут",
  skipped: "Пропущено", SKIPPED: "Пропущено", action_required: "Требует внимания",
  NEUTRAL: "Нейтрально", PENDING: "Ожидание", COMPLETED: "Завершено",
};

function labelForStatus(status?: string): string {
  if (!status) return "";
  return Object.hasOwn(labels, status) ? labels[status] : status;
}

function formatDate(iso?: string): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return undefined;
  return new Date(ts).toLocaleString("ru", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatDetailForComposer(repo: string, detail: GitHubItemDetail): string {
  const kindTitle = detail.kind === "pull" ? "Pull Request" : "Issue";
  const lines = [
    `${kindTitle} #${detail.number} (${repo}): ${detail.title}`,
    `Статус: ${labelForStatus(detail.state)}${detail.author ? ` · Автор: @${detail.author}` : ""}`,
  ];
  if (detail.url) lines.push(`URL: ${detail.url}`);
  if (detail.labels.length) lines.push(`Метки: ${detail.labels.join(", ")}`);
  if (detail.kind === "pull") {
    if (detail.headRefName || detail.baseRefName) {
      lines.push(`Ветки: ${detail.headRefName ?? "?"} -> ${detail.baseRefName ?? "?"}`);
    }
    if (detail.changedFiles !== undefined) {
      lines.push(`Изменения: +${detail.additions ?? 0} / -${detail.deletions ?? 0}, файлов: ${detail.changedFiles}`);
    }
  }
  lines.push("", "### Описание", detail.body.trim() || "(описание отсутствует)");
  if (detail.checks?.length) {
    lines.push("", "### Проверки CI");
    for (const check of detail.checks) {
      lines.push(`- ${check.name}: ${check.conclusion ?? check.status}`);
    }
  }
  if (detail.comments.length) {
    lines.push("", `### Комментарии (${detail.comments.length})`);
    for (const comment of detail.comments) {
      lines.push(`@${comment.author}${comment.createdAt ? ` (${comment.createdAt})` : ""}:\n${comment.body}`);
    }
  }
  if (detail.diff?.trim()) {
    lines.push("", detail.diffTruncated ? "### Diff (обрезан до 32 КБ)" : "### Diff", "```diff", detail.diff, "```");
  }
  return lines.join("\n");
}

function formatRunForComposer(repo: string, item: GitHubItem, log?: GitHubRunLog): string {
  const lines = [
    `GitHub Actions Run #${item.id} (${repo}): ${item.title}`,
    `Статус: ${labelForStatus(item.status)}${item.branch ? ` · Ветка: ${item.branch}` : ""}${item.author ? ` · Автор: @${item.author}` : ""}`,
  ];
  if (log?.log.trim()) {
    lines.push("", log.truncated ? "### Лог ошибок (обрезан до 32 КБ)" : "### Лог ошибок", "```", log.log, "```");
  } else {
    lines.push("", "Лог ошибок отсутствует.");
  }
  return lines.join("\n");
}

function CheckIcon({ check }: { check: GitHubStatusCheck }) {
  const value = (check.conclusion || check.status || "").toLowerCase();
  if (value === "success") return <CheckCircle size={15} weight="duotone" color="var(--uya-positive)" />;
  if (value === "failure" || value === "timed_out" || value === "action_required") {
    return <XCircle size={15} weight="duotone" color="var(--uya-danger)" />;
  }
  return <WarningCircle size={15} weight="duotone" color="var(--uya-warning)" />;
}

interface SelectedItem {
  feed: GitHubFeed;
  item: GitHubItem;
}

function RepoFeed({ root, repo, ghAvailable, onClose }: {
  root: string;
  repo: string;
  ghAvailable: boolean;
  onClose: () => void;
}) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const [access, setAccess] = useState<"public" | "gh">("public");
  const [accessChosenManually, setAccessChosenManually] = useState(false);
  const [ghDoctor, setGhDoctor] = useState<CliDoctorEntry | null>(null);
  const [feed, setFeed] = useState<GitHubFeed>("issues");
  const [items, setItems] = useState<GitHubItem[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ text: string; url?: string } | null>(null);

  const [selected, setSelected] = useState<SelectedItem | null>(null);
  const [detail, setDetail] = useState<GitHubItemDetail | null>(null);
  const [runLog, setRunLog] = useState<GitHubRunLog | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [sendingId, setSendingId] = useState<number | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prBase, setPrBase] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [prBusy, setPrBusy] = useState(false);
  const [prError, setPrError] = useState("");
  useTopModal(createOpen);

  useEffect(() => {
    if (!bridge || !ghAvailable) return;
    let active = true;
    void bridge.rpc("diagnostics.cliDoctor", { ids: ["gh"] })
      .then((report) => {
        if (!active) return;
        const entry = report.entries.find((item) => item.id === "gh") ?? null;
        setGhDoctor(entry);
        if (entry?.authStatus === "authenticated" && !accessChosenManually) {
          setAccess("gh");
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [bridge, ghAvailable, accessChosenManually]);

  const section = feeds[feed];
  const url = "https://github.com/" + repo;
  const path = url + "/" + section.section;

  async function load(next: GitHubFeed, accessOverride?: "public" | "gh") {
    if (!bridge || pending) return;
    const mode = accessOverride ?? access;
    setFeed(next);
    setSelected(null);
    setDetail(null);
    setRunLog(null);
    setDetailError("");
    setPending(true);
    setError("");
    setItems(undefined);
    try {
      setItems(await bridge.rpc("github.list", { workspacePath: root, repo, feed: next, access: mode }));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPending(false);
    }
  }

  async function inspectItem(targetFeed: GitHubFeed, item: GitHubItem) {
    if (!bridge) return;
    setSelected({ feed: targetFeed, item });
    setDetail(null);
    setRunLog(null);
    setDetailError("");
    setNotice(null);
    if (!ghAvailable) {
      setDetailError("Для просмотра подробностей, комментариев, diff и логов установите GitHub CLI (gh).");
      return;
    }
    setDetailLoading(true);
    try {
      if (targetFeed === "actions") {
        setRunLog(await bridge.rpc("github.runLog", { workspacePath: root, runId: item.id }));
      } else {
        setDetail(await bridge.rpc("github.itemDetail", {
          workspacePath: root,
          kind: targetFeed === "pulls" ? "pull" : "issue",
          number: item.id,
          includeDiff: targetFeed === "pulls",
        }));
      }
    } catch (reason) {
      setDetailError(messageOf(reason));
    } finally {
      setDetailLoading(false);
    }
  }

  function sendDetailToChat(target: SelectedItem, loadedDetail: GitHubItemDetail | null, loadedLog: GitHubRunLog | null) {
    if (target.feed === "actions") {
      const label = `@github-ci-log-#${target.item.id}`;
      const content = formatRunForComposer(repo, target.item, loadedLog ?? undefined);
      workbench.attachContextToComposer(
        label,
        content,
        `Разбери падение GitHub Actions в ${label} («${target.item.title}») и предложи исправление.`,
      );
      onClose();
      return;
    }
    const kindTag = target.feed === "pulls" ? "pr" : "issue";
    const label = `@github-${kindTag}-#${target.item.id}`;
    const content = loadedDetail
      ? formatDetailForComposer(repo, loadedDetail)
      : `${target.feed === "pulls" ? "Pull Request" : "Issue"} #${target.item.id} (${repo}): ${target.item.title}\nURL: ${url}/${feeds[target.feed].item}/${target.item.id}`;
    const prompt = target.feed === "pulls"
      ? `Проведи ревью PR #${target.item.id} («${target.item.title}») по контексту ${label}.`
      : `Помоги решить задачу #${target.item.id} («${target.item.title}») по контексту ${label}.`;
    workbench.attachContextToComposer(label, content, prompt);
    onClose();
  }

  async function quickSendToChat(targetFeed: GitHubFeed, item: GitHubItem) {
    if (!bridge || sendingId !== null) return;
    setSendingId(item.id);
    try {
      if (!ghAvailable) {
        sendDetailToChat({ feed: targetFeed, item }, null, null);
        return;
      }
      if (targetFeed === "actions") {
        const log = await bridge.rpc("github.runLog", { workspacePath: root, runId: item.id }).catch(() => null);
        sendDetailToChat({ feed: targetFeed, item }, null, log);
      } else {
        const loaded = await bridge.rpc("github.itemDetail", {
          workspacePath: root,
          kind: targetFeed === "pulls" ? "pull" : "issue",
          number: item.id,
          includeDiff: targetFeed === "pulls",
        }).catch(() => null);
        sendDetailToChat({ feed: targetFeed, item }, loaded, null);
      }
    } finally {
      setSendingId(null);
    }
  }

  async function handleCheckoutPr(number: number) {
    if (!bridge || checkoutBusy) return;
    setCheckoutBusy(true);
    setDetailError("");
    setNotice(null);
    try {
      const result = await bridge.rpc("github.checkoutPr", { workspacePath: root, number });
      workbench.store.setState((state) => ({ refreshKey: state.refreshKey + 1 }));
      void workbench.core.refreshWorkspaceMetadata(root);
      setNotice({
        text: result.branch
          ? `Переключено на ветку PR #${result.number}: ${result.branch}`
          : `Выполнено переключение на PR #${result.number}`,
      });
    } catch (reason) {
      setDetailError(messageOf(reason));
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleCreatePr() {
    if (!bridge || prBusy || !prTitle.trim()) return;
    setPrBusy(true);
    setPrError("");
    try {
      const created = await bridge.rpc("github.createPr", {
        workspacePath: root,
        title: prTitle.trim(),
        body: prBody,
        ...(prBase.trim() ? { base: prBase.trim() } : {}),
        draft: prDraft,
      });
      setCreateOpen(false);
      setPrTitle("");
      setPrBody("");
      setPrBase("");
      setPrDraft(false);
      setNotice({
        text: created.number ? `Создан Pull Request #${created.number}` : "Pull Request создан",
        url: created.url,
      });
      void load("pulls", "gh");
    } catch (reason) {
      setPrError(messageOf(reason));
    } finally {
      setPrBusy(false);
    }
  }

  function launchGhLogin() {
    const command = ghDoctor?.loginCommand ?? ["gh", "auth", "login"];
    const executable = ghDoctor?.command ?? command[0];
    if (workbench.openInteractiveTerminal("GitHub CLI · вход", [executable, ...command.slice(1)], "login:gh")) {
      onClose();
    }
  }

  return <>
    <div className="ui-toolbar ui-repo">
      <button type="button" className="ui-link ui-copy" onClick={() => void workbench.openExternalUrl(url)}>
        <GithubLogo size={22} weight="fill" /><bdi>{repo}</bdi><ArrowSquareOut />
      </button>
      {ghDoctor?.authStatus === "authenticated" && ghDoctor.account && (
        <Badge size="sm" variant="light" color="teal" title={ghDoctor.detail}>
          gh: {ghDoctor.account}
        </Badge>
      )}
      {ghAvailable && ghDoctor && ghDoctor.authStatus !== "authenticated" && (
        <button type="button" onClick={launchGhLogin} title="Выполнить gh auth login во встроенном терминале">
          <SignIn size={14} /> Войти в gh
        </button>
      )}
      {ghAvailable && (
        <button type="button" className="ui-primary" onClick={() => { setPrError(""); setCreateOpen(true); }}>
          <Plus size={14} /> Создать PR
        </button>
      )}
      <select aria-label="Способ доступа к GitHub" value={access} disabled={pending}
        onChange={(event) => {
          setAccessChosenManually(true);
          setAccess(event.target.value === "gh" ? "gh" : "public");
          setItems(undefined);
          setSelected(null);
          setError("");
        }}>
        <option value="public">Без авторизации</option>
        <option value="gh" disabled={!ghAvailable}>GitHub CLI {ghAvailable ? "(gh)" : "не установлен"}</option>
      </select>
    </div>

    {notice && (
      <div className="ui-notice" role="status">
        <CheckCircle size={18} />
        <div className="ui-copy">{notice.text}</div>
        {notice.url && (
          <button type="button" className="ui-link" onClick={() => void workbench.openExternalUrl(notice.url!)}>
            Открыть <ArrowSquareOut size={14} />
          </button>
        )}
      </div>
    )}

    <div className="ui-sections" role="group" aria-label="Разделы GitHub">
      {(Object.keys(feeds) as GitHubFeed[]).map((key) => {
        const entry = feeds[key];
        return <button type="button" key={key} aria-pressed={feed === key} disabled={pending}
          onClick={() => {
            if (key === feed && !selected) return;
            setSelected(null);
            setDetail(null);
            setRunLog(null);
            setDetailError("");
            if (items && key !== feed) void load(key);
            else if (key !== feed) { setFeed(key); setError(""); }
          }}>
          <entry.icon size={16} /> {entry.label}
        </button>;
      })}
    </div>

    {selected ? (
      <Stack gap="md">
        <div className="ui-toolbar">
          <button type="button" onClick={() => { setSelected(null); setDetail(null); setRunLog(null); setDetailError(""); }}>
            <ArrowLeft size={15} /> К списку
          </button>
          <button
            type="button"
            className="ui-primary"
            disabled={detailLoading}
            onClick={() => sendDetailToChat(selected, detail, runLog)}
          >
            <PaperPlaneTilt size={15} /> Отправить в чат
          </button>
          {selected.feed === "pulls" && ghAvailable && (
            <button
              type="button"
              disabled={checkoutBusy}
              onClick={() => void handleCheckoutPr(selected.item.id)}
            >
              <GitMerge size={15} /> {checkoutBusy ? "Переключаем…" : "Переключиться на ветку PR"}
            </button>
          )}
          {selected.feed === "actions" && ghAvailable && (
            <button type="button" disabled={detailLoading} onClick={() => void inspectItem(selected.feed, selected.item)}>
              <ArrowClockwise size={15} /> Обновить лог
            </button>
          )}
          <button
            type="button"
            className="ui-link"
            onClick={() => void workbench.openExternalUrl(detail?.url ?? `${url}/${feeds[selected.feed].item}/${selected.item.id}`)}
          >
            Открыть на GitHub <ArrowSquareOut size={14} />
          </button>
        </div>

        <article>
          <div className="ui-toolbar">
            <div className="ui-copy">
              <Group gap={8} wrap="wrap" align="center">
                <Text fw={650} size="md">
                  {selected.feed !== "actions" ? `#${selected.item.id} · ` : ""}{detail?.title ?? selected.item.title}
                </Text>
                {(detail?.state || selected.item.status) && (
                  <span className="ui-status" data-state={(detail?.state ?? selected.item.status ?? "").toLowerCase()}>
                    {labelForStatus(detail?.state ?? selected.item.status)}
                  </span>
                )}
              </Group>
              <small>
                {[
                  (detail?.author ?? selected.item.author) && `@${detail?.author ?? selected.item.author}`,
                  detail?.headRefName && detail?.baseRefName
                    ? `${detail.headRefName} → ${detail.baseRefName}`
                    : selected.item.branch,
                  detail?.changedFiles !== undefined
                    ? `+${detail.additions ?? 0} / -${detail.deletions ?? 0} · файлов: ${detail.changedFiles}`
                    : undefined,
                ].filter(Boolean).join(" · ")}
              </small>
            </div>
          </div>

          {detail?.labels && detail.labels.length > 0 && (
            <Group gap={6} wrap="wrap">
              {detail.labels.map((label) => (
                <Badge key={label} size="xs" variant="light" color="gray">{label}</Badge>
              ))}
            </Group>
          )}

          {detailError && <Failure message={detailError} retry={ghAvailable ? () => void inspectItem(selected.feed, selected.item) : undefined} />}

          {detailLoading ? (
            <Loading>{selected.feed === "actions" ? "Загружаем лог ошибок CI…" : "Загружаем подробности через GitHub CLI…"}</Loading>
          ) : selected.feed === "actions" ? (
            <Stack gap="xs">
              <h3>Лог ошибок</h3>
              {runLog?.log ? (
                <>
                  {runLog.truncated && <small>Показаны первые 32 КБ лога ошибок.</small>}
                  <pre>{runLog.log}</pre>
                </>
              ) : !detailError ? (
                <p>Логи ошибок отсутствуют (запуск завершился успешно или логи уже удалены GitHub).</p>
              ) : null}
            </Stack>
          ) : detail ? (
            <Stack gap="md">
              <div>
                <h3>Описание</h3>
                {detail.body.trim() ? <pre>{detail.body}</pre> : <p>Описание отсутствует.</p>}
              </div>

              {detail.checks && detail.checks.length > 0 && (
                <div>
                  <h3>Проверки CI ({detail.checks.length})</h3>
                  <div className="ui-list">
                    {detail.checks.map((check, idx) => (
                      <div key={`${check.name}-${idx}`} className="ui-row">
                        <CheckIcon check={check} />
                        <span className="ui-copy">{check.name}</span>
                        <span className="ui-status" data-state={(check.conclusion ?? check.status).toLowerCase()}>
                          {labelForStatus(check.conclusion ?? check.status)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h3>Комментарии ({detail.comments.length})</h3>
                {detail.comments.length === 0 ? (
                  <p>Комментариев пока нет.</p>
                ) : (
                  <div className="ui-list">
                    {detail.comments.map((comment, idx) => (
                      <div key={`${comment.author}-${idx}`} className="ui-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                        <Group justify="space-between" gap="xs">
                          <Text size="xs" fw={600}>@{comment.author}</Text>
                          {comment.createdAt && <small>{formatDate(comment.createdAt)}</small>}
                        </Group>
                        <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>{comment.body}</Text>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {detail.kind === "pull" && detail.diff !== undefined && (
                <details open={detail.diff.length > 0 && detail.diff.length < 12_000}>
                  <summary>
                    <strong>Diff изменений{detail.diffTruncated ? " (обрезан до 32 КБ)" : ""}</strong>
                  </summary>
                  {detail.diff.trim() ? <pre style={{ marginTop: 8 }}>{detail.diff}</pre> : <p>Diff пуст.</p>}
                </details>
              )}
            </Stack>
          ) : null}
        </article>
      </Stack>
    ) : pending ? <Loading>Получаем данные GitHub…</Loading> : error ?
      <Failure message={error} retry={() => void load(feed)} /> :
      !items ? <div className="ui-placeholder">
        <div className="ui-emblem"><section.icon size={30} /></div>
        <strong>{section.detail}</strong>
        <p>{access === "gh"
          ? "Uya вызовет GitHub CLI (gh) с текущей учётной записью. Проверьте, что у неё есть доступ к проекту."
          : "Uya запросит данные репозитория через публичный API GitHub. Для закрытого проекта и действий выберите GitHub CLI."}</p>
        <button type="button" className="ui-primary" onClick={() => void load(feed)}>
          <CloudArrowDown size={17} /> Загрузить с GitHub
        </button>
      </div> : <>
        <div className="ui-toolbar">
          <p className="ui-copy">{section.detail} · {items.length}</p>
          <button type="button" onClick={() => void load(feed)}><ArrowClockwise /> Обновить</button>
        </div>
        {!items.length ? <div className="ui-placeholder">В выборке нет записей</div> :
          <div className="ui-list">{items.map((item) => {
            const updated = Date.parse(item.updatedAt ?? "");
            const info = [
              feed !== "actions" && "#" + item.id, item.author, item.branch,
              !Number.isNaN(updated) && new Date(updated).toLocaleDateString("ru", { day: "numeric", month: "short", year: "numeric" }),
            ].filter(Boolean).join(" · ");
            const isFailedRun = feed === "actions" && item.status === "failure";
            return (
              <div className="ui-row" key={item.id}>
                <button
                  type="button"
                  className="ui-link ui-copy"
                  style={{ display: "flex", alignItems: "center", gap: 12, textAlign: "left", padding: 0, color: "inherit", border: 0 }}
                  onClick={() => void inspectItem(feed, item)}
                >
                  <section.icon size={19} />
                  <span className="ui-copy">
                    <bdi>{item.title}</bdi>
                    <small>{info}</small>
                  </span>
                </button>
                {item.status && (
                  <span className="ui-status" data-state={item.status}>
                    {labelForStatus(item.status)}
                  </span>
                )}
                <button
                  type="button"
                  disabled={sendingId === item.id}
                  title={isFailedRun ? "Отправить лог ошибок CI в чат" : "Отправить в чат"}
                  onClick={() => void quickSendToChat(feed, item)}
                >
                  <PaperPlaneTilt size={14} /> {sendingId === item.id ? "…" : "В чат"}
                </button>
                <button
                  type="button"
                  aria-label="Открыть на GitHub"
                  title="Открыть на GitHub"
                  onClick={() => void workbench.openExternalUrl(url + "/" + section.item + "/" + item.id)}
                >
                  <ArrowSquareOut size={15} />
                </button>
              </div>
            );
          })}</div>}
      </>}

    <div className="ui-toolbar ui-foot">
      <LockSimple size={15} />
      <p className="ui-copy">
        {access === "gh" ? "GitHub CLI (gh) · До 25 записей" : "Публичный API · Только чтение · До 25 записей"}
      </p>
      <button type="button" className="ui-link" onClick={() => void workbench.openExternalUrl(path)}>
        Открыть на GitHub <ArrowSquareOut />
      </button>
    </div>

    <Modal
      opened={createOpen}
      onClose={() => { if (!prBusy) setCreateOpen(false); }}
      closeButtonProps={{ "aria-label": "Закрыть" }}
      title="Создать запрос PR"
      size="md"
    >
      <Stack gap="sm">
        {prError && <Failure message={prError} />}
        <TextInput
          label="Заголовок"
          placeholder="feat: добавить проверку CLI"
          required
          value={prTitle}
          onChange={(event) => setPrTitle(event.currentTarget.value)}
        />
        <Textarea
          label="Описание"
          placeholder="Кратко опишите внесённые изменения…"
          minRows={4}
          autosize
          value={prBody}
          onChange={(event) => setPrBody(event.currentTarget.value)}
        />
        <TextInput
          label="Целевая ветка (необязательно)"
          placeholder="main"
          value={prBase}
          onChange={(event) => setPrBase(event.currentTarget.value)}
        />
        <Checkbox
          label="Черновик"
          checked={prDraft}
          onChange={(event) => setPrDraft(event.currentTarget.checked)}
        />
        <Group justify="flex-end" gap="xs" mt="xs">
          <Button variant="default" disabled={prBusy} onClick={() => setCreateOpen(false)}>Отмена</Button>
          <Button color="ink" loading={prBusy} disabled={!prTitle.trim()} onClick={() => void handleCreatePr()}>
            Создать PR
          </Button>
        </Group>
      </Stack>
    </Modal>
  </>;
}

function Repository({ root, onClose }: { root: string; onClose: () => void }) {
  const bridge = useWorkbenchState((s) => s.bridge);
  const [data, setData] = useState<GitHubRepo>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!bridge) return;
    let ignore = false;
    setData(undefined);
    setError("");
    void bridge.rpc("github.repo", { workspacePath: root })
      .then((value) => { if (!ignore) setData(value); })
      .catch((error) => { if (!ignore) setError(messageOf(error)); });
    return () => { ignore = true; };
  }, [bridge, root, version]);

  if (error) return <Failure message={error} retry={() => setVersion((version) => version + 1)} />;
  if (!data) return <Loading>Читаем локальный адрес origin…</Loading>;
  if (!data.repo) return <div className="ui-placeholder">
    <GithubLogo size={32} />
    <strong>Репозиторий GitHub не найден</strong>
    <p>Укажите для origin HTTPS- или SSH-адрес github.com без встроенных ключей доступа.</p>
    <button type="button" onClick={() => setVersion((version) => version + 1)}><ArrowClockwise /> Проверить снова</button>
  </div>;
  return <RepoFeed key={data.repo} root={root} repo={data.repo} ghAvailable={data.ghAvailable} onClose={onClose} />;
}

export function GitHub({ onClose }: PanelProps) {
  const workbench = useWorkbench();
  const root = useWorkbenchState((s) => s.workspace?.path);
  const branch = useWorkbenchState((s) => s.gitBranch);
  return <Panel title="GitHub" subtitle="Задачи, запросы на слияние, CI-логи и создание PR"
    actions={root && <button type="button" title="Управление ветками Git" onClick={() => openGit(workbench, onClose)}>
      <GitBranch size={16} /><span className="ui-branch">{branch ? "Ветки · " + branch : "Ветки Git"}</span>
    </button>}>
    {root ? <Repository key={root} root={root} onClose={onClose} /> : <div className="ui-placeholder">
      <strong>Откройте папку с репозиторием</strong>
      <button type="button" onClick={() => { onClose(); void workbench.pickProject(); }}>Открыть проект</button>
    </div>}
  </Panel>;
}
