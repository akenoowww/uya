import { describe, expect, test } from "bun:test";
import {
  clipUtf8Text,
  convertNativePickedFiles,
  formatBytesCompact,
  importBrowserFiles,
  MAX_MEDIA_FILE_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  sanitizeAttachmentName,
  workspaceAttachmentPath,
} from "./fileAttachments";

describe("fileAttachments", () => {
  test("imports images, PDFs, and UTF-8 text files from browser File objects", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
    const tsFile = new File(["export const x = 42;\n"], "math.ts", { type: "text/typescript" });
    const imgFile = new File([pngBytes], "diagram.png", { type: "image/png" });
    const pdfFile = new File([pdfBytes], "spec.pdf", { type: "application/pdf" });

    const imported = await importBrowserFiles([tsFile, imgFile, pdfFile]);
    expect(imported.errors).toEqual([]);
    expect(imported.textAttachments).toEqual([{ path: "math.ts", text: "export const x = 42;\n" }]);
    expect(imported.mediaAttachments).toHaveLength(2);
    expect(imported.mediaAttachments[0]?.kind).toBe("image");
    expect(imported.mediaAttachments[0]?.name).toBe("diagram.png");
    expect(imported.mediaAttachments[0]?.previewUrl).toStartWith("data:image/png;base64,");
    expect(imported.mediaAttachments[1]?.kind).toBe("document");
    expect(imported.mediaAttachments[1]?.name).toBe("spec.pdf");
    expect(imported.mediaAttachments[1]?.previewUrl).toBeUndefined();
  });

  test("assigns a timestamped filename to generic clipboard screenshots", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pasted = new File([pngBytes], "image.png", { type: "image/png" });
    const imported = await importBrowserFiles([pasted], { fromClipboard: true });
    expect(imported.errors).toEqual([]);
    expect(imported.mediaAttachments).toHaveLength(1);
    expect(imported.mediaAttachments[0]?.name).toMatch(/^screenshot-\d{2}-\d{2}-\d{2}\.png$/);
  });

  test("enforces the workspace name policy before reading browser files and allows public templates", async () => {
    const privateNames = ["service.envrc", "server.pem", "id_ed25519", "model.json", "private-api.json"];
    const privateFiles = privateNames.map((name) => ({
      name, type: "text/plain", size: 1, arrayBuffer: () => { throw new Error("unexpected read"); },
    } as unknown as File));
    const protectedFolderFile = {
      ...privateFiles[0], name: "notes.txt", webkitRelativePath: "sample/var/ai/notes.txt",
    } as File;
    const publicNames = [".env.example", "models.example.json", "credentials.ts"];
    const publicFiles = publicNames.map((name) => new File(["example"], name));
    const imported = await importBrowserFiles([...privateFiles, protectedFolderFile, ...publicFiles]);
    expect(imported.errors).toHaveLength(privateNames.length + 1);
    expect(imported.errors.every((message) => message.includes("защищённый файл"))).toBe(true);
    expect(imported.textAttachments.map((item) => item.path)).toEqual(publicNames);
  });

  test("does not substitute a workspace filename for browser files that need the native picker", async () => {
    const zipFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])], "frontend-kit.zip", { type: "application/zip" });
    const hugeText = new File(["a".repeat(MAX_TEXT_ATTACHMENT_BYTES + 100)], "big.log", { type: "text/plain" });
    const emptyPng = new File([], "empty.png", { type: "image/png" });
    const hugePng = {
      name: "huge.png",
      type: "image/png",
      size: MAX_MEDIA_FILE_BYTES + 1,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as File;

    const imported = await importBrowserFiles([zipFile, hugeText, emptyPng, hugePng]);
    expect(imported.textAttachments).toEqual([]);
    expect(imported.mediaAttachments).toEqual([]);
    expect(imported.fileAttachments).toEqual([]);
    expect(imported.errors).toHaveLength(4);
    expect(imported.errors[0]).toContain("Прикрепить файл");
  });

  test("only restores genuine project-relative files from history", () => {
    const pathFor = (path: string) => workspaceAttachmentPath({ kind: "file", name: "sample", path });
    expect(pathFor("src/example.ts")).toBe("src/example.ts");
    for (const path of ["/tmp/example.ts", "C:\\example.ts", "\\\\server\\example.ts", "../example.ts"]) {
      expect(pathFor(path)).toBeUndefined();
    }
    expect(workspaceAttachmentPath({ kind: "context", name: "example.ts" })).toBeUndefined();
  });

  test("converts native Tauri picked files including generic archives into contextPaths, textAttachments, mediaAttachments, fileAttachments, and errors", () => {
    const converted = convertNativePickedFiles([
      {
        name: "App.tsx",
        path: "/repo/src/App.tsx",
        workspaceRelativePath: "src/App.tsx",
        mimeType: "text/plain",
        kind: "text",
        bytes: 120,
        text: "export default function App() {}",
      },
      {
        name: "notes.md",
        path: "/tmp/notes.md",
        mimeType: "text/plain",
        kind: "text",
        bytes: 12,
        text: "# Hello",
      },
      {
        name: "ui.png",
        path: "/tmp/ui.png",
        mimeType: "image/png",
        kind: "image",
        bytes: 4,
        base64: "iVBORw==",
      },
      {
        name: "frontend-kit.zip",
        path: "/Users/test/Downloads/frontend-kit.zip",
        mimeType: "application/zip",
        kind: "file",
        bytes: 4_200_000,
      },
      {
        name: "secret.key",
        path: "/tmp/secret.key",
        mimeType: "application/octet-stream",
        kind: "error",
        bytes: 0,
        error: "This file is in a protected location or has a protected name.",
      },
    ]);

    expect(converted.contextPaths).toEqual(["src/App.tsx"]);
    expect(converted.textAttachments).toEqual([{ path: "notes.md", text: "# Hello" }]);
    expect(converted.mediaAttachments).toHaveLength(1);
    expect(converted.mediaAttachments[0]?.previewUrl).toBe("data:image/png;base64,iVBORw==");
    expect(converted.fileAttachments).toHaveLength(1);
    expect(converted.fileAttachments[0]?.name).toBe("frontend-kit.zip");
    expect(converted.fileAttachments[0]?.path).toBe("/Users/test/Downloads/frontend-kit.zip");
    expect(converted.errors).toEqual(["secret.key: защищённый файл с секретами нельзя прикрепить."]);
  });

  test("clips UTF-8 text cleanly without breaking multibyte characters", () => {
    const repeated = "Привет мир! 🚀 ".repeat(100);
    const clipped = clipUtf8Text(repeated, 256);
    expect(clipped.truncated).toBe(true);
    expect(new TextEncoder().encode(clipped.text).byteLength).toBeLessThanOrEqual(256);
    expect(clipped.text).not.toContain("\uFFFD");
  });

  test("formats byte sizes and sanitizes filenames", () => {
    expect(formatBytesCompact(512)).toBe("512 Б");
    expect(formatBytesCompact(2048)).toBe("2.0 КБ");
    expect(formatBytesCompact(2.5 * 1024 * 1024)).toBe("2.5 МБ");
    expect(sanitizeAttachmentName("/etc/foo/bar\u0000baz.txt")).toBe("barbaz.txt");
    expect(sanitizeAttachmentName("", "fallback.txt")).toBe("fallback.txt");
  });
});
