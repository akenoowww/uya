import { useEffect, useMemo, useState } from "react";
import { ArrowClockwise, ArrowLeft, ArrowRight, Code, FileCode, MagnifyingGlass, Paperclip, TreeStructure } from "@phosphor-icons/react";
import type { InspectorGraph, InspectorNode } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { isImeComposing } from "../workbenchStore";
import "./inspector.css";

const filename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/") + 1) || "./";

function Connections({ incoming, items, select }: {
  incoming?: boolean; items: string[]; select: (path: string) => void;
}) {
  const [page, setPage] = useState(0);
  const count = 4;
  const shown = items.slice(page * count, (page + 1) * count);
  return (
    <section className="inspect-branch" data-incoming={!!incoming}>
      <div className="inspect-caption">
        {incoming ? "Используют" : "Импорты"} <b>{items.length}</b>
      </div>
      <div className="inspect-leaves">
        {!!shown.length && <svg width="28" height={shown.length * 56} aria-hidden="true">
          {shown.map((path, i) => (
            <path key={path} d={incoming
              ? "M0 " + (i * 56 + 28) + " C15 " + (i * 56 + 28) + " 10 " + shown.length * 28 + " 28 " + shown.length * 28
              : "M0 " + shown.length * 28 + " C18 " + shown.length * 28 + " 13 " + (i * 56 + 28) + " 28 " + (i * 56 + 28)}
            />
          ))}
        </svg>}
        {shown.map((path) => (
          <button type="button" className="inspect-leaf" key={path} title={path} onClick={() => select(path)}>
            <strong>{filename(path)}</strong>
            <span>{dirname(path)}</span>
          </button>
        ))}
        {!items.length && <span className="inspect-absent">{incoming ? "Нет ссылок" : "Нет импортов"}</span>}
      </div>
      <div className="inspect-pager" role="group" aria-label={incoming ? "Страницы зависимых файлов" : "Страницы импортов"}>
        {items.length > count && <>
          <button type="button" title="Предыдущая страница" aria-label="Предыдущая страница" disabled={!page} onClick={() => setPage(page - 1)}><ArrowLeft aria-hidden="true" /></button>
          <span aria-live="polite">{page + 1} / {Math.ceil(items.length / count)}</span>
          <button type="button" title="Следующая страница" aria-label="Следующая страница" disabled={(page + 1) * count >= items.length} onClick={() => setPage(page + 1)}><ArrowRight aria-hidden="true" /></button>
        </>}
      </div>
    </section>
  );
}

function indexGraph(graph: InspectorGraph | null) {
  const files = new Map<string, InspectorNode>();
  const incoming = new Map<string, string[]>();
  let total = 0;
  for (const node of graph?.nodes ?? []) {
    files.set(node.path, node);
    for (const path of node.imports) {
      if (!incoming.has(path)) incoming.set(path, []);
      incoming.get(path)!.push(node.path);
      total++;
    }
  }
  const degree = (path: string) => (incoming.get(path)?.length ?? 0) + (files.get(path)?.imports.length ?? 0);
  const paths = [...files.keys()].sort((a, b) => degree(b) - degree(a) || a.localeCompare(b));
  return { files, paths, incoming, degree, total };
}

export function ProjectMap({ onClose }: { onClose: () => void }) {
  const workspace = useWorkbenchState((s) => s.workspace?.path);
  return workspace ? <MapPanel key={workspace} root={workspace} onClose={onClose} /> : null;
}

