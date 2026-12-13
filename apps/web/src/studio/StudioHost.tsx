import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Button, Loader, Modal, Tooltip } from "@mantine/core";
import { ArrowLeft, Bell, FolderOpen, X } from "@phosphor-icons/react";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { studioSections, StudioIcon, type StudioPage } from "./navigation";
import { getPreferences, useAgentFeed, useResumeSession, type StudioAlert } from "./runtime";
import "./studio.css";

const pages = {
  tasks: lazy(() => import("./TaskBoard").then((m) => ({ default: m.TaskBoard }))),
  map: lazy(() => import("./ProjectMap").then((m) => ({ default: m.ProjectMap }))),
  preview: lazy(() => import("./LivePreview").then((m) => ({ default: m.LivePreview }))),
  github: lazy(() => import("./GitHub").then((m) => ({ default: m.GitHub }))),
  extensions: lazy(() => import("./Extensions").then((m) => ({ default: m.Extensions }))),
  diagnostics: lazy(() => import("./Diagnostics").then((m) => ({ default: m.Diagnostics }))),
};
const ProjectMemory = lazy(() => import("./ProjectMemory").then((m) => ({ default: m.ProjectMemory })));
const Activity = lazy(() => import("./Activity").then((m) => ({ default: m.Activity })));
const Settings = lazy(() => import("./Preferences").then((m) => ({ default: m.Settings })));

export function StudioHost() {
  const { openStudio, closeStudio, pickProject } = useWorkbench();
  const page = useWorkbenchState((state) => state.studioPage);
  const workspace = useWorkbenchState((state) => state.workspace);
  const connected = useWorkbenchState((state) => Boolean(state.bridge));
  const [prefs, setPrefs] = useState(getPreferences);
  const [toast, setToast] = useState<StudioAlert>();
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<StudioPage | null>();
  useResumeSession(prefs.restore);

  const openActivity = useRef(() => navigate("activity"));
  useEffect(() => { openActivity.current = () => navigate("activity"); });
  const notify = useCallback((alert: StudioAlert) => {
    if (!document.hasFocus() && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        const native = new Notification("Uya", { body: alert.message, tag: alert.key });
        native.onclick = () => { window.focus(); openActivity.current(); native.close(); };
        native.onerror = () => setToast(alert);
        return;
      } catch { /* Some desktop webviews expose a partial Notification API. */ }
    }
    setToast(alert);
  }, []);
  const feed = useAgentFeed(page === "activity" || prefs.alerts, prefs.alerts, notify);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => { setDirty(false); setLeaving(undefined); setToast(undefined); }, [workspace?.path]);

  function navigate(next: StudioPage | null, confirmed = false) {
    if (page === next) return;
    if (dirty && !confirmed) { setLeaving(next); return; }
    setLeaving(undefined);
    setDirty(false);
    if (next) openStudio(next);
    else closeStudio();
  }

  const section = studioSections.find((item) => item.id === page);
  const View = page && page in pages ? pages[page as keyof typeof pages] : null;
  const pending = feed.rows?.reduce((sum, row) => sum + row.approvals.length + (row.inputs?.length ?? 0), 0) ?? 0;
  return <>
    {toast && <aside role="status" className="uya-studio-toast">
      <button type="button" onClick={() => { setToast(undefined); navigate("activity"); }}><Bell size={17} />{toast.message}</button>
      <button type="button" aria-label="Скрыть" onClick={() => setToast(undefined)}><X /></button>
    </aside>}
    {page && <Modal.Root opened onClose={() => navigate(null)} centered size="min(1500px, 96vw)" padding={0}
      yOffset="3dvh" xOffset="2vw" radius="lg" closeOnClickOutside={false}>
      <Modal.Overlay backgroundOpacity={0.42} blur={3} />
      <Modal.Content aria-label="Студия Uya" className="uya-studio-modal">
        <div className="uya-studio">
          <nav className="uya-studio-nav" aria-label="Разделы студии">
            <header><StudioIcon size={23} weight="duotone" /><strong>Студия</strong></header>
            {workspace ? <div className="uya-studio-root" title={workspace.path}>
              <FolderOpen size={15} /><span>{workspace.name}</span>
            </div> : <button type="button" onClick={() => void pickProject()} disabled={!connected} aria-label="Открыть папку" title="Открыть папку">
              <FolderOpen size={17} /><span>Открыть папку</span>
            </button>}
            <div className="uya-studio-links">
              {studioSections.map(({ id, label, icon: Icon, project }, i) => (
                <Tooltip key={id} label={project && !workspace ? label + " · Сначала откройте папку"
                  : id === "activity" && pending ? "Активность · Ждут ответа " + pending : label} position="right" openDelay={350}>
                  <button type="button" onClick={() => navigate(id)} aria-label={label}
                    aria-description={id === "activity" && pending ? "Ждут ответа " + pending : undefined}
                    disabled={project && !workspace} aria-current={page === id ? "page" : undefined}
                    data-group={i === 0 ? "Работа" : i === 3 ? "Проект" : i === 6 ? "Инструменты" : undefined}>
                    <Icon size={18} weight={page === id ? "duotone" : "regular"} /><span>{label}</span>
                    {id === "activity" && pending > 0 && <b>{pending}</b>}
                  </button>
                </Tooltip>
              ))}
            </div>
            <button type="button" className="uya-studio-back" aria-label="Закрыть студию" title="В рабочую область (Esc)" onClick={() => navigate(null)}>
              <ArrowLeft size={17} /><span>В рабочую область</span>
            </button>
          </nav>
          <main className="uya-studio-content" key={workspace?.path ?? ""} aria-label={section?.label}>
            <Suspense fallback={<div className="uya-studio-center" role="status"><Loader size="sm" />Загрузка раздела…</div>}>
              {page === "preferences" ? <Settings prefs={prefs} onChange={setPrefs} />
                : !connected && page !== "diagnostics" && page !== "extensions"
                  ? <div className="uya-studio-center">Нет соединения с локальным ядром Uya</div>
                : section?.project && !workspace ? <div className="uya-studio-center"><Button onClick={() => void pickProject()}>Открыть папку</Button></div>
                : page === "memory" ? <ProjectMemory onDirty={setDirty} />
                : page === "activity" ? <Activity feed={feed} />
                : View && <View onClose={closeStudio} onDirty={setDirty} />}
            </Suspense>
          </main>
        </div>
      </Modal.Content>
    </Modal.Root>}
    <Modal opened={leaving !== undefined} onClose={() => setLeaving(undefined)} centered title="Отменить несохранённые правки?" size="sm">
      <div className="uya-studio-actions">
        <Button variant="default" onClick={() => setLeaving(undefined)}>Вернуться</Button>
        <Button color="red" onClick={() => navigate(leaving ?? null, true)}>Не сохранять</Button>
      </div>
    </Modal>
  </>;
}
