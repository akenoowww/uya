import { useEffect, useState } from "react";
import {
  ArrowClockwise, ArrowSquareOut, CircleDashed, CloudArrowDown, GitBranch, GithubLogo,
  GitPullRequest, LockSimple, PlayCircle,
} from "@phosphor-icons/react";
import type { GitHubFeed, GitHubItem, GitHubRepo } from "@ide/protocol";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { Failure, Loading, messageOf, openGit, Panel, type PanelProps } from "./IntegrationUI";

const feeds = {
  issues: { icon: CircleDashed, label: "Задачи", section: "issues", item: "issues", detail: "Открытые задачи среди 50 последних обновлений Issues и PR" },
  pulls: { icon: GitPullRequest, label: "Pull requests", section: "pulls", item: "pull", detail: "Последние обновлённые запросы на слияние" },
  actions: { icon: PlayCircle, label: "Actions", section: "actions", item: "actions/runs", detail: "Последние запуски рабочих процессов" },
};
const labels: Record<string, string> = {
  draft: "Черновик", open: "Открыто", success: "Успешно", failure: "Ошибка", cancelled: "Отменено", in_progress: "В работе",
  queued: "В очереди", waiting: "Ожидание", timed_out: "Тайм-аут", skipped: "Пропущено", action_required: "Требует внимания",
};

function RepoFeed({ root, repo, ghAvailable }: { root: string; repo: string; ghAvailable: boolean }) {
  const workbench = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const [access, setAccess] = useState<"public" | "gh">("public");
  const [feed, setFeed] = useState<GitHubFeed>("issues");
  const [items, setItems] = useState<GitHubItem[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const section = feeds[feed];
  const url = "https://github.com/" + repo;
  const path = url + "/" + section.section;

  async function load(next: GitHubFeed) {
    if (!bridge || pending) return;
    setFeed(next);
    setPending(true);
    setError("");
    setItems(undefined);
    try {
      setItems(await bridge.rpc("github.list", { workspacePath: root, repo, feed: next, access }));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPending(false);
    }
  }

  return <>
    <div className="ui-toolbar ui-repo">
      <button type="button" className="ui-link ui-copy" onClick={() => void workbench.openExternalUrl(url)}>
        <GithubLogo size={22} weight="fill" /><bdi>{repo}</bdi><ArrowSquareOut />
      </button>
      <select aria-label="Способ доступа к GitHub" value={access} disabled={pending}
        onChange={(event) => {
          setAccess(event.target.value === "gh" ? "gh" : "public");
          setItems(undefined);
          setError("");
        }}>
        <option value="public">Без авторизации</option>
        <option value="gh" disabled={!ghAvailable}>GitHub CLI {ghAvailable ? "(gh)" : "не установлен"}</option>
      </select>
    </div>
    <div className="ui-sections" role="group" aria-label="Разделы GitHub">
      {(Object.keys(feeds) as GitHubFeed[]).map((key) => {
        const entry = feeds[key];
        return <button type="button" key={key} aria-pressed={feed === key} disabled={pending}
          onClick={() => {
            if (key === feed) return;
            if (items) void load(key);
            else { setFeed(key); setError(""); }
          }}>
          <entry.icon size={16} /> {entry.label}
        </button>;
      })}
    </div>
    {pending ? <Loading>Получаем данные GitHub…</Loading> : error ?
      <Failure message={error} retry={() => void load(feed)} /> :
      !items ? <div className="ui-placeholder">
        <div className="ui-emblem"><section.icon size={30} /></div>
        <strong>{section.detail}</strong>
        <p>{access === "gh"
          ? "Uya вызовет gh api с текущей учётной записью GitHub CLI. Проверьте, что у неё есть доступ к проекту."
          : "Uya запросит данные репозитория через публичный API GitHub. Для закрытого проекта выберите GitHub CLI."}</p>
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
            return <button type="button" className="ui-row" key={item.id}
              onClick={() => void workbench.openExternalUrl(url + "/" + section.item + "/" + item.id)}>
              <section.icon size={19} />
              <span className="ui-copy">
                <bdi>{item.title}</bdi>
                <small>{info}</small>
              </span>
              {item.status && <span className="ui-status" data-state={item.status}>{Object.hasOwn(labels, item.status) ? labels[item.status] : item.status}</span>}
              <ArrowSquareOut size={15} />
            </button>;
          })}</div>}
      </>}
    <div className="ui-toolbar ui-foot">
      <LockSimple size={15} /><p className="ui-copy">Только чтение · До 25 записей</p>
      <button type="button" className="ui-link" onClick={() => void workbench.openExternalUrl(path)}>
        Открыть на GitHub <ArrowSquareOut />
      </button>
    </div>
  </>;
}

function Repository({ root }: { root: string }) {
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
  return <RepoFeed key={data.repo} root={root} repo={data.repo} ghAvailable={data.ghAvailable} />;
}

export function GitHub({ onClose }: PanelProps) {
  const workbench = useWorkbench();
  const root = useWorkbenchState((s) => s.workspace?.path);
  const branch = useWorkbenchState((s) => s.gitBranch);
  return <Panel title="GitHub" subtitle="Задачи, запросы на слияние и автоматические проверки"
    actions={root && <button type="button" title="Управление ветками Git" onClick={() => openGit(workbench, onClose)}>
      <GitBranch size={16} /><span className="ui-branch">{branch ? "Ветки · " + branch : "Ветки Git"}</span>
    </button>}>
    {root ? <Repository key={root} root={root} /> : <div className="ui-placeholder">
      <strong>Откройте папку с репозиторием</strong>
      <button type="button" onClick={() => { onClose(); void workbench.pickProject(); }}>Открыть проект</button>
    </div>}
  </Panel>;
}