function MapPanel({ root, onClose }: { root: string; onClose: () => void }) {
  const { openFileInApp, attachFile } = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const [refresh, setRefresh] = useState(0);
  const [graph, setGraph] = useState<InspectorGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [trail, setTrail] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    setLoading(true);
    setError("");
    void bridge.rpc("inspector.graph", { workspacePath: root })
      .then((value) => {
        if (active) {
          const available = new Set(value.nodes.map((node) => node.path));
          setGraph(value);
          setTrail((old) => old.filter((path) => available.has(path)));
        }
      })
      .catch((reason) => { if (active) setError(errorMessage(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [bridge, root, refresh]);

  const { files, paths, incoming, degree, total } = useMemo(() => indexGraph(graph), [graph]);
  const current = files.get(trail.at(-1) ?? paths[0]);
  const search = query.trim().toLowerCase();
  const results = useMemo(() => search ? paths.filter((p) => p.toLowerCase().includes(search)) : paths, [paths, search]);
  const select = (path: string) => {
    if (path !== current?.path) setTrail((prev) => [...prev.slice(-49), path]);
  };
  function open(line?: number) {
    if (!current) return;
    openFileInApp(current.path, line);
    onClose();
  }

  return (
    <div className="inspect">
      <header className="inspect-bar">
        <TreeStructure size={20} />
        <h2>Карта проекта</h2>
        <span className="inspect-status" role="status">{loading ? "Строим карту…" : graph ? "Файлов " + paths.length + " · Связей " + total : null}</span>
        <span className="inspect-spacer" />
        <button type="button" disabled={!trail.length} onClick={() => setTrail(trail.slice(0, -1))} title="Назад по карте">
          <ArrowLeft size={16} /> Назад
        </button>
        <button type="button" title="Обновить карту" aria-label="Обновить карту" disabled={loading} onClick={() => setRefresh(refresh + 1)}><ArrowClockwise size={16} aria-hidden="true" /></button>
      </header>
      {error && <p className="inspect-error" role="alert">{error}</p>}
      {!current && !error && <div className="inspect-empty">
        <TreeStructure size={32} />
        {loading ? "Анализируем импорты…" : "В проекте не найдены исходные файлы"}
        <span>JavaScript, TypeScript, Python, Rust, HTML и CSS</span>
      </div>}
      {current && <div className="inspect-row">
        <aside className="inspect-files">
          <label className="inspect-search"><MagnifyingGlass size={16} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск файла" aria-label="Поиск файла" onKeyDown={(e) => {
                if (e.key === "Enter" && !isImeComposing(e) && results.length) select(results[0]);
              }} />
          </label>
          <div className="inspect-filelist" role="group" aria-label="Файлы проекта">
            {results.map((path) => (
              <button key={path} type="button" title={path} aria-current={current.path === path ? "true" : undefined} onClick={() => select(path)}>
                <FileCode size={16} />
                <span><strong>{filename(path)}</strong><small>{dirname(path)}</small></span>
                <span>{degree(path)}</span>
              </button>
            ))}
            {!results.length && <p className="inspect-hint" role="status">Ничего не найдено</p>}
          </div>
        </aside>
        <div className="inspect-graph">
          <div className="inspect-dots">
            <div className="inspect-network">
              <Connections incoming key={"in" + refresh + current.path} items={incoming.get(current.path) ?? []} select={select} />
              <button className="inspect-hub" type="button" title={"Открыть " + current.path} onClick={() => open()}>
                <FileCode size={23} weight="duotone" />
                <strong>{filename(current.path)}</strong>
                <span>{dirname(current.path)}</span>
              </button>
              <Connections key={"out" + refresh + current.path} items={current.imports} select={select} />
            </div>
          </div>
          <div className="inspect-details">
            <div className="inspect-actions">
              <strong title={current.path}>{current.path}</strong>
              <span className="inspect-spacer" />
              <button type="button" title="Прикрепить файл к чату" onClick={() => { attachFile(current.path); onClose(); }}>
                <Paperclip size={15} /> В чат
              </button>
              <button type="button" className="inspect-primary" onClick={() => open()}><Code size={15} /> Открыть</button>
            </div>
            {!!current.symbols.length && <div className="inspect-symbols">
              {current.symbols.map((s) => <button type="button" key={s.line + ":" + s.name} title={s.name + " · строка " + s.line} onClick={() => open(s.line)}>
                <span>{s.name}</span><small>{s.line}</small>
              </button>)}
            </div>}
            <span className="inspect-hint">
              Локальные связи по статическому анализу
              {graph?.truncated && " · Показана часть проекта"}
              {!!graph?.skipped && " · Не удалось разобрать " + graph.skipped}
            </span>
          </div>
        </div>
      </div>}
    </div>
  );
}
