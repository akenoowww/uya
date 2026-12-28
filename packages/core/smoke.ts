import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcMethod, RpcParams, RpcResult, RunEvent } from "@ide/protocol";
import { startServer } from "./src/server";

const fixture = await mkdtemp(join(tmpdir(), "uya-smoke-"));
const bin = join(fixture, "bin");
const otherProject = join(fixture, "other-project");
const windows = process.platform === "win32";
const cliPath = (name: "codex" | "claude") => join(bin, name + (windows ? ".cmd" : ""));

async function prepareFixture() {
  await mkdir(bin);
  await mkdir(otherProject);
  await writeFile(join(fixture, "main.ts"), "const fixture = 'attached context';\n");
  // Both platforms run the same fixture protocol through tiny native command shims.
  await writeFile(join(bin, "fixture.mjs"), String.raw`
import assert from "node:assert/strict";
const [provider, ...args] = process.argv.slice(2);
const input = await Bun.stdin.text();
const emit = (event) => console.log(JSON.stringify(event));
assert.ok(!process.env.IDE_SESSION_TOKEN && !process.env.IDE_DATA_DIR);
if (provider === "codex") {
  if (input.includes("cancel")) {
    // Windows terminates cmd.exe. Exit its child too so it cannot keep the pipes open.
    if (process.platform === "win32") {
      const parent = process.ppid;
      setInterval(() => {
        try { process.kill(parent, 0); } catch { process.exit(1); }
      }, 50).unref();
    }
    await Bun.sleep(30_000);
    process.exit(1);
  }
  if (input.includes("fallback")) {
    emit({ type: "item.completed", item: { type: "agent_message", text: "Discarded partial attempt" } });
    await Bun.sleep(500);
    process.exit(3);
  }
  assert.ok(args.includes("--sandbox"));
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  if (input.includes("follow up")) {
    assert.match(input, /"role":"assistant","content":"fixture Codex"[\s\S]*follow up/);
    assert.ok(!input.includes("attached context"));
  } else {
    assert.ok(input.includes("attached context"));
  }
  emit({ type: "item.completed", item: { type: "agent_message", text: "fixture Codex" } });
  emit({ type: "turn.completed", usage: { input_tokens: 21, output_tokens: 5 } });
} else {
  assert.equal(provider, "claude");
  if (input.includes("after recovery")) {
    assert.match(input, /"role":"assistant","content":"fixture Claude"[\s\S]*after recovery/);
    assert.ok(!input.includes("Discarded partial attempt"));
  }
  const settings = args.indexOf("--setting-sources");
  assert.ok(settings >= 0 && args[settings + 1] === "user" && args.indexOf("--strict-mcp-config") > settings);
  for (const text of ["fixture ", "Claude"]) {
    emit({ type: "stream_event", event: { delta: { type: "text_delta", text } } });
  }
  emit({ type: "assistant", message: { content: [{ type: "text", text: "fixture Claude" }] } });
  emit({ type: "result", subtype: "success", usage: { input_tokens: 8, output_tokens: 3 } });
}
`);
  process.env.UYA_SMOKE_BUN = process.execPath;
  for (const name of ["codex", "claude"] as const) {
    const shim = windows
      ? `@echo off\r\n"%UYA_SMOKE_BUN%" --no-env-file "%~dp0fixture.mjs" ${name} %*\r\nexit /b %errorlevel%\r\n`
      : `#!/bin/sh\nexec "$UYA_SMOKE_BUN" --no-env-file "\${0%/*}/fixture.mjs" ${name} "$@"\n`;
    await writeFile(cliPath(name), shim, { mode: 0o700 });
  }
  // Verify invokes cmd.exe by name, while Unix uses an absolute /bin/sh path.
  process.env.PATH = windows ? bin + ";" + join(process.env.SystemRoot || "C:\\Windows", "System32") : bin;
  // Fail closed before starting the server if a real provider could be selected.
  for (const name of ["codex", "claude"] as const) {
    assert.equal(Bun.which(name, { PATH: process.env.PATH }), cliPath(name));
  }
}
process.env.NO_PROXY = "127.0.0.1";
process.env.no_proxy = "127.0.0.1";
const token = crypto.randomUUID().replaceAll("-", "");
const options = {
  token,
  dataDir: join(fixture, "history"),
  globalPromptsDir: join(fixture, "prompts"),
  discoverRuntimeModels: async () => [],
  discoverLocalRuntimeModels: async () => [],
  discoverCliModels: async () => ({ models: [] }),
};
let server: ReturnType<typeof startServer> | undefined;

