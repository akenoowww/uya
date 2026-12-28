import { posix } from "node:path";
import { inspectorAddress, type InspectorPreview, type InspectorRpc } from "@ide/protocol";
import * as z from "zod";
import { inspectGraph } from "./inspector-graph";
import { fetchLoopback, type LoopbackFetch } from "./loopback-http";
import { nonEmptyNoNull, workspacePath } from "./schema-primitives";
import { readBinary, readText, WorkspaceError } from "./workspace-files";

const filePath = nonEmptyNoNull(4096);
export const inspectorSchemas = {
  "inspector.graph": z.strictObject({ workspacePath }),
  "inspector.preview": z.strictObject({
    workspacePath,
    source: z.union([
      z.strictObject({ file: filePath.refine((v) => /\.html?$/i.test(v)) }),
      z.strictObject({ url: z.string().refine((v) => !!inspectorAddress(v)) }),
    ]),
  }),
};

const maxHtml = 512 * 1024;

function assetPath(file: string, ref: string): string | undefined {
  if (!ref || ref.length > 4096 || /^(?:[a-z]+:|\/\/)/i.test(ref)) return;
  const raw = ref.split(/[?#]/, 1)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return;
  }
  if (/[\\:\0]/.test(decoded)) return;
  const path = posix.normalize(decoded.startsWith("/") ? decoded.slice(1) : posix.join(posix.dirname(file), decoded));
  if (path.startsWith("../") || path.startsWith("/")) return;
  return path;
}

async function localSnapshot(root: string, file: string): Promise<InspectorPreview> {
  if (!/\.html?$/i.test(file)) throw new WorkspaceError("INVALID_INPUT", "Выберите HTML-файл.");
  const { text: html } = await readText(root, file, maxHtml);
  const preview: InspectorPreview = { html, styles: [], images: [], omitted: 0 };
  const refs = new Map<string, "image" | "style">();
  const collect = (value: string | null, kind: "image" | "style") => {
    if (!value || refs.has(value)) return;
    if (refs.size < 32 && value.length <= 4096) refs.set(value, kind);
    else preview.omitted++;
  };
  // Extract references without executing scripts, resolving <base> or requesting remote resources.
  await new HTMLRewriter()
    .on("link[rel~=stylesheet]", { element: (el) => collect(el.getAttribute("href"), "style") })
    .on("img[src]", { element: (el) => collect(el.getAttribute("src"), "image") })
    .transform(new Response(html)).text();
  let remaining = 1024 * 1024;
  for (const [ref, kind] of refs) {
    const path = assetPath(file, ref);
    try {
      if (path && kind === "style" && /\.css$/i.test(path)) {
        const { text } = await readText(root, path, Math.min(remaining, 256 * 1024));
        remaining -= Buffer.byteLength(text);
        preview.styles.push({ href: ref, css: text });
      } else if (path && kind === "image" && /\.(?:jpe?g|png|gif|webp)$/i.test(path)) {
        const image = await readBinary(root, path, Math.min(remaining, 384 * 1024));
        remaining -= image.bytes;
        preview.images.push({ src: ref, data: "data:" + image.mimeType + ";base64," + image.base64 });
      } else preview.omitted++;
    } catch {
      // Missing, inaccessible and oversized assets are optional. Do not reveal paths.
      preview.omitted++;
    }
  }
  return preview;
}

export async function loopbackSnapshot(input: string, request: LoopbackFetch = fetchLoopback): Promise<InspectorPreview> {
  const url = inspectorAddress(input);
  if (!url) throw new WorkspaceError("INVALID_INPUT", "Укажите локальный HTTP-адрес с портом.");
  const target = new URL(url);
  target.hostname = "127.0.0.1";
  let response: Response;
  try {
    response = await request(target.href, {
      method: "GET", headers: { Accept: "text/html" }, signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new WorkspaceError("IO", "Нет ответа. Проверьте порт и запуск локального сервера.");
  }
  if (!response.ok || !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new WorkspaceError("IO", "Сервер не вернул HTML-страницу.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxHtml) throw new WorkspaceError("LIMIT", "Размер страницы превышает 512 КБ.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  // A server-controlled page must never trigger more local HTTP requests or workspace reads.
  return { html: Buffer.concat(chunks).toString("utf8"), styles: [], images: [], omitted: 0 };
}

type Handlers = {
  [K in keyof InspectorRpc]: (params: InspectorRpc[K][0]) => Promise<InspectorRpc[K][1]>;
};

export function createInspectorHandlers(requireRoot: (requested: string) => string): Handlers {
  return {
    "inspector.graph": async ({ workspacePath }) => {
      const result = await inspectGraph(requireRoot(workspacePath));
      requireRoot(workspacePath);
      return result;
    },
    "inspector.preview": async ({ workspacePath, source }) => {
      const root = requireRoot(workspacePath);
      const result = "file" in source ? await localSnapshot(root, source.file) : await loopbackSnapshot(source.url);
      requireRoot(workspacePath);
      return result;
    },
  };
}
