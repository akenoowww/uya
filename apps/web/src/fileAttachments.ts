import { isProtectedWorkspacePath, type FileAttachment, type MediaAttachment, type RunAttachmentSummary, type TextContext } from "@ide/protocol";
import type { NativePickedFile } from "./bridge";

export interface ComposerMediaAttachment extends MediaAttachment {
  id: string;
  previewUrl?: string;
}

export interface ComposerFileAttachment extends FileAttachment {
  id: string;
  bytes: number;
}

export interface ImportedAttachments {
  contextPaths: string[];
  textAttachments: TextContext[];
  mediaAttachments: ComposerMediaAttachment[];
  fileAttachments: ComposerFileAttachment[];
  errors: string[];
}

export const MAX_MEDIA_ATTACHMENTS = 8;
export const MAX_MEDIA_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENTS = 10;
export const MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
export const MAX_FILE_ATTACHMENTS = 20;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const SUPPORTED_IMAGE_MIMES = new Set(Object.values(IMAGE_MIME_BY_EXT));
const PDF_MIME = "application/pdf";

const NATIVE_ERROR_MAP: ReadonlyArray<[RegExp, string]> = [
  [/protected location|protected name/i, "защищённый файл с секретами нельзя прикрепить."],
  [/10 MiB/i, "изображения и PDF ограничены 10 МБ на файл."],
  [/20 MiB/i, "превышен общий лимит медиавложений 20 МБ."],
  [/128 KiB/i, "текстовые файлы вне проекта ограничены 128 КБ."],
  [/256 KiB/i, "текстовые файлы проекта ограничены 256 КБ."],
  [/up to 20 attachments/i, "можно выбрать не более 20 файлов за раз."],
  [/path is not UTF-8/i, "имя или путь файла должны быть в UTF-8."],
  [/Unsupported file type|do not match a supported image or PDF/i, "формат не поддерживается (доступны UTF-8 код/текст, PNG/JPEG/WebP/GIF и PDF)."],
  [/regular local file|symbolic link|directory|special file/i, "можно прикреплять только обычные локальные файлы."],
  [/changed while opening/i, "файл изменился во время чтения — выберите его ещё раз."],
  [/not dropped|gesture|drop event|drop these files/i, "перетащите файл в окно приложения ещё раз."],
  [/Could not (?:access|resolve|open|verify|read)/i, "не удалось прочитать файл."],
];

export function localizeNativeAttachmentError(raw: string | undefined): string {
  if (!raw) return "не удалось прикрепить файл.";
  for (const [pattern, localized] of NATIVE_ERROR_MAP) {
    if (pattern.test(raw)) return localized;
  }
  return raw;
}

export function dedupeAttachmentName(name: string, existing: ReadonlySet<string>): string {
  if (!existing.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} (${index})${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 10 ? kb.toFixed(0) : kb.toFixed(1)} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function sanitizeAttachmentName(raw: string, fallback = "file"): string {
  const leaf = raw.split(/[/\\]/).at(-1)?.trim() ?? "";
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200);
  return cleaned || fallback;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function inferMimeType(name: string, declaredType: string): string {
  const normalized = declaredType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SUPPORTED_IMAGE_MIMES.has(normalized) || normalized === PDF_MIME) {
    return normalized;
  }
  const ext = extensionOf(name);
  if (ext in IMAGE_MIME_BY_EXT) return IMAGE_MIME_BY_EXT[ext];
  if (ext === ".pdf") return PDF_MIME;
  return normalized || "text/plain";
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function makeAttachmentId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function timestampedScreenshotName(mimeType: string): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const ext = mimeType === "image/jpeg"
    ? "jpg"
    : mimeType === "image/webp"
      ? "webp"
      : mimeType === "image/gif"
        ? "gif"
        : "png";
  return `screenshot-${hh}-${mm}-${ss}.${ext}`;
}

