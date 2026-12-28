import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./src/server";

// Only the CLI and Tauri IPC are fixtures. The app uses the real core, SQLite,
// workspace operations and RPC/stream transports, each in a fresh directory.
const dir = await realpath(await mkdtemp(join(tmpdir(), "uya-ui-")));
const project = join(dir, "sample");
const bin = join(dir, "bin");
const incoming = Bun.stdin.stream().getReader();
let core: ReturnType<typeof startServer> | undefined;
try {
  await mkdir(project);
  await mkdir(bin);
  await writeFile(join(project, "main.ts"), 'import {lib} from "./lib";\nconsole.log(lib);\n');
  await writeFile(join(project, "lib.ts"), "export const lib = 1;\n");
  await writeFile(join(project, "index.html"), "<html><body><h1>Fixture site</h1></body></html>");
  const patch = [
    "```diff", "--- a/lib.ts", "+++ b/lib.ts", "@@ -1 +1 @@",
    "-export const lib = 1;", "+export const lib = 2;",
    "--- /dev/null", "+++ b/note.txt", "@@ -0,0 +1 @@", "+added", "```",
  ].join("\n");
  const message = "Fixture response. " + "sample ".repeat(310) + "END-OF-RESPONSE";
  await writeFile(join(bin, "answer.mjs"), `
    const input = await Bun.stdin.text();
    const text = input.includes("PatchJob") ? ${JSON.stringify(patch)} : ${JSON.stringify(message)};
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
    console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:12,output_tokens:11}}));
  `);
  const windows = process.platform === "win32";
  const cli = join(bin, windows ? "codex.cmd" : "codex");
  process.env.UYA_TEST_BUN = process.execPath;
  const shim = windows
    ? '@echo off\r\n"%UYA_TEST_BUN%" --no-env-file "%~dp0answer.mjs"\r\n'
    : '#!/bin/sh\nexec "$UYA_TEST_BUN" --no-env-file "${0%/*}/answer.mjs"\n';
  await writeFile(cli, shim, { mode: 0o700 });
  process.env.PATH = windows ? bin + ";" + join(process.env.SystemRoot || "C:\\Windows", "System32") : bin;
  process.env.HOME = process.env.USERPROFILE = dir;
  assert.equal(Bun.which("codex", { PATH: process.env.PATH }), cli);
  const token = new TextDecoder().decode((await incoming.read()).value).trim();
  core = startServer({
    token, dataDir: join(dir, "data"), globalPromptsDir: join(dir, "prompts"),
    discoverRuntimeModels: async () => [],
    discoverLocalRuntimeModels: async () => [],
    discoverCliModels: async () => ({ models: ["fixture-mini", "fixture-large"], defaultModel: "fixture-mini" }),
  });
  console.log(JSON.stringify({ port: core.port, project }));
  await incoming.read();
} finally {
  await core?.close();
  await rm(dir, { recursive: true, force: true });
}
