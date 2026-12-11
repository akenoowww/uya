import { posix } from "node:path";
import type { InspectorGraph, InspectorNode } from "@ide/protocol";
import { listWorkspaceFiles, readText } from "./workspace-files";

const sourceFile = /\.(?:[cm]?[jt]sx?|css|html?|py|rs)$/i;
const script = /\.[cm]?[jt]sx?$/i;
const extensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".css", ".py", ".rs"];
const maxNodes = 350;
const maxEdges = 4000;

function scan(text: string, path: string, parser: Bun.Transpiler) {
  const symbols: InspectorNode["symbols"] = [];
  const imports = new Set<string>();
  const isJs = script.test(path);
  if (isJs) {
    for (const item of parser.scanImports(text)) {
      if (item.path.length <= 512) imports.add(item.path);
      if (imports.size >= 128) break;
    }
  } else if (/\.css$/i.test(path)) {
    for (const match of text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']{1,512})["']/gi)) imports.add(match[1]);
  } else if (/\.html?$/i.test(path)) {
    for (const match of text.matchAll(/<(?:script|link)\s[^<>]*?\b(?:src|href)\s*=\s*["']([^"']{1,512})["']/gi)) imports.add(match[1]);
  }
  const python = path.endsWith(".py");
  const rust = path.endsWith(".rs");
  if (isJs || python || rust) {
    let line = 0;
    for (const raw of text.split("\n")) {
      line++;
      const head = raw.slice(0, 512);
      const name = isJs
        ? /^export\s+(?:default\s+)?(?:async\s+)?(?:class|function|interface|type|const|let|enum)\s+([\w$]+)/.exec(head)?.[1]
        : python ? /^(?:async\s+)?(?:def|class)\s+(\w+)/.exec(head)?.[1]
          : /^(?:pub(?:\(crate\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|mod)\s+(\w+)/.exec(head)?.[1];
      if (name && symbols.length < 40) symbols.push({ name: name.slice(0, 96), line });
      if (imports.size >= 128 || isJs) {
        if (symbols.length >= 40) break;
        continue;
      }
      if (python) {
        const from = /^\s*(?:from|import)\s+(\.*)([\w.]+)/.exec(head);
        if (from) {
          const base = from[1] ? "../".repeat(from[1].length - 1) + "./" : "/";
          imports.add(base + from[2].replaceAll(".", "/") + ".py");
        }
      } else {
        const mod = /^(?:pub\s+)?mod\s+(\w+)\s*;/.exec(head);
        if (mod) imports.add("./" + mod[1] + ".rs");
      }
    }
  }
  return { symbols, imports: [...imports].slice(0, 128) };
}

export async function inspectGraph(root: string): Promise<InspectorGraph> {
  const files = await listWorkspaceFiles(root, undefined, 500);
  const candidates = files.filter((f) => sourceFile.test(f) && !f.endsWith(".min.js"));
  const paths = candidates.slice(0, maxNodes);
  const known = new Set(paths);
  const packages = new Map<string, string>();
  const manifests = files.filter((f) => posix.basename(f) === "package.json").slice(0, 32);
  for (const file of manifests) {
    try {
      const pkg = JSON.parse((await readText(root, file, 64 * 1024)).text);
      if (typeof pkg.name !== "string" || !pkg.name) continue;
      const entry = [pkg.exports?.["."], pkg.exports, pkg.module, pkg.main, "src/index", "index"]
        .find((v) => typeof v === "string" && !v.startsWith(".."));
      packages.set(pkg.name, posix.join(posix.dirname(file), entry));
    } catch {
      // A package manifest isn't required to index relative imports.
    }
  }
  function resolve(from: string, specifier: string) {
    const clean = specifier.split(/[?#]/, 1)[0];
    if (!clean || clean.includes(":")) return;
    const base = clean.startsWith("/") ? clean.slice(1)
      : clean.startsWith(".") || !script.test(from) ? posix.join(posix.dirname(from), clean)
        : packages.get(clean);
    if (!base) return;
    if (known.has(base)) return base;
    if (/\.m?js$/i.test(base)) {
      const ts = base.replace(/js$/i, "ts");
      if (known.has(ts)) return ts;
      if (known.has(ts + "x")) return ts + "x";
    }
    for (const suffix of extensions) {
      if (known.has(base + suffix)) return base + suffix;
      if (known.has(base + "/index" + suffix)) return base + "/index" + suffix;
    }
  }

  const graph: InspectorGraph = { nodes: [], truncated: candidates.length > maxNodes || files.length === 500, skipped: 0 };
  const parser = new Bun.Transpiler({ loader: "tsx" });
  let edges = 0;
  for (let start = 0; start < paths.length; start += 8) {
    const batch = await Promise.all(paths.slice(start, start + 8).map(async (path): Promise<InspectorNode> => {
      try {
        const source = await readText(root, path, 192 * 1024);
        const { symbols, imports } = scan(source.text, path, parser);
        const targets = new Set<string>();
        for (const spec of imports) {
          const target = resolve(path, spec);
          if (target && target !== path) targets.add(target);
        }
        return { path, symbols, imports: [...targets] };
      } catch {
        graph.skipped++;
        return { path, symbols: [], imports: [] };
      }
    }));
    for (const node of batch) {
      if (node.imports.length + edges > maxEdges) {
        node.imports.length = maxEdges - edges;
        graph.truncated = true;
      }
      edges += node.imports.length;
      graph.nodes.push(node);
    }
  }
  return graph;
}
