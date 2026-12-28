import { timingSafeEqual } from "node:crypto";
import type { ServerWebSocket } from "bun";
import type { RpcMethod, RpcParams, RpcResult, RunEvent } from "@ide/protocol";
import { CapabilityHub } from "./capability-hub";
import { CapabilityMatrixEngine } from "./capability-matrix";
import { CheckpointManager } from "./checkpoints";
import { CONVERSATION_PAGE_SIZE } from "@ide/protocol";
import type { CliModelDiscoverer } from "./cli-models";
import { discoverNativeCatalog } from "./native-catalog";
import {
  gitBranches, gitCheckout, gitCommit, gitCreateBranch, gitDiff, gitDiscard,
  gitLog, gitShowCommit, gitStage, gitStash, gitStatus, gitUnstage,
} from "./git";
import { History } from "./history";
import { createTaskHandlers } from "./tasks";
import { createInspectorHandlers } from "./inspector";
import { createIntegrationHandlers } from "./integrations";
import { createStudioHandlers } from "./studio";
import type { LocalRuntimeId } from "./local-runtimes";
import { MissionCoordinator } from "./missions";
import { Providers } from "./providers";
import { Runs } from "./runs";
import { SynapseBroker } from "./synapse-broker";
import { isRpcMethod, parseRpcParams, rpcEnvelope, rpcResponseId, RpcError, subscription } from "./validation";
import { discoverVerifyPresets, VerifyManager } from "./verify";
import { Workspace } from "./workspace";
import { WorkspaceError } from "./workspace-files";
import { WorktreeArenaManager } from "./worktrees";

const allowedOrigins = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:1420",
  "http://127.0.0.1:1420",
]);
const AUTH_TIMEOUT_MS = 5_000;

type SocketData = { runId?: string; authTimeout?: ReturnType<typeof setTimeout> };
type Socket = ServerWebSocket<SocketData>;
type Handlers = { [Method in RpcMethod]: (params: RpcParams<Method>) => RpcResult<Method> | Promise<RpcResult<Method>> };
interface Lifecycle {
  shutdownTasks?: () => Promise<void>;
  workspaceChanged?: () => void;
  tasksBusy?: () => boolean;
  writes: number;
}

// These operations can be in flight before a job appears in an active map,
// or can modify project files without creating a run at all.
const pendingWork = new Set<RpcMethod>([
  "runs.start", "runs.delete", "runs.deleteConversation",
  "missions.approve", "verify.start",
  "capabilities.invoke", "capabilities.remove", "extensions.install",
  "workspace.write", "workspace.create", "workspace.applyEdits", "workspace.rename", "workspace.remove",
  "checkpoints.restore", "arena.create", "arena.verify", "arena.apply", "arena.discard", "arena.prune", "prompts.write",
  "git.stage", "git.unstage", "git.discard", "git.commit", "git.checkout", "git.createBranch", "git.stash",
  "github.checkoutPr", "github.createPr",
]);

