import { useEffect, useRef, useState } from "react";
import { Checkbox } from "@mantine/core";
import { ArrowClockwise, ArrowSquareOut, Browser, Code, CursorClick, Desktop, DeviceMobile, Paperclip, X } from "@phosphor-icons/react";
import { inspectorAddress, type InspectorPreview, type InspectorSource } from "@ide/protocol";
import { errorMessage } from "../bridge";
import { MAX_MEDIA_ATTACHMENTS, MAX_TEXT_ATTACHMENTS, MAX_TOTAL_MEDIA_BYTES } from "../fileAttachments";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { isImeComposing } from "../workbenchStore";
import { mountPreview, type ElementSnapshot } from "./previewDocument";
import "./inspector.css";

export function LivePreview({ onClose }: { onClose: () => void }) {
  const root = useWorkbenchState((s) => s.workspace?.path);
  return root ? <PreviewPanel key={root} root={root} onClose={onClose} /> : null;
}

function PreviewPanel({ root, onClose }: { root: string; onClose: () => void }) {
  const { openExternalUrl, openFileInApp, attachBrowserFiles, store } = useWorkbench();
  const bridge = useWorkbenchState((s) => s.bridge);
  const refreshKey = useWorkbenchState((s) => s.refreshKey);
  const [files, setFiles] = useState<string[] | null>(null);
  const [file, setFile] = useState("");
  const [mode, setMode] = useState<"file" | "url">("file");
  const [address, setAddress] = useState("http://localhost:5173/");
  const [requested, setRequested] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<InspectorPreview | null>(null);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [mobile, setMobile] = useState(false);
  const [auto, setAuto] = useState(true);
  const [empty, setEmpty] = useState(false);
  const [picked, setPicked] = useState<ElementSnapshot | null>(null);
  const [png, setPng] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const url = inspectorAddress(address.trim());
  const selected = files?.includes(file) ? file : files?.[0] || "";
  const isFile = mode === "file";
  const source = isFile ? selected : requested === url ? requested : "";
  useEffect(() => {
    if (!bridge || !isFile) return;
    let active = true;
    setListError("");
    void bridge.rpc("workspace.files", { workspacePath: root, query: ".htm", limit: 100 })
      .then((paths) => { if (active) setFiles(paths.filter((p) => /\.html?$/i.test(p))); })
      .catch((e) => { if (active) setListError(errorMessage(e)); });
    return () => { active = false; };
  }, [bridge, root, refreshKey, isFile, refresh]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let previous = "";
    setError("");
    setPreview(null);
    setPicked(null);
    if (!bridge || !source) return;
    const target: InspectorSource = isFile ? { file: source } : { url: source };
    const load = async () => {
      if (!active) return;
      try {
        if (!previous || document.visibilityState !== "hidden") {
          const result = await bridge.rpc("inspector.preview", { workspacePath: root, source: target });
          if (!active) return;
          setError("");
          const fingerprint = JSON.stringify(result);
          if (previous !== fingerprint) {
            previous = fingerprint;
            setPreview(result);
            setPicked(null);
          }
        }
      } catch (reason) {
        if (active) {
          previous = "";
          setError(errorMessage(reason));
          setPreview(null);
          setPicked(null);
        }
      } finally {
        if (active && isFile && auto) timer = window.setTimeout(load, 2500);
      }
    };
    void load();
    return () => { active = false; window.clearTimeout(timer); };
  }, [bridge, root, isFile, source, auto, refresh]);

  const issue = (isFile && listError) || error;
  const visiblePreview = source && !issue ? preview : null;
  useEffect(() => {
    const parent = container.current;
    if (!parent || !visiblePreview) return;
    let width = -1;
    function draw() {
      if (!parent || !visiblePreview || width === parent.clientWidth) return;
      width = parent.clientWidth;
      const host = document.createElement("div");
      host.className = "inspect-host";
      parent.replaceChildren(host);
      setPicked(null);
      setAttachError("");
      try {
        setEmpty(!mountPreview(host, visiblePreview, (el) => { setPicked(el); setAttachError(""); }));
      } catch {
        setError("Не удалось отобразить страницу. Проверьте разметку HTML.");
      }
    }
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(parent);
    return () => { observer.disconnect(); parent.replaceChildren(); };
  }, [visiblePreview]);

  async function attach() {
    if (!picked || attaching || !source) return;
    setAttaching(true);
    setAttachError("");
    try {
      const context = [
        "Элемент страницы из предпросмотра Uya. Разметка очищена, скрипты не выполнялись.",
        isFile ? source : source.split(/[?#]/, 1)[0],
        picked.selector, picked.size, "", picked.html, "", picked.styles,
      ].join("\n");
      const files = [new File([context], "element.txt", { type: "text/plain" })];
      if (png) {
        try { files.push(await picked.screenshot()); }
        catch {
          setPng(false);
          setAttachError("Снимок недоступен. Можно прикрепить разметку и стили без него.");
          return;
        }
      }
      const draft = store.getState();
      if (draft.workspace?.path !== root || !container.current) return;
      if (draft.attachments.length >= MAX_TEXT_ATTACHMENTS) {
        setAttachError("Достигнут лимит текстовых вложений. Удалите одно из них в чате.");
        return;
      }
      if (png && (draft.mediaAttachments.length >= MAX_MEDIA_ATTACHMENTS
        || draft.mediaAttachments.reduce((total, item) => total + item.bytes, files[1].size) > MAX_TOTAL_MEDIA_BYTES)) {
        setAttachError("Не хватает места для снимка. Можно приложить только разметку и стили.");
        setPng(false);
        return;
      }
      await attachBrowserFiles(files);
      if (!store.getState().error) onClose();
      else setAttachError(store.getState().error);
    } catch {
      setAttachError("Не удалось добавить элемент к сообщению. Попробуйте ещё раз.");
    } finally {
      setAttaching(false);
    }
  }

  return (
    <div className="inspect">
      <header className="inspect-bar">
        <Browser size={20} />
        <h2>Предпросмотр</h2>
        <div className="inspect-segment" role="group" aria-label="Источник предпросмотра">
          <button type="button" aria-pressed={isFile} onClick={() => setMode("file")}>Файл</button>
          <button type="button" aria-pressed={!isFile} onClick={() => setMode("url")}>Сервер</button>
        </div>
        <span className="inspect-spacer" />
        {isFile && <Checkbox size="xs" className="inspect-check" label="Автообновление" checked={auto} onChange={(e) => setAuto(e.currentTarget.checked)} />}
        <div className="inspect-segment" role="group" aria-label="Ширина предпросмотра">
          <button type="button" title="На всю ширину" aria-label="На всю ширину" aria-pressed={!mobile} onClick={() => setMobile(false)}><Desktop size={17} aria-hidden="true" /></button>
          <button type="button" title="Телефон · до 390 px" aria-label="Телефон (до 390 px)" aria-pressed={mobile} onClick={() => setMobile(true)}><DeviceMobile size={17} aria-hidden="true" /></button>
        </div>
      </header>
      <form className="inspect-actions inspect-source" onKeyDown={(e) => {
        if (e.key === "Enter" && isImeComposing(e)) e.preventDefault();
      }} onSubmit={(e) => {
        e.preventDefault();
        if (!isFile && url) setRequested(url);
        setRefresh(refresh + 1);
      }}>
        {isFile ? <>
          <select value={selected} disabled={!files?.length} onChange={(e) => setFile(e.target.value)} aria-label="Выбор HTML-файла">
            {!files?.length && <option value="">{files ? "HTML-файлов нет" : "Поиск файлов…"}</option>}
            {files?.map((path) => <option key={path} value={path}>{path}</option>)}
          </select>
          <button type="submit" title="Обновить список и предпросмотр" aria-label="Обновить список и предпросмотр"><ArrowClockwise size={16} aria-hidden="true" /></button>
          <button type="button" disabled={!selected} onClick={() => { openFileInApp(selected); onClose(); }}>
            <Code size={16} /> Открыть код
          </button>
        </> : <>
          <input aria-label="Локальный адрес" value={address} onChange={(e) => { setAddress(e.target.value); setRequested(""); }} maxLength={2048} placeholder="http://localhost:5173/" />
          <button type="submit" disabled={!url}><ArrowClockwise size={15} /> Снимок HTML</button>
          <button type="button" disabled={!url} className="inspect-primary" onClick={() => { if (url) void openExternalUrl(url); }}>
            <ArrowSquareOut size={16} /> В браузере
          </button>
        </>}
      </form>
      <div className="inspect-row">
        <div className="inspect-stage inspect-dots">
          {issue ? <div className="inspect-empty">
            <p role="alert" className="inspect-error">{issue}</p>
            <button type="button" onClick={() => setRefresh((value) => value + 1)}><ArrowClockwise size={16} />Повторить</button>
          </div> : visiblePreview ? <>
            <div className="inspect-screen" ref={container} data-mobile={mobile} data-empty={empty} />
            {empty && <div className="inspect-empty inspect-over">
              <Code size={27} />
              В HTML нет видимого содержимого
              <span>Для приложения с JavaScript запустите локальный сервер и откройте страницу в браузере.</span>
              {isFile && <button type="button" onClick={() => setMode("url")}>Указать сервер</button>}
            </div>}
          </> : <div className="inspect-empty">
            <Browser size={32} />
            {source || (isFile && !files) ? "Загрузка…" : isFile ? "В проекте нет HTML-файлов" : "Локальный сервер"}
            {!source && !isFile && <span>{url
              ? "Откройте сайт с JavaScript в системном браузере или загрузите HTML для выбора элемента."
              : "Укажите localhost или 127.0.0.1 с номером порта от 1024 до 65535."}</span>}
            {isFile && !files?.length && files && <button type="button" onClick={() => setMode("url")}>Указать сервер</button>}
          </div>}
        </div>
        {visiblePreview && !picked && <aside className="inspect-element">
          <div className="inspect-actions"><CursorClick size={16} /><strong>Инспектор</strong></div>
          {empty ? <p className="inspect-hint">Инспектор доступен для страниц с видимыми элементами HTML.</p> : <>
            <p className="inspect-hint">Выберите элемент мышью или клавишами ↑ ↓ и Enter, чтобы увидеть разметку, размеры и стили.</p>
            <p className="inspect-hint">Выбранный фрагмент можно приложить к сообщению вместе со снимком.</p>
          </>}
        </aside>}
        {visiblePreview && picked && <aside className="inspect-element">
          <div className="inspect-actions">
            <CursorClick size={16} /><strong>Элемент</strong>
            <span className="inspect-spacer" />
            <button type="button" title="Снять выделение" aria-label="Снять выделение" onClick={() => setPicked(null)}><X size={15} aria-hidden="true" /></button>
          </div>
          <div className="inspect-element-text">
            <code>{picked.selector}</code>
            <span>{picked.size} px</span>
            <pre>{picked.html}</pre>
            <pre>{picked.styles}</pre>
          </div>
          {attachError && <p className="inspect-error" role="alert">{attachError}</p>}
          <Checkbox size="xs" className="inspect-check" label="Добавить снимок PNG" checked={png} onChange={(e) => setPng(e.currentTarget.checked)} />
          <button type="button" disabled={attaching} className="inspect-primary" onClick={() => void attach()}>
            <Paperclip size={16} /> {attaching ? "Прикрепляем…" : "Вложить в чат"}
          </button>
        </aside>}
      </div>
      <footer className="inspect-foot">
        {visiblePreview && !empty && <><CursorClick size={15} />{picked ? "Элемент выбран" : "Выберите элемент на странице"}</>}
        <span className="inspect-spacer" />
        <span>{isFile ? "HTML и локальные стили" : "HTML и встроенные стили"} · без JS</span>
        {!!visiblePreview?.omitted && <span>Пропущено ресурсов {visiblePreview.omitted}</span>}
      </footer>
    </div>
  );
}