function request(method: string, params: unknown, auth = token, origin = "http://localhost:1420") {
  return fetch(`http://127.0.0.1:${server!.port}/rpc`, {
    method: "POST",
    headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(5000),
  });
}

async function rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
  const response = await request(method, params);
  assert.equal(response.status, 200);
  const result = await response.json() as { result: RpcResult<M>; error?: { message: string } };
  if (result.error) throw new Error(result.error.message);
  return result.result;
}

function stream(runId: string, after = 0): Promise<RunEvent[]> {
  return new Promise((resolve, reject) => {
    const events: RunEvent[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/stream`);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for stream."));
    }, 5000);
    ws.onopen = () => ws.send(JSON.stringify({ token, runId, after }));
    ws.onmessage = (event) => events.push(JSON.parse(event.data));
    ws.onclose = (event) => {
      clearTimeout(timer);
      if (event.code === 1000 || event.code === 1005) resolve(events);
      else reject(new Error(`Stream closed with status ${event.code}.`));
    };
  });
}

try {
  await prepareFixture();
  server = startServer(options);
  assert.equal((await request("providers.list", {}, "fixture-invalid-token")).status, 401);
  assert.equal((await request("providers.list", {}, token, "https://fixture.invalid")).status, 403);
  assert.equal((await request("providers.list", {})).headers.get("Access-Control-Allow-Origin"), "http://localhost:1420");
  const providers = await rpc("providers.list", {});
  assert.deepEqual(providers.filter(({ structured }) => structured).map(({ id }) => id), ["codex", "claude"]);
  assert.equal(providers.find(({ id }) => id === "codex")?.command, cliPath("codex"));
  assert.equal(providers.find(({ id }) => id === "claude")?.command, cliPath("claude"));
  const terminal = await rpc("providers.add", { name: "Fixture terminal", command: "codex", args: ["some; literal argument"] });
  assert.equal(terminal.structured, false);
  assert.deepEqual(terminal.terminalArgs, ["some; literal argument"]);

  const project = await rpc("workspace.open", { path: fixture });
  const batch = [{ path: "first.txt", text: "before", revision: null }, { path: "second.txt", text: "other", revision: null }];
  await rpc("workspace.applyEdits", { workspacePath: project.path, edits: batch });
  const first = await rpc("workspace.read", { path: "first.txt", workspacePath: project.path });
  await assert.rejects(rpc("workspace.applyEdits", {
    workspacePath: project.path, edits: [{ ...first, text: "after" }, { ...batch[1]!, revision: "stale" }],
  }), /changed/);
  assert.deepEqual(await rpc("workspace.read", { path: "first.txt", workspacePath: project.path }), first);
  const conversationId = "fixture-conversation";
  await rpc("runs.setRules", { rules: [{ extension: "ts", minContextChars: 10, tag: "review", providerId: "codex" }] });
  const selected = await rpc("workspace.read", { path: "main.ts" });
  const routed = await rpc("runs.start", {
    mode: "rule", providerId: "claude", tags: ["review"], prompt: "review",
    conversationId, workspacePath: project.path,
    selection: { ...selected, text: "attached context" }, promptVersion: "fixture-v1",
  });
  assert.equal(routed.providerId, "codex");
  const routedEvents = await stream(routed.id);
  assert.deepEqual(routedEvents.map(({ seq, type }) => [seq, type]), [
    [1, "status"], [2, "steering"], [3, "text"], [4, "steering"], [5, "status"],
  ]);
  assert.deepEqual(routedEvents.flatMap((event) => event.type === "steering"
    ? [[event.available, event.restart]] : []), [[true, true], [false, false]]);
  const routedRun = await rpc("runs.get", { id: routed.id });
  assert.equal(routedRun.workspacePath, project.path);
  assert.equal(routedRun.run.status, "succeeded");
  assert.equal(routedRun.run.promptVersion, "fixture-v1");
  assert.equal(routedRun.run.inputTokens, 21);
  assert.equal(typeof routedRun.run.ttftMs, "number");
  assert.deepEqual(await stream(routed.id, 2), routedEvents.slice(2));
  await assert.rejects(rpc("runs.steer", { runId: routed.id, text: "late", restart: true }), /ход уже завершён/);
  const followup = await rpc("runs.start", { providerId: "codex", conversationId, workspacePath: project.path, prompt: "follow up" });
  await stream(followup.id);
  assert.equal((await rpc("runs.get", { id: followup.id })).run.status, "succeeded");

  const switched = await rpc("workspace.open", { path: otherProject });
  await assert.rejects(rpc("workspace.applyEdits", { workspacePath: project.path, edits: batch }), /workspace changed/);
  assert.deepEqual(await rpc("runs.conversation", { id: conversationId, workspacePath: switched.path }), []);
  await assert.rejects(rpc("workspace.read", { path: "main.ts", workspacePath: project.path }), /workspace changed/);
  await assert.rejects(rpc("runs.start", { conversationId, workspacePath: project.path, prompt: "stale project" }), /workspace changed/);
  await rpc("workspace.open", { path: fixture });

  const fallbackConversation = "fixture-fallback";
  const fallback = await rpc("runs.start", { providerId: "codex", mode: "fallback", fallbackIds: ["claude"], prompt: "fallback", conversationId: fallbackConversation });
  const fallbackEvents = await stream(fallback.id);
  assert.equal(fallbackEvents.filter(({ type }) => type === "tool").length, 2);
  assert.deepEqual(fallbackEvents.flatMap((event) => event.type === "text" ? [event.text] : []), ["Discarded partial attempt", "fixture ", "Claude"]);
  const fallbackRun = await rpc("runs.get", { id: fallback.id });
  assert.equal(fallbackRun.run.providerId, "claude");
  assert.equal(fallbackRun.run.exitCode, 0);
  assert.ok(fallbackRun.run.finishedAt! - fallbackRun.run.startedAt - fallbackRun.run.ttftMs! >= 450,
    "TTFT must exclude the failed primary attempt");
  const recovered = await rpc("runs.start", { providerId: "claude", conversationId: fallbackConversation, prompt: "after recovery" });
  await stream(recovered.id);
  assert.equal((await rpc("runs.get", { id: recovered.id })).run.status, "succeeded");

  const cancel = await rpc("runs.start", { providerId: "codex", prompt: "cancel", conversationId });
  assert.deepEqual(await rpc("app.activity", {}), { running: true, writing: false });
  await assert.rejects(rpc("runs.start", { providerId: "codex", prompt: "second", conversationId }), /current turn/);
  const cancelledEvents = stream(cancel.id);
  await rpc("runs.cancel", { id: cancel.id });
  await cancelledEvents;
  assert.equal((await rpc("runs.get", { id: cancel.id })).run.status, "cancelled");
  assert.deepEqual(await rpc("app.activity", {}), { running: false, writing: false });

  await server.close();
  server = startServer(options);
  assert.equal((await rpc("runs.list", {})).length, 5);
  assert.deepEqual(await rpc("runs.conversation", { id: conversationId, workspacePath: null }), []);
  await rpc("workspace.open", { path: fixture });
  assert.deepEqual((await rpc("runs.conversation", { id: conversationId, workspacePath: project.path })).map(({ run }) => run.id),
    [routed.id, followup.id, cancel.id]);
  assert.equal((await rpc("runs.getRules", {}))[0]?.providerId, "codex");
  assert.equal((await rpc("providers.list", {})).find(({ id }) => id === terminal.id)?.available, true);
  const edited = await rpc("providers.update", { id: terminal.id, name: "Renamed terminal", command: "claude", args: [] });
  assert.equal(edited.id, terminal.id);
  assert.equal((await rpc("providers.list", { refresh: true })).find(({ id }) => id === terminal.id)?.name, "Renamed terminal");
  await rpc("runs.setRules", { rules: [{ providerId: terminal.id }, { providerId: "codex" }] });
  await rpc("providers.remove", { id: terminal.id });
  assert.equal((await rpc("providers.list", {})).some(({ id }) => id === terminal.id), false);
  assert.deepEqual((await rpc("runs.getRules", {})).map(({ providerId }) => providerId), ["codex"]);
  await assert.rejects(rpc("providers.remove", { id: "codex" }), /Custom provider not found/);

  // v0.4.0 end-to-end smoke: code search, verify runner, checkpoints & restore, and session close.
  const searchRes = await rpc("workspace.search", { query: "attached context", glob: "*.ts", workspacePath: project.path });
  assert.equal(searchRes.totalMatches, 1);
  assert.equal(searchRes.files[0]?.path, "main.ts");

  const verifyRun = await rpc("verify.start", { command: "echo smoke-verify-ok", workspacePath: project.path });
  let verified = verifyRun;
  for (let i = 0; i < 40 && verified.status === "running"; i++) {
    await Bun.sleep(25);
    verified = await rpc("verify.get", { id: verifyRun.id });
  }
  assert.equal(verified.status, "passed", verified.output);
  assert.ok(verified.output.includes("smoke-verify-ok"));

  await rpc("runs.closeSession", { conversationId, workspacePath: project.path });
  assert.deepEqual(await rpc("checkpoints.list", { workspacePath: project.path }), []);

  // v0.5.0 Uya Synapse smoke: Living Capability Matrix, Secret Vault & Hub, Missions, Binary read, and /mcp auth.
  const matrixSnap = await rpc("synapse.matrix", { workspacePath: project.path });
  assert.ok(matrixSnap.entriesCount > 0, "Matrix must seed Arena Elo benchmarks");
  assert.ok(matrixSnap.models.length >= 2, "Matrix must score installed structured providers");
  const rec = await rpc("synapse.recommend", { domain: "code", workspacePath: project.path });
  assert.ok(rec && (rec.providerId === "codex" || rec.providerId === "claude"));

  const caps = await rpc("capabilities.list", { workspacePath: project.path });
  assert.ok(caps.some((pack) => pack.id === "elevenlabs-tts"));
  assert.ok(caps.some((pack) => pack.id === "suno-music"));
  assert.ok(caps.some((pack) => pack.id === "fal-image"));
  const secretState = await rpc("capabilities.setSecret", { key: "ELEVENLABS_API_KEY", value: "sk-smoke-secret-value" });
  assert.deepEqual(secretState.configuredKeys, ["ELEVENLABS_API_KEY"]);
  const capsAfterSecret = await rpc("capabilities.list", { workspacePath: project.path });
  const eleven = capsAfterSecret.find((pack) => pack.id === "elevenlabs-tts");
  assert.equal(eleven?.enabled, true, "Built-in pack auto-enables once its vault secret is configured");
  assert.deepEqual(eleven?.configuredSecrets, ["ELEVENLABS_API_KEY"]);

  assert.deepEqual(await rpc("missions.list", { workspacePath: project.path }), []);
  const binRead = await rpc("workspace.readBinary", { path: "main.ts", workspacePath: project.path });
  assert.ok(Buffer.from(binRead.base64, "base64").toString("utf8").includes("attached context"));

  const unauthMcp = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(unauthMcp.status, 401);

  console.log("Core smoke passed: authentication, scoped conversations, streaming, fallback TTFT, cancellation, persistence, search, verify, Synapse matrix/hub/MCP, and provider CRUD.");
} finally {
  await server?.close();
  await rm(fixture, { recursive: true, force: true });
}
