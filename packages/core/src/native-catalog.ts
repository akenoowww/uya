import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { NativeCatalog } from "@ide/protocol";
import { version } from "../package.json";
import { commandUpdate } from "./agent-updates";
import { runCliProbe } from "./cli-models";
import { list, object, type Packet } from "./interactive-tools";

function lineMessage(line: string): Packet {
  try { return object(JSON.parse(line)); } catch { return {}; }
}

/** On-demand, metadata only. Don't start a conversation, attach a bridge or send the draft. */
export async function discoverNativeCatalog(id: string, command: string, cwd: string): Promise<NativeCatalog> {
  const common = { command, cwd, timeoutMs: 6000 };
  const init = { clientInfo: { name: "uya", version }, capabilities: { experimentalApi: true } };
  let catalog: NativeCatalog | undefined;
  if (id === "codex") {
    await runCliProbe({
      ...common, args: ["-c", "features.hooks=false", "-c", "features.apps=false", "app-server", "--listen", "stdio://"],
      initialInput: JSON.stringify({ id: 1, method: "initialize", params: init }) + "\n",
      onLine(line, send, finish) {
        const msg = lineMessage(line);
        if (msg.id === 1 && !msg.error) {
          send(JSON.stringify({ method: "initialized" }) + "\n");
          send(JSON.stringify({ id: 2, method: "skills/list", params: { cwds: [cwd] } }) + "\n");
        } else if (msg.id === 2) {
          const skills = list(object(msg.result).data).flatMap((group) => list(object(group).skills))
            .filter((entry) => object(entry).enabled !== false);
          catalog = commandUpdate([], [], skills);
          finish();
        } else if (msg.id === 1 && msg.error) finish();
      },
    });
  } else if (id === "claude") {
    const dir = await mkdtemp(join(tmpdir(), "uya-catalog-"));
    try {
      const settings = join(dir, "settings.json");
      const mcp = join(dir, "mcp.json");
      await writeFile(settings, JSON.stringify({ disableAllHooks: true }), { mode: 0o600 });
      await writeFile(mcp, JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
      await runCliProbe({
        ...common,
        args: ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
          "--settings", settings, "--permission-mode", "plan", "--no-chrome", "--no-session-persistence",
          "--strict-mcp-config", "--mcp-config", mcp],
        initialInput: JSON.stringify({ type: "control_request", request_id: "catalog", request: { subtype: "initialize" } }) + "\n",
        onLine(line, _send, finish) {
          const msg = lineMessage(line);
          const response = object(msg.response);
          if (msg.type !== "control_response" || response.request_id !== "catalog") return;
          const data = object(response.response);
          catalog = commandUpdate(data.commands, data.agents, data.skills);
          finish();
        },
      });
    } finally {
      await rm(dir, { force: true, recursive: true }).catch(() => {});
    }
  } else if (id === "antigravity") {
    const names: string[] = [];
    await runCliProbe({
      ...common, args: ["agent"], closeStdin: true,
      onLine(line) {
        const name = line.replace(/^[-*•]\s+/, "").split(/\s{2,}|\s+[-–—]\s+/)[0].trim();
        if (/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(name) && !/^(?:agents?|name|available):?$/i.test(name)) names.push(name);
      },
    });
    catalog = commandUpdate([], names);
  }
  return { commands: catalog?.commands ?? [], skills: catalog?.skills, agents: catalog?.agents };
}
