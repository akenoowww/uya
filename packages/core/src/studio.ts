import type { AgentActivity, ProjectMemory, StudioRpc, TextContext } from "@ide/protocol";
import type { History } from "./history";
import { RpcError } from "./validation";

function readMemory(history: History, root: string): ProjectMemory {
  return history.readSetting<ProjectMemory>("memory:" + root) ?? {
    revision: 0, updatedAt: null, share: false,
    notes: { architecture: "", conventions: "", pitfalls: "", focus: "" },
  };
}

export function projectMemoryContext(history: History, root: string): TextContext[] {
  const { share, notes } = readMemory(history, root);
  if (!share) return [];
  const text = [
    ["Architecture", notes.architecture], ["Conventions", notes.conventions],
    ["Known pitfalls", notes.pitfalls], ["Current focus", notes.focus],
  ].filter(([, value]) => value.trim()).map(([title, value]) => `## ${title}\n${value.trim()}`).join("\n\n");
  return text ? [{ path: "@project-memory", text }] : [];
}

export function createStudioHandlers(history: History, requireRoot: (path: string) => string) {
  return {
    "memory.get": ({ workspacePath }: StudioRpc["memory.get"][0]) => readMemory(history, requireRoot(workspacePath)),
    "memory.save": ({ workspacePath, revision, share, notes }: StudioRpc["memory.save"][0]) => {
      const root = requireRoot(workspacePath);
      const next = { revision: revision + 1, share, notes, updatedAt: Date.now() };
      if (!history.replaceRevision("memory:" + root, revision, next)) {
        throw new RpcError(-32009, "Память изменилась в другом окне. Скопируйте правки и загрузите свежую версию.");
      }
      return next;
    },
    "studio.activity": ({ workspacePath }: StudioRpc["studio.activity"][0]): AgentActivity[] =>
      history.recentActivity(requireRoot(workspacePath)).map((run) => ({
        id: run.id, conversationId: run.conversationId, provider: run.providerName || run.providerId,
        model: run.model, prompt: run.prompt.slice(0, 300), status: run.status,
        startedAt: run.startedAt, finishedAt: run.finishedAt, cost: run.estimatedCostUsd,
        error: run.error?.slice(0, 600), errorCode: run.errorCode,
        ...(run.status === "running" ? history.liveDetails(run.id) : { approvals: [] }),
      })),
  };
}
