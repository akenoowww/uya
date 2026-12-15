import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentUpdate, ToolMeta } from "@ide/protocol";
import { runCli } from "./agents";
import { prepareClaude, prepareCodex } from "./cli-adapters";
import { askQuestions, InteractiveRequests, nativePrompt, type Packet } from "./interactive-tools";
import type { AdapterApprovalPrompt, AdapterRequest, Usage } from "./provider-adapter";

function requestFor(id: string, directory: string) {
  const updates: AgentUpdate[] = [];
  const approvals: AdapterApprovalPrompt[] = [];
  const messages: string[] = [];
  const tools: ToolMeta[] = [];
  const controller = new AbortController();
  const request: AdapterRequest = {
    provider: { id, name: id, kind: "cli", available: true, command: process.execPath, structured: true, terminal: true },
    prompt: "test input", workspacePath: directory, accessMode: "agent", conversationKey: "test", signal: controller.signal,
    model: "fixture", effort: "high",
    requestApproval: async (prompt) => { approvals.push(prompt); return "allow_once"; },
    requestInput: async () => [["option-B"]],
    output: {
      raw() {},
      update(update) { updates.push(update); },
      emit(kind, text, meta) {
        if (kind === "text") messages.push(text);
        if (meta) tools.push(meta);
      },
    },
  };
  return { request, updates, approvals, messages, tools, controller };
}

const prelude = `
import { createInterface } from "node:readline";
import { strict as assert } from "node:assert";
const args = process.argv.slice(2);
function send(data) { console.log(JSON.stringify(data)); }
const questions = [{ id: "choose", question: "Choose", options: [{label: "option-A"}, {label: "option-B"}] }];
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
`;
const codex = `
  const { id, method, params } = msg;
  const common = { threadId: "th-1234", turnId: "turn-1" };
  const event = (method, data) => send({ method, params: { ...common, ...data } });
  assert.deepEqual(args, ["app-server", "--listen", "stdio://"]);
  if (method === "initialize") {
    send({ id, result: { userAgent: "fixture" } });
  } else if (method === "thread/start") {
    assert.equal(params.approvalPolicy, "on-request");
    assert.equal(params.approvalsReviewer, "auto_review");
    assert.equal(params.sandbox, "workspace-write");
    send({ id, result: { thread:{ id: common.threadId }, cwd: params.cwd, model: "fixture", sandbox: { type: "workspaceWrite" } } });
  } else if (method === "skills/list") {
    send({ id, result: { data: [{ skills: [{ name:"qa" }, { name:"secret",enabled:false }] }] } });
  } else if (method === "turn/start") {
    assert.equal(params.input[0].text, "test input");
    send({ id, result: { turn: { id: common.turnId } } });
    event("turn/plan/updated", { plan: [{ step:"Test",status:"inProgress" }] });
    event("item/started",{ item:{ id:"cmd",type:"commandExecution",command:"git status" } });
    send({ id: 11, method: "item/commandExecution/requestApproval", params: {
      ...common, itemId: "cmd", command:"git status", availableDecisions:["accept","decline"],
    } });
    send({ id: 12, method:"item/tool/requestUserInput", params: { ...common, questions } });
  } else if (id === 11) {
    assert.deepEqual(msg.result,{ decision:"accept" });
    event("item/commandExecution/outputDelta",{itemId:"cmd",delta:"deterministic output"});
    event("item/completed",{ item:{ id:"cmd",type:"commandExecution",command:"git status",status:"completed" } });
  } else if (id === 12) {
    assert.deepEqual(msg.result.answers, { choose:{answers:["option-B"]} });
    for (let i = 0; i < 2; i++) event("thread/tokenUsage/updated", {tokenUsage:{
      last:{inputTokens:30,outputTokens:5,cachedInputTokens:10,totalTokens:35}, total:{totalTokens:435},modelContextWindow:1000
    }});
    event("item/agentMessage/delta",{itemId:"answer",delta:"done"});
    event("item/completed",{item:{ type:"agentMessage",id:"answer",text:"done" }});
    event("turn/completed",{turn:{ id:common.turnId,status:"completed" }});
  }
`;
const claude = `
  const { request_id, type, request, response } = msg;
  assert(args.includes("--permission-prompt-tool"));
  assert(args.includes("--input-format"));
  assert.equal(args[args.indexOf("--permission-mode")+1],"default");
  if (type === "control_request") {
    assert.equal(request.subtype,"initialize");
    send({ type:"control_response",response:{ request_id, subtype:"success",response:{commands:[{name:"review"}]} } });
  } else if (type === "user") {
    assert.equal(msg.message.content[0].text,"test input");
    send({ type:"system", session_id:"claude-session", skills:["qa"],agents:["reader"],slash_commands:["run-check"] });
    send({ type:"control_request", request_id:"command", request:{ subtype:"can_use_tool", tool_name:"Bash", input:{command:"git status"} } });
  } else if (type === "control_response" && response.request_id==="command") {
    assert.equal(response.response.updatedInput.command, "git status");
    assert.equal(response.response.behavior,"allow");
    send({type:"assistant", message:{content:[{type:"tool_use", name:"Bash",id:"abc",input:{command:"git status"}}]}});
    send({type:"user", message:{content:[{type:"tool_result",tool_use_id:"abc",content:"deterministic output"}]}});
    send({type:"control_request",request_id:"question",request:{subtype:"can_use_tool",tool_name:"AskUserQuestion",input:{questions}}});
  } else if (type === "control_response" && response.request_id === "question") {
    assert.deepEqual(response.response.updatedInput.answers,{Choose:"option-B"});
    send({type:"result",subtype:"success",result:"done",usage:{input_tokens:30,output_tokens:5,cache_read_input_tokens:10}});
  }
`;

