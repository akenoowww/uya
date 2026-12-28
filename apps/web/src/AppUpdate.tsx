import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Group, Loader, Modal, Text } from "@mantine/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { errorMessage } from "./bridge";
import { reviewExit, updateBlocker } from "./exitReview";
import { useTopModal } from "./workbenchContext";
import type { WorkbenchStore } from "./workbenchStore";

const checkInterval = 60 * 60 * 1_000;

interface AppUpdateInfo {
  version: string;
  enabled: boolean;
}

type UpdateNotice =
  | { kind: "checking" | "up-to-date" | "ready" | "installing" | "terminals-open" }
  | { kind: "blocked" | "error"; message: string };

export function useAppUpdate(store: WorkbenchStore, reconnect: () => void) {
  const [app, setApp] = useState<AppUpdateInfo | null>(null);
  const [pendingVersion, setPendingVersion] = useState<string | null>(null);
  const [notice, setNotice] = useState<UpdateNotice | null>(null);
  const preparing = useRef<Promise<string | null> | null>(null);
  const installing = useRef(false);

  const prepare = useCallback(() => {
    if (preparing.current) return preparing.current;
    const request = invoke<string | null>("prepare_app_update")
      .then((version) => {
        setPendingVersion(version);
        return version;
      })
      .finally(() => { preparing.current = null; });
    preparing.current = request;
    return request;
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let current = true;
    void invoke<AppUpdateInfo>("get_app_update_info")
      .then((info) => { if (current) setApp(info); })
      .catch(() => {});
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!app?.enabled || pendingVersion) return;
    const check = () => { void prepare().catch(() => {}); };
    check();
    const timer = window.setInterval(check, checkInterval);
    return () => window.clearInterval(timer);
  }, [app?.enabled, pendingVersion, prepare]);

  const checkForUpdates = useCallback(async () => {
    if (installing.current) return;
    if (pendingVersion) {
      setNotice({ kind: "ready" });
      return;
    }
    setNotice({ kind: "checking" });
    let result: UpdateNotice;
    try {
      result = { kind: await prepare() ? "ready" : "up-to-date" };
    } catch (error) {
      result = { kind: "error", message: errorMessage(error) };
    }
    setNotice((current) => current?.kind === "checking" ? result : current);
  }, [pendingVersion, prepare]);

  async function restart(allowTerminalShutdown = false) {
    if (!pendingVersion || installing.current) return;
    installing.current = true;
    setNotice({ kind: "installing" });
    try {
      const message = updateBlocker(await reviewExit(store));
      if (message) {
        setNotice({ kind: "blocked", message });
        return;
      }
      const result = await invoke<"terminals-open" | null>("install_app_update", {
        version: pendingVersion, allowTerminalShutdown,
      });
      if (result === "terminals-open") setNotice({ kind: "terminals-open" });
    } catch (error) {
      setNotice({ kind: "error", message: errorMessage(error) });
      reconnect();
    } finally {
      installing.current = false;
    }
  }

  return {
    version: app?.version,
    enabled: app?.enabled ?? false,
    pendingVersion,
    installing,
    notice,
    checkForUpdates,
    restart,
    dismiss: () => setNotice(null),
  };
}

export function AppUpdateDialog({ update }: { update: ReturnType<typeof useAppUpdate> }) {
  const { notice, version, pendingVersion, dismiss, restart } = update;
  const kind = notice?.kind;
  const locked = kind === "installing";
  useTopModal(Boolean(kind));

  let message: string | undefined;
  switch (kind) {
    case "checking": message = "Проверка обновлений…"; break;
    case "up-to-date": message = `Установлена актуальная версия Uya ${version}.`; break;
    case "ready": message = `Доступна версия Uya ${pendingVersion} — готова к установке.`; break;
    case "installing": message = "Установка обновления. Uya перезапустится автоматически."; break;
    case "terminals-open": message = "Перезапуск Uya завершит открытые сессии терминала. Продолжить?"; break;
    case "blocked":
    case "error": message = notice?.message; break;
  }

  return (
    <Modal
      opened={Boolean(kind)}
      onClose={() => { if (!locked) dismiss(); }}
      title="Обновления Uya"
      size="sm"
      zIndex={450}
      closeOnClickOutside={!locked}
      closeOnEscape={!locked}
      withCloseButton={!locked}
      closeButtonProps={{ "aria-label": "Закрыть" }}
    >
      <Group gap="xs" align="center" wrap="nowrap" mb="md" role="status">
        {(kind === "checking" || kind === "installing") && <Loader size="xs" />}
        <Text size="sm" c="dimmed">{message}</Text>
      </Group>
      {!locked && (
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" onClick={dismiss} autoFocus={kind === "terminals-open"}>
            {kind === "ready" || kind === "terminals-open" ? "Позже" : "Закрыть"}
          </Button>
          {(kind === "ready" || kind === "terminals-open") && (
            <Button size="xs" color="ink" onClick={() => void restart(kind === "terminals-open")}>
              Перезапустить для обновления
            </Button>
          )}
        </Group>
      )}
    </Modal>
  );
}