function rpcHandlers(
  history: History,
  providers: Providers,
  runs: Runs,
  workspace: Workspace,
  checkpoints: CheckpointManager,
  arenas: WorktreeArenaManager,
  verify: VerifyManager,
  matrix: CapabilityMatrixEngine,
  capabilities: CapabilityHub,
  missions: MissionCoordinator,
  lifecycle: Lifecycle,
): Handlers {
  function checkWorkspace(requested: string | null) {
    if (requested !== (workspace.path ?? null)) {
      throw new RpcError(-32009, "The workspace changed. Reopen the project and try again.");
    }
  }
  function requireRoot(requested: string | undefined) {
    const root = workspace.path;
    if (root === undefined) throw new RpcError(-32004, "Open a project folder first.");
    if (requested !== undefined) checkWorkspace(requested);
    return root;
  }
  async function currentArena(arenaId: string, refresh = false) {
    const root = requireRoot(undefined);
    const arena = await arenas.get(arenaId, false);
    checkWorkspace(root);
    checkWorkspace(arena.workspacePath);
    if (!refresh) return arena;
    const refreshed = await arenas.get(arenaId, true);
    checkWorkspace(root);
    return refreshed;
  }
  async function startArenaCheck(arenaId: string, slotId: string, command: string, root: string) {
    const arena = await currentArena(arenaId);
    checkWorkspace(root);
    if (arena.status !== "active") {
      throw new RpcError(-32009, "That arena is not active in the current workspace.");
    }
    const slot = arena.slots.find((entry) => entry.id === slotId);
    if (!slot || slot.status === "discarded" || slot.status === "applied") throw new RpcError(-32004, "Arena slot not found.");
    if (slot.status === "running" || slot.verify?.status === "running") throw new RpcError(-32009, "The arena slot is busy.");

    arenas.recordVerify(arenaId, slotId, { command, status: "running" });
    const started = await verify.start({ workspacePath: root, cwd: slot.worktreePath, command }).catch((error) => {
      arenas.recordVerify(arenaId, slotId, { command, status: "failed", output: "Could not start the verify command." });
      throw error;
    });
    const done = verify.wait(started.id).then((result) => {
      const updated = arenas.recordVerify(arenaId, slotId, {
        command, status: result.status, exitCode: result.exitCode,
        durationMs: result.finishedAt ? result.finishedAt - result.startedAt : undefined,
        output: result.output,
      });
      if (result.status === "passed" || result.status === "failed") {
        history.recordModelOutcome(root, slot.providerId, slot.model, {
          verifyPassed: result.status === "passed" ? 1 : 0, verifyTotal: 1,
        });
      }
      return updated;
    });
    return { started, done };
  }

  return {
    ...createTaskHandlers({
      history, runs, verify, providers, requireRoot, arenas,
      registerActivity: (busy) => { lifecycle.tasksBusy = busy; },
      onShutdown: (callback) => { lifecycle.shutdownTasks = callback; },
      onWorkspaceChange: (callback) => { lifecycle.workspaceChanged = callback; },
    }),
    ...createInspectorHandlers(requireRoot),
    ...createIntegrationHandlers({ requireRoot, providers, capabilities }),
    ...createStudioHandlers(history, requireRoot),
    "app.activity": () => ({
      running: runs.busy || missions.busy || verify.busy || Boolean(lifecycle.tasksBusy?.()),
      writing: lifecycle.writes > 0,
    }),
    "providers.list": ({ refresh }) => providers.list(refresh),
    "providers.catalog": async ({ providerId, workspacePath }) => {
      const root = requireRoot(workspacePath);
      const provider = (await providers.list()).find((item) => item.id === providerId);
      checkWorkspace(root);
      if (!provider || !provider.available || !provider.command) return { commands: [] };
      return discoverNativeCatalog(provider.id, provider.command, root);
    },
    "providers.add": (params) => providers.add(params),
    "providers.update": ({ id, ...params }) => providers.update(id, params),
    "providers.remove": ({ id }) => {
      providers.remove(id);
      return null;
    },
    "runs.start": (params) => runs.start(params),
    "runs.get": ({ id }) => {
      const run = history.get(id);
      if (!run) throw new RpcError(-32004, "Run not found.");
      return run;
    },
    "runs.list": ({ limit = 30, ...options }) => {
      if (options.workspacePath !== undefined) checkWorkspace(options.workspacePath);
      return history.list(limit, options);
    },
    "runs.conversation": ({ id, workspacePath: requestedPath, beforeRunId }) => {
      checkWorkspace(requestedPath);
      return history.conversation(id, workspace.path, CONVERSATION_PAGE_SIZE, false, beforeRunId);
    },
    "runs.conversationUsage": ({ id, workspacePath: requestedPath }) => {
      checkWorkspace(requestedPath);
      return history.conversationUsage(id, workspace.path);
    },
    "runs.conversations": ({ limit = 30, ...options }) => {
      if (options.workspacePath !== undefined) checkWorkspace(options.workspacePath);
      return history.conversations(limit, options);
    },
    "runs.fork": ({ conversationId, upToRunId, workspacePath: requestedPath }) => {
      checkWorkspace(requestedPath);
      return history.forkConversation(conversationId, workspace.path, upToRunId);
    },
    "runs.delete": async ({ id }) => {
      if (!(await runs.deleteRun(id))) throw new RpcError(-32004, "Run not found.");
      return null;
    },
    "runs.deleteConversation": async ({ id, workspacePath: requestedPath }) => {
      checkWorkspace(requestedPath);
      if (!(await runs.deleteConversation(id, workspace.path))) throw new RpcError(-32004, "Conversation not found.");
      return null;
    },
    "runs.renameConversation": ({ id, workspacePath: requestedPath, title }) =>
      history.renameConversation(id, requestedPath ?? undefined, title),
    "runs.usage": ({ days }) => history.usage(days),
    "runs.steer": ({ runId, text, restart }) => runs.steer(runId, text, restart),
    "runs.cancel": ({ id }) => {
      runs.cancel(id);
      return null;
    },
    "runs.respondApproval": ({ runId, requestId, decision }) => runs.respondApproval(runId, requestId, decision),
    "runs.respondInput": ({ runId, requestId, answers }) => runs.respondInput(runId, requestId, answers),
    "runs.closeSession": async ({ conversationId, workspacePath: requestedPath }) => {
      checkWorkspace(requestedPath);
      await runs.closeSession(conversationId, workspace.path);
      return null;
    },
    "runs.getRules": () => history.rules(),
    "runs.setRules": ({ rules }) => history.setRules(rules),
    "workspace.open": async (params) => {
      const previous = workspace.path;
      const opened = await workspace.open(params);
      if (previous !== opened.path) lifecycle.workspaceChanged?.();
      return opened;
    },
    "workspace.close": ({ path }) => {
      if (workspace.path === undefined) return null;
      checkWorkspace(path);
      workspace.close();
      lifecycle.workspaceChanged?.();
      return null;
    },
    "workspace.list": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.list(params);
    },
    "workspace.files": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.files(params);
    },
    "workspace.search": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.search(params);
    },
    "workspace.read": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.read(params);
    },
    "workspace.readBinary": ({ workspacePath: requestedPath, path }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.readBinary({ path });
    },
    "workspace.write": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.write(params);
    },
    "workspace.applyEdits": async ({ workspacePath, edits }) => {
      checkWorkspace(workspacePath);
      await workspace.applyEdits(edits);
      return null;
    },
    "workspace.create": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.create(params);
    },
    "workspace.rename": ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.rename(params);
    },
    "workspace.remove": async ({ workspacePath: requestedPath, ...params }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      await workspace.remove(params);
      return null;
    },
    "workspace.projectRules": ({ workspacePath: requestedPath }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return workspace.projectRules();
    },
    "git.status": ({ workspacePath }) => gitStatus(requireRoot(workspacePath)),
    "git.diff": ({ workspacePath, ...params }) => gitDiff(requireRoot(workspacePath), params),
    "git.stage": ({ workspacePath, ...params }) => gitStage(requireRoot(workspacePath), params),
    "git.unstage": ({ workspacePath, ...params }) => gitUnstage(requireRoot(workspacePath), params),
    "git.discard": ({ workspacePath, paths }) => gitDiscard(requireRoot(workspacePath), paths),
    "git.commit": ({ workspacePath, message, sign }) => gitCommit(requireRoot(workspacePath), message, sign),
    "git.branches": ({ workspacePath }) => gitBranches(requireRoot(workspacePath)),
    "git.checkout": ({ workspacePath, branch }) => gitCheckout(requireRoot(workspacePath), branch),
    "git.createBranch": ({ workspacePath, name, checkout }) => gitCreateBranch(requireRoot(workspacePath), name, checkout),
    "git.log": ({ workspacePath, limit }) => gitLog(requireRoot(workspacePath), limit),
    "git.showCommit": ({ workspacePath, hash }) => gitShowCommit(requireRoot(workspacePath), hash),
    "git.stash": ({ workspacePath, ...params }) => gitStash(requireRoot(workspacePath), params),
    "checkpoints.list": ({ workspacePath, limit }) => checkpoints.list(requireRoot(workspacePath), limit),
    "checkpoints.restore": ({ id, workspacePath }) => checkpoints.restore(id, requireRoot(workspacePath)),
    "arena.create": ({ workspacePath, prompt, slots, includeDirty }) =>
      arenas.create(requireRoot(workspacePath), { prompt, slots, includeDirty }),
    "arena.get": ({ id }) => currentArena(id, true),
    "arena.list": ({ workspacePath, limit }) => {
      if (workspacePath !== undefined) checkWorkspace(workspacePath);
      return arenas.list(requireRoot(workspacePath), limit);
    },
    "arena.slotDiff": async ({ arenaId, slotId, path }) => {
      const arena = await currentArena(arenaId);
      const diff = await arenas.slotDiff(arenaId, slotId, path);
      checkWorkspace(arena.workspacePath);
      return diff;
    },
    "arena.verify": async ({ arenaId, slotId, command }) => {
      const check = await startArenaCheck(arenaId, slotId, command, requireRoot(undefined));
      return check.done;
    },
    "arena.apply": async ({ arenaId, slotId, mode, branchName, cleanup }) => {
      const arena = await currentArena(arenaId);
      const winningSlot = arena.slots.find((item) => item.id === slotId);
      const applied = await arenas.apply(arenaId, slotId, { mode, branchName, cleanup });
      if (winningSlot) {
        history.recordModelOutcome(arena.workspacePath, winningSlot.providerId, winningSlot.model, { arenaWins: 1 });
      }
      return applied;
    },
    "arena.discard": async ({ arenaId }) => {
      await currentArena(arenaId);
      await arenas.discard(arenaId);
      return null;
    },
    "arena.health": () => arenas.health(),
    "arena.prune": () => arenas.pruneOrphaned(workspace.path),
    "verify.presets": ({ workspacePath }) => discoverVerifyPresets(requireRoot(workspacePath)),
    "verify.start": async ({ command, workspacePath, arenaId, arenaSlotId }) => {
      const root = requireRoot(workspacePath);
      if (!arenaId && !arenaSlotId) return verify.start({ workspacePath: root, command });
      if (!arenaId || !arenaSlotId) throw new RpcError(-32602, "Provide both arenaId and arenaSlotId.");
      const check = await startArenaCheck(arenaId, arenaSlotId, command, root);
      // The async API returns a run handle immediately. The shared completion records the slot result.
      void check.done.catch(() => undefined);
      return check.started;
    },
    "verify.get": ({ id }) => verify.get(id),
    "verify.cancel": async ({ id }) => {
      verify.cancel(id);
      await verify.wait(id);
      return null;
    },
    "prompts.list": () => workspace.listPrompts(),
    "prompts.read": (params) => workspace.readPrompt(params),
    "prompts.write": (params) => workspace.writePrompt(params),
    "prompts.render": (params) => workspace.renderPrompt(params),
    "synapse.matrix": async ({ workspacePath: requestedPath }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return matrix.snapshot(await providers.list(), workspace.path ?? null);
    },
    "synapse.syncArena": async () => matrix.sync(await providers.list(), workspace.path ?? null),
    "synapse.setOverride": async ({ domain, providerId, model, workspacePath: requestedPath }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      const override = providerId ? { domain, providerId, ...(model ? { model } : {}) } : null;
      return matrix.setOverride(await providers.list(), domain, override, workspace.path ?? null);
    },
    "synapse.recommend": async ({ domain, workspacePath: requestedPath, preferWarmProviderId }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return matrix.recommend(await providers.list(), domain, {
        workspacePath: workspace.path ?? null,
        preferWarmProviderId,
      });
    },
    "capabilities.list": ({ workspacePath: requestedPath }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return capabilities.list(workspace.path ?? null);
    },
    "capabilities.save": ({ pack }) => capabilities.save(pack),
    "capabilities.remove": async ({ id }) => {
      await capabilities.remove(id);
      return null;
    },
    "capabilities.setSecret": ({ key, value }) => capabilities.setSecret(key, value),
    "capabilities.invoke": ({ id, args, workspacePath: requestedPath }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      const root = workspace.path ?? null;
      return capabilities.invoke(id, args, {
        workspacePath: root,
        writeWorkspaceBinary: root && workspace.path === root
          ? (path, data) => workspace.writeBinary(path, data)
          : undefined,
        bypassApproval: true,
      });
    },
    "missions.list": ({ workspacePath: requestedPath, limit }) => {
      if (requestedPath !== undefined) checkWorkspace(requestedPath);
      return missions.list(requestedPath === undefined ? workspace.path ?? null : requestedPath, limit);
    },
    "missions.get": ({ id }) => missions.get(id),
    "missions.approve": ({ id, autonomous, stepOverrides }) =>
      missions.approve(id, { autonomous, stepOverrides }),
    "missions.cancel": ({ id }) => missions.cancel(id),
  };
}

