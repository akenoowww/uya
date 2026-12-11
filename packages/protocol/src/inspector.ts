export interface InspectorNode {
  path: string;
  imports: string[];
  symbols: { name: string; line: number }[];
}

export interface InspectorGraph {
  nodes: InspectorNode[];
  skipped: number;
  truncated: boolean;
}

export interface InspectorPreview {
  html: string;
  styles: { href: string; css: string }[];
  images: { src: string; data: string }[];
  omitted: number;
}

export type InspectorSource = { file: string } | { url: string };

export interface InspectorRpc {
  "inspector.graph": [{ workspacePath: string }, InspectorGraph];
  "inspector.preview": [{ workspacePath: string; source: InspectorSource }, InspectorPreview];
}

// Accept only explicit local development addresses, including for the external browser.
// Keep this usable in the protocol's DOM-free TypeScript build.
export function inspectorAddress(input: string): string | undefined {
  const match = /^(?:http:\/\/)?(localhost|127\.0\.0\.1):([1-9]\d{3,4})([/?#][^\s\\\u0000-\u001f\u007f]*)?$/i.exec(input);
  if (!match || input.length > 2048 || Number(match[2]) < 1024 || Number(match[2]) > 65535) return;
  return "http://" + match[1].toLowerCase() + ":" + match[2] + (match[3] || "/");
}