test.each(["codex", "claude"] as const)("%s accepts live input over the same child pipe", async (id) => {
  const dir = await mkdtemp(join(tmpdir(), "uya-steer-"));
  const { request, controller, messages, tools } = requestFor(id, dir);
  const timer = setTimeout(() => controller.abort(), 5000);
  let active = false;
  request.output.setSteering = (send) => {
    active = !!send;
    send?.("correction");
  };
  const file = join(dir, "fixture.mjs");
  const source = id === "codex" ? `
    if (msg.method === "initialize") send({id:msg.id,result:{}});
    if (msg.method === "thread/start") send({id:msg.id,result:{thread:{id:"th-1234"},cwd:msg.params.cwd,sandbox:{type:"workspaceWrite"}}});
    if (msg.method === "turn/start") send({id:msg.id,result:{turn:{id:"original"}}});
    if (msg.method === "turn/steer") {
      assert.equal(msg.params.threadId,"th-1234");
      assert.equal(msg.params.expectedTurnId,"original");
      assert.equal(msg.params.input[0].text,"correction");
      send({id:msg.id,result:{turnId:"original"}});
      send({method:"item/agentMessage/delta",params:{threadId:"th-1234",turnId:"original",itemId:"a",delta:"updated"}});
      send({method:"turn/completed",params:{threadId:"th-1234",turn:{id:"original",status:"completed"}}});
    }` : `
    if (msg.type === "control_request") send({type:"control_response",response:{request_id:msg.request_id,subtype:"success",response:{}}});
    if (msg.type === "user" && msg.uuid) {
      assert.equal(msg.priority,"now");
      assert.deepEqual(msg.message.content,[{type:"text",text:"correction"}]);
      send({...msg,isReplay:true});
      send({type:"result",subtype:"success",result:"updated"});
    }`;
  try {
    await writeFile(file, prelude + source + "\n}");
    await runCli(request, async (...args) => {
      const invocation = await (id === "codex" ? prepareCodex : prepareClaude)(...args);
      return { ...invocation, args: ["--no-env-file", file, ...invocation.args] };
    });
    expect(messages).toEqual(["updated"]);
    expect(tools).toEqual([]);
    expect(active).toBe(false);
  } finally {
    clearTimeout(timer);
    await rm(dir, { recursive: true, force: true });
  }
}, 8000);