const workspaceCodes = {
  INVALID_INPUT: -32602, NO_WORKSPACE: -32004, NOT_FOUND: -32004, FORBIDDEN: -32003,
  CONFLICT: -32009, LIMIT: -32010, INVALID_PROMPT: -32602, IO: -32011,
} as const;

async function handleRpc(request: Request, handlers: Handlers, headers: Headers, lifecycle: Lifecycle) {
  const response = (value: unknown) => Response.json(value, { headers });
  const dispatch = <Method extends RpcMethod>(method: Method, params: unknown) =>
    handlers[method](parseRpcParams(method, params));
  let id: number | string | null = null;
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new RpcError(-32700, "Invalid JSON.");
    }
    const envelope = rpcEnvelope.safeParse(body);
    if (!envelope.success) {
      id = rpcResponseId.safeParse(body).data?.id ?? null;
      const invalidId = envelope.error.issues.some((issue) => issue.path[0] === "id");
      throw new RpcError(-32600, invalidId ? "Invalid request ID." : "Invalid request.");
    }
    const call = envelope.data;
    id = call.id;
    if (!isRpcMethod(call.method)) throw new RpcError(-32601, "Unknown RPC method.");
    const tracked = pendingWork.has(call.method);
    if (tracked) lifecycle.writes++;
    try {
      const result = await dispatch(call.method, call.params);
      return response({ jsonrpc: "2.0", id, result });
    } finally {
      if (tracked) lifecycle.writes--;
    }
  } catch (cause) {
    const error = cause instanceof RpcError ? { code: cause.code, message: cause.message }
      : cause instanceof WorkspaceError ? { code: workspaceCodes[cause.code], message: cause.message }
      : { code: -32603, message: "The orchestrator could not complete the request." };
    return response({ jsonrpc: "2.0", id, error });
  }
}

