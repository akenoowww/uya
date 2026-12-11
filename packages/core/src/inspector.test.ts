import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectorAddress } from "@ide/protocol";
import { createInspectorHandlers, inspectorSchemas, loopbackSnapshot } from "./inspector";

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "uya-inspector-")));
  await mkdir(join(root, "src"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const handlers = createInspectorHandlers((path) => {
  if (path !== root) throw new Error("Workspace changed");
  return path;
});

test("graph indexes declarations, static imports, cycles, package entries and HTML assets", async () => {
  await writeFile(join(root, "src/main.ts"), 'import "./other.js"; import "./other.js"; import "external";\nexport const main = 1;');
  await writeFile(join(root, "src/other.ts"), 'import "./main";');
  await writeFile(join(root, "src/package.json"), JSON.stringify({ name: "@local/module", exports: "./main.ts" }));
  await writeFile(join(root, "root.ts"), 'import "@local/module";');
  await writeFile(join(root, "index.html"), '<link rel="stylesheet" href="./app.css"><script src="/src/main.ts"></script>');
  await writeFile(join(root, "app.css"), '@import "theme.css";');
  await writeFile(join(root, "theme.css"), "body { color: red; }");
  await writeFile(join(root, "large.ts"), "x".repeat(200000));
  await writeFile(join(root, ".env"), "secret");
  const graph = await handlers["inspector.graph"]({ workspacePath: root });
  const nodes = new Map(graph.nodes.map((n) => [n.path, n]));
  expect(nodes.get("src/main.ts")?.imports).toEqual(["src/other.ts"]);
  expect(nodes.get("src/main.ts")?.symbols).toEqual([{ name: "main", line: 2 }]);
  expect(nodes.get("src/other.ts")?.imports).toEqual(["src/main.ts"]);
  expect(nodes.get("root.ts")?.imports).toEqual(["src/main.ts"]);
  expect(nodes.get("index.html")?.imports).toEqual(["app.css", "src/main.ts"]);
  expect(nodes.get("app.css")?.imports).toEqual(["theme.css"]);
  expect(nodes.has(".env")).toBeFalse();
  expect(graph.skipped).toBe(1);
});

test("file preview only reads bounded, local CSS and raster images", async () => {
  await writeFile(join(root, "src/page.html"), [
    '<link rel="stylesheet" href="../main.css?v=2">',
    '<link rel="stylesheet" href="https://example.org/remote.css">',
    '<link rel="stylesheet" href="../../outside.css">',
    '<link rel="stylesheet" href="/big.css">',
    '<img src="/test.png"><img src="https://example.org/test.png"><img src="../.env">',
  ].join("\n"));
  await writeFile(join(root, "main.css"), "h1 { color: red; }");
  await writeFile(join(root, "big.css"), "x".repeat(300000));
  await writeFile(join(root, "test.png"), "png");
  const preview = await handlers["inspector.preview"]({ workspacePath: root, source: { file: "src/page.html" } });
  expect(preview.styles).toEqual([{ href: "../main.css?v=2", css: "h1 { color: red; }" }]);
  expect(preview.images).toEqual([{ src: "/test.png", data: "data:image/png;base64,cG5n" }]);
  expect(preview.omitted).toBe(5);
  await expect(handlers["inspector.preview"]({ workspacePath: root, source: { file: "../page.html" } })).rejects.toThrow();
  await expect(handlers["inspector.preview"]({ workspacePath: root, source: { file: "main.css" } })).rejects.toThrow();
});

test("inspector rejects malformed sources before dispatch and rechecks workspace after reads", async () => {
  const schema = inspectorSchemas["inspector.preview"];
  for (const source of [{}, { file: ".env" }, { file: "i.html", url: "localhost:8080" }, { url: "http://localhost" }]) {
    expect(schema.safeParse({ workspacePath: root, source }).success).toBeFalse();
  }
  let calls = 0;
  const guarded = createInspectorHandlers(() => {
    if (++calls > 1) throw new Error("Workspace changed");
    return root;
  });
  await expect(guarded["inspector.graph"]({ workspacePath: root })).rejects.toThrow("Workspace changed");
});

test("HTTP preview accepts only explicit loopback ports, never loads subresources or local files", async () => {
  for (const address of [
    "localhost", "https://127.0.0.1:5173", "localhost:80", "localhost:123456", "localhost:0000",
    "localhost:8080@example.org", "localhost:8080\\@example.org", "127.0.0.1.example.org:5173",
    "http://user:password@localhost:5173", "http://[::1]:5173", "http://2130706433:5173", "file:///tmp/foo",
  ]) {
    expect(inspectorAddress(address)).toBeUndefined();
  }
  let calls = 0;
  const result = await loopbackSnapshot("localhost:3000/hello?view=1", async (url, options) => {
    calls++;
    expect(url).toBe("http://127.0.0.1:3000/hello?view=1");
    expect(options.method).toBe("GET");
    return new Response('<img src="/test.png"><link rel="stylesheet" href="/foo.css">', { headers: { "content-type": "text/html; charset=utf-8" } });
  });
  expect(calls).toBe(1);
  expect(result.images).toHaveLength(0);
  expect(result.styles).toHaveLength(0);
});

test("HTTP preview rejects oversized pages, redirects and non-HTML", async () => {
  for (const response of [
    new Response("x".repeat(524289), { headers: { "content-type": "text/html" } }),
    new Response("text"),
    new Response("", { status: 302, headers: { "content-type": "text/html" } }),
  ]) {
    await expect(loopbackSnapshot("http://127.0.0.1:3000/", async () => response)).rejects.toThrow();
  }
});
