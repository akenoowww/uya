import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "@mantine/core";
import {
  ArrowLeft, ArrowRight, CheckCircle, Code, Cube, DownloadSimple, FileArrowUp, FileCode,
  GithubLogo, GlobeSimple, MagnifyingGlass, Package, PlugsConnected, PuzzlePiece, ShieldCheck,
  TerminalWindow, Trash,
} from "@phosphor-icons/react";
import type { CapabilityPack } from "@ide/protocol";
import { useTopModal, useWorkbench, useWorkbenchState } from "../workbenchContext";
import { Failure, Loading, messageOf, Panel, type PanelProps } from "./IntegrationUI";

const tabs = { catalog: "Каталог", installed: "Установленные", import: "Импорт JSON" };
const kinds = { rest: "REST", "mcp-http": "MCP · HTTP", "mcp-stdio": "MCP · stdio" };
const scopes = { builtin: "Встроено", project: "Проект", global: "Глобально" };
type Tab = keyof typeof tabs;
type Review = { pack: CapabilityPack; action: "install" | "remove" };

function mcpExample(kind: "mcp-stdio" | "mcp-http"): CapabilityPack {
  return {
    id: "local-mcp", name: "Локальный MCP", description: "Подключение локального сервера MCP",
    domain: "code", kind, enabled: false, requiresApproval: true, secretKeys: [],
    mcp: kind === "mcp-stdio" ? { command: "example-mcp", args: [] } : { url: "http://localhost:3000/mcp" },
  };
}

function ExtensionIcon({ pack }: { pack: CapabilityPack }) {
  const Icon = pack.kind === "mcp-stdio" ? TerminalWindow : pack.kind === "mcp-http" ? GlobeSimple
    : pack.id === "github-project" ? GithubLogo : pack.id === "pypi-package" ? Code
    : pack.id.startsWith("npm-") ? Package : PuzzlePiece;
  return <div className="ui-emblem"><Icon size={22} weight="duotone" /></div>;
}

function Confirm({ review, back, confirm, pending }: { review: Review; back: () => void; confirm: () => void; pending: boolean }) {
  const { pack, action } = review;
  const install = action === "install";
  const target = pack.rest ? pack.rest.method + " " + pack.rest.url
    : pack.mcp?.url ?? JSON.stringify([pack.mcp?.command, ...pack.mcp?.args ?? []]);
  return <>
    <div className="ui-toolbar">
      <button type="button" className="ui-link" onClick={back} disabled={pending}><ArrowLeft /> Назад</button>
      <h3>{install ? "Проверка перед установкой" : "Удаление расширения"}</h3>
    </div>
    <div className="ui-list">
      <div className="ui-row">
        <ExtensionIcon pack={pack} />
        <div className="ui-copy"><bdi>{pack.name}</bdi><small>{pack.id} · {kinds[pack.kind]}</small></div>
      </div>
      {install && <>
        <div className="ui-row">
          <div className="ui-copy">
            {pack.kind === "mcp-stdio" ? "Локальная команда и аргументы" : "Сетевой запрос"}
            <small className="ui-code">{target}</small>
            {pack.rest?.poll && <small className="ui-code">Опрос · {pack.rest.poll.urlTemplate}</small>}
            {pack.rest && !["text", "json"].includes(pack.rest.outputKind) && <small>
              Сохранение файла в проекте · {pack.rest.outputPathTemplate ?? "assets/"}
            </small>}
          </div>
        </div>
        <div className="ui-row">
          <div className="ui-copy">Доступ к ключам<small>{pack.secretKeys.join(", ") || "Не запрашивается"}</small></div>
        </div>
        <div className="ui-row">
          <details className="ui-copy">
            <summary>Конфигурация JSON</summary>
            <pre>{JSON.stringify(pack, null, 2)}</pre>
          </details>
        </div>
      </>}
    </div>
    <div className="ui-review ui-toolbar">
      <ShieldCheck size={24} />
      <div className="ui-copy">{install
        ? "Пакет будет доступен во всех проектах. Установка не запускает его. Включите пакет в настройках, когда будете готовы."
        : "Пакет удалится из всех проектов. Сохранённые ключи останутся в хранилище."}
        {install && pack.kind === "mcp-stdio" && <small>Проверьте команду и аргументы. Сервер получит доступ к локальной системе.</small>}
      </div>
      <button type="button" disabled={pending} className={install ? "ui-primary" : "ui-danger"} onClick={confirm}>
        {install ? <DownloadSimple /> : <Trash />} {install ? "Установить" : "Удалить"}
      </button>
    </div>
  </>;
}