interface ServerOptions {
  token: string;
  dataDir: string;
  globalPromptsDir?: string;
  discoverRuntimeModels?: () => Promise<string[]>;
  discoverLocalRuntimeModels?: (id: LocalRuntimeId) => Promise<string[]>;
  discoverCliModels?: CliModelDiscoverer;
}

export function startServer(options: ServerOptions) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.token)) throw new Error("Invalid sidecar session token.");
  const token = Buffer.from(options.token);
  function isAuthorized(value: unknown): boolean {
    if (typeof value !== "string" || value.length !== token.length) return false;
    const candidate = Buffer.from(value);
    return candidate.length === token.length && timingSafeEqual(candidate, token);
  }

  const history = new History(options.dataDir);
  const workspace = new Workspace({ globalPromptsDir: options.globalPromptsDir });
  const providers = new Providers(
    history,
    options.discoverRuntimeModels,
    options.discoverLocalRuntimeModels,
    options.discoverCliModels,
  );
  const checkpoints = new CheckpointManager(options.dataDir, history);
  const arenas = new WorktreeArenaManager(options.dataDir, history, {
    createCheckpoint: (workspacePath, label) => checkpoints.create(workspacePath, { label }),
  });
  const verify = new VerifyManager();
  const matrix = new CapabilityMatrixEngine(history);
  const capabilities = new CapabilityHub(options.dataDir, history);
  const synapseBroker = new SynapseBroker();
  void arenas.cleanupOrphans().catch(() => undefined);

  const listeners = new Map<string, Set<Socket>>();

  function deliver(socket: Socket, event: RunEvent) {
    if (socket.send(JSON.stringify(event)) < 0) socket.close(1013, "Reconnect to continue.");
  }

  function publish(event: RunEvent) {
    for (const socket of listeners.get(event.runId) ?? []) {
      deliver(socket, event);
      if (event.type === "status" && event.run.status !== "running") closeAfterSending(socket);
    }
  }

  function closeAfterSending(socket: Socket) {
    // A message handler is corked. Close on the next tick so the replay is flushed first.
    setTimeout(() => socket.close(), 0);
  }

  const runs = new Runs(history, providers, workspace, publish, checkpoints, arenas);
  const missions = new MissionCoordinator(history, {
    recommendSpecialist: async (domain, workspacePath) =>
      matrix.recommend(await providers.list(), domain, { workspacePath }),
    executeAgentStep: async ({ mission, step, prompt, signal }) => {
      const accessMode = step.accessMode ?? (mission.workspacePath ? "agent" : "isolated");
      const { run, text } = await runs.startAndWait({
        workspacePath: mission.workspacePath,
        providerId: step.providerId,
        model: step.model,
        effort: step.effort,
        accessMode,
        mode: "manual",
        synapseEnabled: true,
        createCheckpoint: Boolean(mission.workspacePath && accessMode === "agent"),
        originActor: {
          alias: mission.title,
          providerId: step.providerId ?? "uya",
          kind: "mission",
        },
        prompt,
      }, signal, { depth: 0, skipWorkspaceLock: true });
      const status = run.status === "succeeded" ? "succeeded" : run.status === "cancelled" ? "cancelled" : "failed";
      const summary = text.trim().slice(0, 800) || run.error || `Step finished (${run.status}).`;
      return { runId: run.id, status, summary };
    },
    executeCapabilityStep: ({ capabilityId, args, workspacePath, signal }) =>
      capabilities.invoke(capabilityId, args, {
        workspacePath,
        writeWorkspaceBinary: workspacePath && workspace.path === workspacePath
          ? (path, data) => workspace.writeBinary(path, data)
          : undefined,
        bypassApproval: true,
        signal,
      }),
    executeVerifyStep: async ({ command, workspacePath, signal }) => {
      const started = await verify.start({ workspacePath, cwd: workspacePath, command, signal });
      return verify.wait(started.id);
    },
  });

  let serverPort: number | undefined;
  const lifecycle: Lifecycle = { writes: 0 };
  const handlers = rpcHandlers(
    history, providers, runs, workspace, checkpoints, arenas, verify, matrix, capabilities, missions, lifecycle,
  );
  runs.attachSynapse({
    mcpUrl: () => (serverPort ? `http://127.0.0.1:${serverPort}/mcp` : undefined),
    broker: synapseBroker,
    board: {
      async list(workspacePath) {
        const board = await handlers["tasks.list"]({ workspacePath });
        return board.tasks.map(({ id, title, column }) => ({ id, title, column }));
      },
      async create(workspacePath, title, description) {
        // A new card never starts a run or carries an executable verification step.
        const { id, column } = await handlers["tasks.save"]({ workspacePath, task: {
          title, description, dependsOn: [],
          workflow: { mode: "read-only", plan: true, minutes: 15, maxRepairs: 0 },
        } });
        return { id, title, column };
      },
    },
    matrix,
    capabilities,
    missions,
    verify,
  });

  let stopping = false;
  try {
    const server = Bun.serve<SocketData>({
      hostname: "127.0.0.1",
      port: 0,
      development: false,
      maxRequestBodySize: 32 * 1024 * 1024,
      fetch(request, server) {
        const origin = request.headers.get("Origin");
        if (origin && !allowedOrigins.has(origin)) return new Response(null, { status: 403 });
        const path = new URL(request.url).pathname;
        if (stopping) return new Response(null, { status: 503 });
        if (path === "/mcp") return synapseBroker.handleHttp(request);
        const headers = new Headers({ "Cache-Control": "no-store", "Vary": "Origin" });
        if (origin) headers.set("Access-Control-Allow-Origin", origin);
        if (path === "/stream" && request.method === "GET") {
          if (server.upgrade(request, { data: {} })) return;
          return new Response(null, { status: 400, headers });
        }
        if (path !== "/rpc") return new Response(null, { status: 404, headers });
        if (request.method === "OPTIONS" && origin) {
          headers.set("Access-Control-Allow-Methods", "POST");
          headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
          return new Response(null, { status: 204, headers });
        }
        if (request.method !== "POST") return new Response(null, { status: 405, headers });
        const auth = request.headers.get("Authorization");
        if (!auth?.startsWith("Bearer ") || !isAuthorized(auth.slice(7))) {
          return new Response(null, { status: 401, headers });
        }
        if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
          return new Response(null, { status: 415, headers });
        }
        return handleRpc(request, handlers, headers, lifecycle);
      },
      websocket: {
        maxPayloadLength: 4096,
        backpressureLimit: 2_000_000,
        closeOnBackpressureLimit: true,
        open(socket) {
          socket.data.authTimeout = setTimeout(() => socket.close(1008, "Authentication required."), AUTH_TIMEOUT_MS);
        },
        message(socket, message) {
          if (socket.data.runId || typeof message !== "string") {
            socket.close(1008, "Invalid subscription.");
            return;
          }
          try {
            const { token, runId, after } = subscription.parse(JSON.parse(message));
            if (!isAuthorized(token)) {
              socket.close(1008, "Invalid session.");
              return;
            }
            const run = history.summary(runId);
            if (!run) {
              socket.close(1008, "Run not found.");
              return;
            }
            clearTimeout(socket.data.authTimeout);
            socket.data.runId = runId;
            for (const event of history.events(runId, after)) deliver(socket, event);
            if (run.status !== "running") {
              closeAfterSending(socket);
              return;
            }
            const subscribers = listeners.get(runId) ?? new Set<Socket>();
            subscribers.add(socket);
            listeners.set(runId, subscribers);
          } catch {
            socket.close(1008, "Invalid subscription.");
          }
        },
        close(socket) {
          clearTimeout(socket.data.authTimeout);
          const runId = socket.data.runId;
          if (!runId) return;
          const subscribers = listeners.get(runId);
          subscribers?.delete(socket);
          if (subscribers?.size === 0) listeners.delete(runId);
        },
      },
    });
    serverPort = server.port!;
    return {
      port: server.port!,
      async close() {
        if (stopping) return;
        stopping = true;
        await lifecycle.shutdownTasks?.();
        await missions.shutdown();
        await runs.shutdown();
        await verify.shutdown();
        await providers.shutdown();
        // Bun 1.3.14 can leave stop() pending after a server-initiated WebSocket close.
        // https://github.com/oven-sh/bun/issues/36223
        await Promise.race([server.stop(true), Bun.sleep(300)]);
        history.close();
      },
    };
  } catch (error) {
    history.close();
    throw error;
  }
}