test("Claude forwards native edit mode and still asks for other tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uya-claude-modes-"));
  try {
    const { request } = requestFor("claude", dir);
    for (const approvalPolicy of ["ask", "auto", "accept-edits", "allow-all"] as const) {
      const { args, dialog } = await prepareClaude({ ...request, approvalPolicy }, dir, {});
      const expected = approvalPolicy === "accept-edits" ? "acceptEdits" : approvalPolicy === "auto" ? "auto" : "default";
      expect(args[args.indexOf("--permission-mode") + 1]).toBe(expected);
      expect(args).toContain("--permission-prompt-tool");
      expect(typeof dialog).toBe("function");
    }
    const readonly = await prepareClaude({ ...request, accessMode: "read-only", approvalPolicy: "accept-edits" }, dir, {});
    expect(readonly.args[readonly.args.indexOf("--permission-mode") + 1]).toBe("plan");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

for (const [id, source, prepare] of [["codex", codex, prepareCodex], ["claude", claude, prepareClaude]] as const) {
  test(id + " exchanges approvals and questions through a real stdio child without waiting for stdin EOF", async () => {
    const dir = await mkdtemp(join(tmpdir(), "uya-dialog-"));
    const { request, updates, messages, approvals, tools, controller } = requestFor(id, dir);
    if (id === "codex") request.approvalPolicy = "auto";
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const file = join(dir, "fixture.mjs");
      await writeFile(file, prelude + source + "\n}");
      const usage = await runCli(request, async (...args) => {
        const invocation = await prepare(...args);
        return { ...invocation, args: ["--no-env-file", file, ...invocation.args] };
      });
      expect(approvals).toHaveLength(1);
      expect(approvals[0].command).toBe("git status");
      expect(approvals[0].options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
      expect(usage).toMatchObject({ inputTokens: 30, outputTokens: 5, cachedInputTokens: 10,
        providerSessionId: id === "codex" ? "th-1234" : "claude-session" });
      expect(messages.join("")).toBe("done");
      expect(tools.at(-1)).toMatchObject({ command: "git status", status: "done", output: "deterministic output" });
      expect(updates.findLast((u) => u.type === "native_commands")?.skills).toEqual(["qa"]);
      if (id === "codex") {
        expect(tools.some((tool) => tool.status === "running" && tool.output === "deterministic output")).toBe(true);
        expect(updates).toContainEqual({ type: "usage_update", used: 35, size: 1000 });
        expect(updates).toContainEqual({ type: "agent_plan", entries: [{ text: "Test", status: "in_progress" }] });
      }
    } finally {
      clearTimeout(timer);
      await rm(dir, { recursive: true, force: true });
    }
  }, 8500);
}

test("Codex resumes only the expected thread in the same workspace and never accepts increased access", async () => {
  const fixture = requestFor("codex", process.cwd());
  const { request, updates } = fixture;
  request.providerSessionId = "th-1234";
  request.accessMode = "read-only";
  request.planMode = true;
  const sent: Packet[] = [];
  const usage: Usage = {};
  const invocation = await prepareCodex(request, "", usage);
  const open = () => {
    const handle = invocation.dialog!((p) => sent.push(p as Packet), () => {});
    handle(JSON.stringify({ id: 1, result: {} }));
    expect(sent.at(-1)).toMatchObject({ method: "thread/resume", params: { threadId: "th-1234", sandbox: "read-only", approvalPolicy: "never" } });
    return handle;
  };
  const start = { cwd: process.cwd(), thread: { id: "th-1234" }, sandbox: { type: "readOnly" }, model: "test" };
  for (const bad of [{ cwd: join(process.cwd(), "different") }, { thread: { id: "other" } }, { sandbox: { type: "workspaceWrite" } }]) {
    const handle = open();
    expect(() => handle(JSON.stringify({ id: 2, result: { ...start, ...bad } }))).toThrow();
  }
  expect(sent.some((p) => p.method === "turn/start")).toBe(false);
  const handle = open();
  handle(JSON.stringify({ id: 2, result: start }));
  expect(sent.at(-1)).toMatchObject({ method: "turn/start", params: { collaborationMode: { mode: "plan" } } });
  handle(JSON.stringify({ id: 7, method: "item/commandExecution/requestApproval", params: { threadId: "th-1234", command: "test" } }));
  await Bun.sleep(0);
  expect(sent.at(-1)).toMatchObject({ id: 7, result: { decision: "decline" } });
  expect(updates).toHaveLength(0);
  expect(fixture.approvals).toHaveLength(0);
});

test("only the explicit native command is promoted ahead of the history, context and literal attachment text", () => {
  const { request } = requestFor("antigravity", process.cwd());
  const literal = (text: string) => "quoted(" + text + ")";
  const text = "/previous\n\n/check main\n\n/other from a file";
  expect(nativePrompt(request, text, literal)).toBe(literal(text));
  request.nativeCommand = { name: "check", original: "/check main" };
  expect(nativePrompt(request, text, literal)).toBe("/check main\n\nquoted(/previous\n\n/other from a file)");
  request.accessMode = "isolated";
  expect(nativePrompt(request, text, literal)).toBe(literal(text));
  request.accessMode = "agent";
  request.nativeCommand = { name: "other", original: "/check main" };
  expect(nativePrompt(request, text, literal)).toBe(literal(text));
});

test("Codex validates the current skill path before submission and honors cancel-only rejections", async () => {
  const { request } = requestFor("codex", process.cwd());
  request.prompt = "/qa branch";
  request.nativeCommand = { name: "qa", original: request.prompt };
  request.requestApproval = async () => "reject";
  const invocation = await prepareCodex(request, "", {});
  const start = () => {
    const sent: Packet[] = [];
    const feed = invocation.dialog!((packet) => sent.push(packet as Packet), () => {});
    feed(JSON.stringify({ id: 1, result: {} }));
    feed(JSON.stringify({ id: 2, result: { thread: { id: "th-1234" }, cwd: process.cwd(),
      sandbox: { type: "workspaceWrite" }, model: "fixture" } }));
    expect(sent.at(-1)?.method).toBe("skills/list");
    return { sent, feed };
  };
  const disabled = start();
  const skillPath = join(process.cwd(), "skills", "qa", "SKILL.md");
  const manifest = (enabled: boolean) => JSON.stringify({ id: 4, result: { data: [
    { skills: [{ name: "qa", path: skillPath, enabled }] },
  ] } });
  expect(() => disabled.feed(manifest(false))).toThrow(/недоступен/);
  expect(disabled.sent.some(({ method }) => method === "turn/start")).toBe(false);
  const { sent, feed } = start();
  feed(manifest(true));
  expect(sent.at(-1)).toMatchObject({ method: "turn/start", params: { input: [
    { type: "text", text: "$qa branch", text_elements: [] }, { type: "skill", name: "qa", path: skillPath },
  ] } });
  feed(JSON.stringify({ id: 55, method: "item/commandExecution/requestApproval", params: {
    threadId: "th-1234", command: "test", availableDecisions: ["accept", "cancel"],
  } }));
  await Bun.sleep(0);
  expect(sent.at(-1)).toEqual({ id: 55, result: { decision: "cancel" } });
});

test("secret or ambiguous questions stay out of the journal and retracted prompts never send stale answers", async () => {
  const { request, controller } = requestFor("codex", process.cwd());
  let calls = 0;
  request.requestInput = async () => { calls++; return [["abc"]]; };
  const question = { id: "one", question: "Choice?" };
  for (const bad of [[{ ...question, isSecret: true }], [question, question], [{ id: "one", question: "" }]]) {
    expect(await askQuestions(request, bad, controller.signal, "codex")).toBeUndefined();
  }
  expect(calls).toBe(0);
  const active = new InteractiveRequests(controller.signal);
  const replies: unknown[] = [];
  active.answer("q", async () => "first", (r) => replies.push(r), null);
  active.cancel("q");
  await Bun.sleep(0);
  expect(replies).toEqual([]);
});
