import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { RpcCall, RpcMethod, RpcParams, RpcResult, RunEvent } from "@ide/protocol";

type CoreConnection = { port: number; token: string };
type PtyEvent = { type: "data"; data: string } | { type: "exit"; code: number | null };

export interface NativePickedFile {
  name: string;
  path: string;
  workspaceRelativePath?: string;
  mimeType: string;
  kind: "text" | "image" | "document" | "file" | "error";
  bytes: number;
  text?: string;
  base64?: string;
  error?: string;
}

export interface FileDropEventPayload {
  kind: "enter" | "over" | "leave" | "drop";
  paths?: string[];
}

export interface Bridge {
  rpc: RpcCall;
  subscribe: (id: string, after: number, onEvent: (event: RunEvent) => void, onClose: () => void) => () => void;
  chooseFolder: () => Promise<string | null>;
  listRecentFolders: () => Promise<string[]>;
  prepareRecentFolder: (path: string) => Promise<string>;
  activateFolder: (path: string) => Promise<void>;
  deactivateFolder: (path: string) => Promise<void>;
  watchFolder: (notify: (path: string) => void) => Promise<() => void>;
  pickAttachments: (workspacePath?: string | null) => Promise<NativePickedFile[]>;
  readDroppedAttachments: (paths: string[], workspacePath?: string | null) => Promise<NativePickedFile[]>;
  watchFileDrop: (handler: (event: FileDropEventPayload) => void) => Promise<() => void>;
  openExternalUrl: (url: string) => Promise<void>;
  openTerminal: (options: {
    cwd?: string;
    program?: string;
    args?: string[];
    cols: number;
    rows: number;
  }, onEvent: (event: PtyEvent) => void) => Promise<string>;
  typeTerminal: (id: string, data: string) => Promise<void>;
  resizeTerminal: (id: string, cols: number, rows: number) => Promise<void>;
  closeTerminal: (id: string) => Promise<void>;
}

// Browser previews never request credentials or probe local service ports.
export const browserOnly = typeof window !== "undefined" && !isTauri();

type Envelope<T> = { result: T; error?: { message: string; code: number } };

/** The native command itself times out after 5 s. Also bound a stalled IPC call.
 * Never replay a decision when its delivery is uncertain. */
async function runControl<M extends RpcMethod>(method: M, params: RpcParams<M>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      invoke<Envelope<RpcResult<M>>>("run_control", { request: { method, params } }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Ядро не ответило вовремя.")), 6_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function connect(): Promise<Bridge> {
  if (!isTauri()) throw new Error("Для запуска моделей откройте настольное приложение Uya.");
  const { port, token } = await invoke<CoreConnection>("get_core_connection");
  let requestId = 0;

  return {
    async rpc<M extends RpcMethod>(method: M, params: RpcParams<M>) {
      let envelope: Envelope<RpcResult<M>>;
      if (method === "runs.respondApproval" || method === "runs.respondInput" || method === "runs.steer"
        || method === "runs.cancel" || method === "runs.get") {
        envelope = await runControl(method, params);
      } else {
        const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
          cache: "no-store",
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error("Локальное ядро не смогло выполнить запрос.");
        envelope = await response.json();
      }
      if (envelope.error) throw Object.assign(new Error(envelope.error.message), { code: envelope.error.code });
      return envelope.result;
    },
    subscribe(id, after, onEvent, onClose) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/stream`);
      socket.onopen = () => socket.send(JSON.stringify({ token, runId: id, after }));
      socket.onmessage = ({ data }) => {
        try {
          onEvent(JSON.parse(String(data)) as RunEvent);
        } catch {
          socket.close();
        }
      };
      socket.onclose = onClose;
      return () => {
        socket.onclose = null;
        socket.onmessage = null;
        socket.close();
      };
    },
    chooseFolder: () => invoke("select_workspace"),
    listRecentFolders: () => invoke<string[]>("list_recent_workspaces").catch(() => []),
    prepareRecentFolder: (path) => invoke<string>("prepare_recent_workspace", { path }),
    activateFolder: (path) => invoke("activate_workspace", { path }),
    deactivateFolder: (path) => invoke("deactivate_workspace", { path }),
    watchFolder: (notify) => listen<string>("workspace-changed", ({ payload }) => notify(payload)),
    pickAttachments: (workspacePath) => invoke<NativePickedFile[]>("select_attachments", { workspacePath: workspacePath ?? null }),
    readDroppedAttachments: (paths, workspacePath) => invoke<NativePickedFile[]>("read_dropped_attachments", {
      paths,
      workspacePath: workspacePath ?? null,
    }),
    watchFileDrop: (handler) => getCurrentWindow().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter") {
        handler({ kind: "enter", paths: payload.paths });
      } else if (payload.type === "over") {
        handler({ kind: "over" });
      } else if (payload.type === "drop") {
        handler({ kind: "drop", paths: payload.paths });
      } else {
        handler({ kind: "leave" });
      }
    }),
    openExternalUrl: (url) => invoke("open_external_url", { url }),
    openTerminal(options, onEvent) {
      const channel = new Channel<PtyEvent>();
      channel.onmessage = onEvent;
      return invoke("pty_open", { ...options, onEvent: channel });
    },
    typeTerminal: (id, data) => invoke("pty_write", { id, data }),
    resizeTerminal: (id, cols, rows) => invoke("pty_resize", { id, cols, rows }),
    closeTerminal: (id) => invoke("pty_close", { id }),
  };
}

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if ((error instanceof Error && error.name === "TimeoutError") || /signal timed out|timeout expired/i.test(message)) {
    return "Ядро не ответило вовремя. Проверьте состояние задачи.";
  }
  if (/^failed to fetch$/i.test(message)) return "Нет связи с локальным ядром Uya.";
  return message || "Не удалось выполнить действие.";
}