export async function importBrowserFiles(
  files: readonly File[],
  options?: {
    fromClipboard?: boolean;
    existingMediaCount?: number;
    existingMediaBytes?: number;
  },
): Promise<ImportedAttachments> {
  const contextPaths: string[] = [];
  const textAttachments: TextContext[] = [];
  const mediaAttachments: ComposerMediaAttachment[] = [];
  const errors: string[] = [];
  let mediaCount = options?.existingMediaCount ?? 0;
  let totalMediaBytes = options?.existingMediaBytes ?? 0;

  for (const file of files) {
    const inferredMime = inferMimeType(file.name, file.type);
    const isGenericClipboardImage = Boolean(
      options?.fromClipboard
      && SUPPORTED_IMAGE_MIMES.has(inferredMime)
      && (!file.name || /^image\.(png|jpe?g|webp|gif)$/i.test(file.name)),
    );
    const name = isGenericClipboardImage
      ? timestampedScreenshotName(inferredMime)
      : sanitizeAttachmentName(file.name, inferredMime === PDF_MIME ? "document.pdf" : "attachment.txt");

    const pathParts = (file.webkitRelativePath || file.name).split(/[/\\]/u);
    if (isProtectedWorkspacePath(pathParts, "file") || isProtectedWorkspacePath([name], "file")) {
      errors.push(`${name}: защищённый файл с секретами нельзя прикрепить.`);
      continue;
    }

    if (SUPPORTED_IMAGE_MIMES.has(inferredMime) || inferredMime === PDF_MIME) {
      if (file.size === 0) {
        errors.push(`${name}: файл пустой.`);
        continue;
      }
      if (file.size <= MAX_MEDIA_FILE_BYTES && mediaCount < MAX_MEDIA_ATTACHMENTS && totalMediaBytes + file.size <= MAX_TOTAL_MEDIA_BYTES) {
        try {
          const buffer = await file.arrayBuffer();
          if (buffer.byteLength <= MAX_MEDIA_FILE_BYTES && totalMediaBytes + buffer.byteLength <= MAX_TOTAL_MEDIA_BYTES) {
            const base64 = arrayBufferToBase64(buffer);
            const kind = inferredMime === PDF_MIME ? "document" : "image";
            mediaAttachments.push({
              id: makeAttachmentId(),
              name,
              mimeType: inferredMime,
              base64,
              bytes: buffer.byteLength,
              kind,
              previewUrl: kind === "image" ? `data:${inferredMime};base64,${base64}` : undefined,
            });
            mediaCount += 1;
            totalMediaBytes += buffer.byteLength;
            continue;
          }
        } catch {
          errors.push(`${name}: не удалось прочитать файл.`);
          continue;
        }
      }
      errors.push(`${name}: для медиа свыше лимита выберите файл через «Прикрепить файл» в настольном приложении.`);
      continue;
    }

    if (file.size <= MAX_TEXT_ATTACHMENT_BYTES) {
      try {
        const buffer = await file.arrayBuffer();
        const text = utf8Decoder.decode(buffer);
        if (!text.includes("\0")) {
          textAttachments.push({ path: name, text });
          continue;
        }
      } catch {
        // Binary data requires a path from the native picker.
      }
    }

    errors.push(`${name}: для бинарного файла или текста свыше 128 КБ выберите файл через «Прикрепить файл» в настольном приложении.`);
  }

  return { contextPaths, textAttachments, mediaAttachments, fileAttachments: [], errors };
}

export function workspaceAttachmentPath(item: RunAttachmentSummary): string | undefined {
  if (item.kind !== "file" || !item.path || item.path.includes("\\") || /^[a-z]:/iu.test(item.path)) {
    return undefined;
  }
  const parts = item.path.split("/");
  return parts.some((part) => !part || part === "." || part === "..") ? undefined : item.path;
}

export function convertNativePickedFiles(items: readonly NativePickedFile[]): ImportedAttachments {
  const contextPaths: string[] = [];
  const textAttachments: TextContext[] = [];
  const mediaAttachments: ComposerMediaAttachment[] = [];
  const fileAttachments: ComposerFileAttachment[] = [];
  const errors: string[] = [];

  for (const item of items) {
    const name = sanitizeAttachmentName(item.name || item.path, "file");
    if (item.error || item.kind === "error") {
      errors.push(`${name}: ${localizeNativeAttachmentError(item.error)}`);
      continue;
    }
    if (item.kind === "image" || item.kind === "document") {
      if (!item.base64) {
        fileAttachments.push({
          id: makeAttachmentId(),
          name,
          path: item.path,
          bytes: item.bytes,
          mimeType: item.mimeType,
        });
        continue;
      }
      mediaAttachments.push({
        id: makeAttachmentId(),
        name,
        mimeType: item.mimeType,
        base64: item.base64,
        bytes: item.bytes,
        kind: item.kind,
        previewUrl: item.kind === "image" ? `data:${item.mimeType};base64,${item.base64}` : undefined,
      });
      continue;
    }
    if (item.kind === "file") {
      fileAttachments.push({
        id: makeAttachmentId(),
        name,
        path: item.path,
        bytes: item.bytes,
        mimeType: item.mimeType,
      });
      continue;
    }
    if (item.workspaceRelativePath) {
      contextPaths.push(item.workspaceRelativePath);
      continue;
    }
    if (typeof item.text === "string") {
      textAttachments.push({ path: name, text: item.text });
    } else {
      fileAttachments.push({
        id: makeAttachmentId(),
        name,
        path: item.path,
        bytes: item.bytes,
        mimeType: item.mimeType,
      });
    }
  }

  return { contextPaths, textAttachments, mediaAttachments, fileAttachments, errors };
}

export function clipUtf8Text(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(text);
  if (encoded.byteLength <= maxBytes) return { text, truncated: false };
  const suffix = "\n\n[…обрезано по лимиту вложения 128 КБ…]";
  const suffixBytes = encoder.encode(suffix).byteLength;
  const target = Math.max(0, maxBytes - suffixBytes);
  let end = target;
  // Walk back to UTF-8 lead byte boundary.
  while (end > 0 && (encoded[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  const clipped = new TextDecoder("utf-8").decode(encoded.subarray(0, end));
  return { text: clipped + suffix, truncated: true };
}
