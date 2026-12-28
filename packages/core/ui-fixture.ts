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
    import { createInterface } from "node:readline";
    const patch = ${JSON.stringify(patch)};
    const message = ${JSON.stringify(message)};
    const answerFor = (input) => input.includes("PatchJob") ? patch : message;
    if (process.argv.includes("app-server")) {
      let threadId = "th-fixture-1";
      let turnSeq = 0;
      const send = (data) => console.log(JSON.stringify(data));
      for await (const line of createInterface({ input: process.stdin })) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        const { id, method, params } = msg;
        if (method === "initialize") {
          send({ id, result: { userAgent: "fixture" } });
        } else if (method === "thread/start" || method === "thread/resume") {
          if (params?.threadId) threadId = params.threadId;
          const sandboxType = params?.sandbox === "workspace-write" ? "workspaceWrite" : "readOnly";
          send({ id, result: { thread: { id: threadId }, cwd: params?.cwd ?? process.cwd(), model: params?.model ?? "fixture-mini", sandbox: { type: sandboxType } } });
        } else if (method === "skills/list") {
          send({ id, result: { data: [] } });
        } else if (method === "turn/start") {
          const turnId = "turn-" + (++turnSeq);
          const promptText = Array.isArray(params?.input) ? params.input.map((p) => p?.text ?? "").join("\\n") : "";
          const text = answerFor(promptText);
          const common = { threadId, turnId };
          send({ id, result: { turn: { id: turnId } } });
          send({ method: "thread/tokenUsage/updated", params: { ...common, tokenUsage: { last: { inputTokens: 12, outputTokens: 11, totalTokens: 23 }, total: { totalTokens: 23 }, modelContextWindow: 200000 } } });
          send({ method: "item/agentMessage/delta", params: { ...common, itemId: "answer-" + turnSeq, delta: text } });
          send({ method: "item/completed", params: { ...common, item: { type: "agentMessage", id: "answer-" + turnSeq, text } } });
          send({ method: "turn/completed", params: { ...common, turn: { id: turnId, status: "completed" } } });
        } else if (id !== undefined) {
          send({ id, result: {} });
        }
      }
    } else {
      const input = await Bun.stdin.text();
      const text = answerFor(input);
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
      console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:12,output_tokens:11}}));
    }
  `);
  const windows = process.platform === "win32";
  const cli = join(bin, windows ? "codex.cmd" : "codex");
  process.env.UYA_TEST_BUN = process.execPath;
  const shim = windows
    ? '@echo off\r\n"%UYA_TEST_BUN%" --no-env-file "%~dp0answer.mjs" %*\r\n'
    : '#!/bin/sh\nexec "$UYA_TEST_BUN" --no-env-file "${0%/*}/answer.mjs" "$@"\n';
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