interface MarketplaceProps {
  workspacePath?: string;
  configure: () => void;
  manifest: string;
  setManifest: (value: string) => void;
}

function Marketplace({ workspacePath, configure, manifest, setManifest }: MarketplaceProps) {
  const bridge = useWorkbenchState((s) => s.bridge);
  const [catalog, setCatalog] = useState<CapabilityPack[]>([]);
  const [installed, setInstalled] = useState<CapabilityPack[]>([]);
  const [tab, setTab] = useState<Tab>("catalog");
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<Review>();
  const [replacement, setReplacement] = useState<string>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useTopModal(replacement !== undefined);

  useEffect(() => {
    if (!bridge) return;
    let ignore = false;
    setLoading(true);
    setError("");
    void Promise.all([
      bridge.rpc("extensions.catalog", {}),
      bridge.rpc("capabilities.list", { workspacePath: workspacePath ?? null }),
    ]).then(([available, saved]) => {
      if (ignore) return;
      setCatalog(available);
      setInstalled(saved);
    }).catch((reason) => { if (!ignore) setError(messageOf(reason)); })
      .finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [bridge, version, workspacePath]);

  async function perform(operation: () => Promise<void>) {
    if (pending) return;
    setError("");
    setMessage("");
    setPending(true);
    try {
      await operation();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPending(false);
    }
  }

  function inspect(text: string) {
    if (!bridge) return;
    void perform(async () => {
      const pack = await bridge.rpc("extensions.inspect", { manifest: text, workspacePath });
      setReview({ action: "install", pack });
    });
  }

  function confirm() {
    if (!review || !bridge) return;
    const { action, pack } = review;
    void perform(async () => {
      if (action === "install") {
        const saved = await bridge.rpc("extensions.install", { manifest: JSON.stringify(pack), workspacePath });
        setInstalled((current) => [saved, ...current]);
        setMessage(saved.name + " установлен. Включите пакет в настройках расширений.");
        if (tab === "import") setManifest("");
      } else {
        await bridge.rpc("capabilities.remove", { id: pack.id });
        setInstalled((current) => current.filter(({ id }) => id !== pack.id));
        setMessage(pack.name + " удалён.");
      }
      setQuery("");
      setTab("installed");
      setReview(undefined);
    });
  }

  const filtered = (tab === "installed" ? installed : catalog).filter((pack) =>
    [pack.name, pack.id, pack.description, pack.kind].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  if (loading) return <Loading>Загружаем каталог…</Loading>;
  if (!catalog.length && error) return <Failure message={error} retry={() => setVersion((v) => v + 1)} />;
  return <>
    {error && <Failure message={error} />}
    {review ? <Confirm review={review} pending={pending} confirm={confirm}
      back={() => { setReview(undefined); setError(""); }} /> : <>
      <div className="ui-sections" role="group" aria-label="Разделы расширений">
        {(Object.keys(tabs) as Tab[]).map((key) => <button type="button" key={key} aria-pressed={tab === key} disabled={pending}
          onClick={() => { setTab(key); setError(""); setMessage(""); setQuery(""); }}>
          {tabs[key]} {key === "installed" && <span className="ui-count">{installed.length}</span>}
        </button>)}
      </div>
      {message && <div className="ui-notice" role="status"><CheckCircle size={18} /><span className="ui-copy">{message}</span></div>}
      {tab === "import" ? <>
        <Modal centered opened={replacement !== undefined} onClose={() => setReplacement(undefined)}
          closeButtonProps={{ "aria-label": "Закрыть" }}
          title="Заменить текущий JSON содержимым файла?" size="sm">
          <div className="uya-studio-actions">
            <Button variant="default" onClick={() => setReplacement(undefined)}>Оставить текущий</Button>
            <Button color="red" onClick={() => {
              if (replacement !== undefined) setManifest(replacement);
              setReplacement(undefined);
            }}>Заменить</Button>
          </div>
        </Modal>
        <div className="ui-toolbar">
          <div className="ui-copy">Манифест расширения (JSON) <small>JSON до 64 КБ. Вместо значений ключей используйте шаблоны {"{{API_KEY}}"}.</small></div>
          <input type="file" hidden ref={file} accept=".json,application/json" onChange={(event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!selected) return;
            void perform(async () => {
              if (selected.size > 65_536) throw new Error("Размер JSON превышает 64 КБ.");
              const incoming = await selected.text();
              if (manifest.trim() && incoming !== manifest) setReplacement(incoming);
              else setManifest(incoming);
            });
          }} />
          <button type="button" disabled={pending} onClick={() => file.current?.click()}><FileArrowUp size={16} /> Выбрать файл</button>
        </div>
        <textarea aria-label="Манифест расширения" spellCheck={false} className="ui-code" value={manifest}
          disabled={pending} placeholder="Вставьте JSON или выберите шаблон ниже" onChange={(event) => { setManifest(event.target.value); setError(""); }} />
        <div className="ui-toolbar">
          <span>Шаблоны</span>
          {(["rest", "mcp-http", "mcp-stdio"] as const).map((kind) => <button type="button" key={kind} disabled={pending || !!manifest.trim()}
            title={manifest.trim() ? "Очистите поле, чтобы вставить шаблон" : undefined}
            onClick={() => setManifest(JSON.stringify(kind === "rest" ? catalog[0] : mcpExample(kind), null, 2))}>{kinds[kind]}</button>)}
          <span className="ui-copy" />
          <button type="button" className="ui-primary" disabled={!manifest.trim() || pending} onClick={() => inspect(manifest)}>
            <FileCode size={15} /> Проверить
          </button>
        </div>
      </> : <>
        <label className="ui-search">
          <MagnifyingGlass size={16} />
          <input type="search" aria-label="Поиск расширений" placeholder="Найти по названию, типу или описанию"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {!filtered.length ? <div className="ui-placeholder"><Cube size={26} />Расширений не найдено</div> :
          <div className="ui-grid">
            {filtered.map((pack) => {
              const added = installed.some(({ id }) => id === pack.id);
              const scope = pack.scope ?? (pack.builtin ? "builtin" : "global");
              return <article key={pack.id}>
                <div className="ui-toolbar">
                  <ExtensionIcon pack={pack} />
                  <div className="ui-copy"><bdi>{pack.name}</bdi><small>{kinds[pack.kind]}{tab === "installed" && " · " + scopes[scope]}</small></div>
                </div>
                <p>{pack.description}</p>
                <div className="ui-toolbar">
                  {tab === "installed" ? <>
                    <span data-state={pack.enabled ? "ok" : "info"}>{pack.enabled ? "Включено" : "Отключено"}</span>
                    <span className="ui-copy" />
                    {scope === "global" && <button type="button" title="Удалить пакет" aria-label={"Удалить " + pack.name}
                      disabled={pending} onClick={() => { setReview({ pack, action: "remove" }); setMessage(""); }}><Trash size={15} /></button>}
                    <button type="button" className="ui-link" onClick={configure}>Настроить <ArrowRight /></button>
                  </> : <>
                    <small className="ui-copy">{pack.rest && new URL(pack.rest.url).hostname}</small>
                    <button type="button" disabled={added || pending} onClick={() => inspect(JSON.stringify(pack))}>
                      {added ? <CheckCircle /> : <DownloadSimple />} {added ? "Установлено" : "Установить"}
                    </button>
                  </>}
                </div>
              </article>;
            })}
          </div>}
        {tab === "catalog" && <div className="ui-toolbar ui-foot"><ShieldCheck size={16} />
          <p className="ui-copy">Встроенный каталог. Перед установкой проверьте доступы и адрес сервера.</p>
        </div>}
      </>}
    </>}
  </>;
}

export function Extensions({ onClose, onDirty }: PanelProps & { onDirty?: (dirty: boolean) => void }) {
  const workbench = useWorkbench();
  const workspacePath = useWorkbenchState((s) => s.workspace?.path);
  const [discard, setDiscard] = useState(false);
  const [manifest, setManifest] = useState("");
  useTopModal(discard);
  const dirty = !!manifest.trim();
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  function openSettings() {
    onClose();
    workbench.openSynapse("capabilities");
  }
  const configure = () => dirty ? setDiscard(true) : openSettings();
  return <Panel title="Расширения" subtitle="Инструменты MCP и REST для всех проектов"
    actions={<button type="button" onClick={configure}><PlugsConnected size={16} /> Настройки расширений</button>}>
    <Modal centered opened={discard} onClose={() => setDiscard(false)} closeButtonProps={{ "aria-label": "Закрыть" }} title="Открыть настройки и сбросить изменения в JSON?" size="sm">
      <div className="uya-studio-actions">
        <Button variant="default" onClick={() => setDiscard(false)}>Вернуться</Button>
        <Button color="red" onClick={openSettings}>Сбросить и перейти</Button>
      </div>
    </Modal>
    <Marketplace key={workspacePath} workspacePath={workspacePath} configure={configure} manifest={manifest} setManifest={setManifest} />
  </Panel>;
}
