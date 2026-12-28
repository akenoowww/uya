import { isProtectedWorkspacePath, type ExecutionMode, type FileAttachment } from "@ide/protocol";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { AdapterError, type McpStdioServerSpec } from "./provider-adapter";

export function safeExternalAttachmentDirs(
  cwd: string | undefined,
  fileAttachments: readonly FileAttachment[] | undefined,
): string[] {
  if (!fileAttachments?.length) return [];
  const resolvedCwd = cwd ? resolve(cwd) : undefined;
  const resolvedHome = resolve(homedir());
  const seen = new Set<string>();
  for (const { path: rawPath } of fileAttachments) {
    if (typeof rawPath !== "string" || !rawPath || rawPath.length > 4096 || /[\x00-\x1f\x7f]/u.test(rawPath)) {
      continue;
    }
    if (!isAbsolute(rawPath)) continue;
    const rawParts = rawPath.split(process.platform === "win32" ? /[/\\]/u : "/");
    if (rawParts.includes("..")) continue;
    const filePath = resolve(rawPath);
    const dir = dirname(filePath);
    if (dir === parse(dir).root || dir === resolvedHome) continue;
    if (resolvedCwd) {
      const rel = relative(resolvedCwd, dir);
      if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) continue;
    }
    if (
      isProtectedWorkspacePath(filePath.split(sep).filter(Boolean), "file")
      || isProtectedWorkspacePath(dir.split(sep).filter(Boolean), "directory")
    ) {
      continue;
    }
    seen.add(dir);
  }
  return [...seen];
}

export function mcpServersForMode(
  mode: ExecutionMode, servers: readonly McpStdioServerSpec[] | undefined,
): readonly McpStdioServerSpec[] {
  if (mode === "isolated" || !servers?.length) return [];
  if (servers.some(({ name }) => typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name))) {
    throw new AdapterError("Invalid MCP server name.");
  }
  return servers;
}

export async function claudeIsolationArgs(
  scratchDir: string, accessMode: ExecutionMode = "isolated", mcpServers?: readonly McpStdioServerSpec[],
): Promise<string[]> {
  const activeMcpServers = mcpServersForMode(accessMode, mcpServers);
  const settings = "uya-claude-settings.json";
  const settingsPath = join(scratchDir, settings);
  if (accessMode !== "agent") {
    await writeFile(settingsPath, '{"disableAllHooks":true}', { mode: 0o600 });
  }
  if (accessMode === "isolated") {
    const mcpConfig = "uya-empty-mcp.json";
    await writeFile(join(scratchDir, mcpConfig), '{"mcpServers":{}}', { mode: 0o600 });
    return [
      "--setting-sources", "user", "--disable-slash-commands",
      "--tools", "",
      "--strict-mcp-config", "--mcp-config", mcpConfig,
      "--disallowedTools", "mcp__*",
      "--settings", settings,
      "--no-session-persistence", "--no-chrome",
    ];
  }

  const permissionMode = accessMode === "agent" ? "acceptEdits" : "plan";
  const args = ["--permission-mode", permissionMode];
  if (accessMode === "read-only") args.push("--settings", settingsPath);
  if (activeMcpServers.length > 0) {
    const mcpPath = join(scratchDir, "uya-claude-mcp.json");
    const mcpTools = activeMcpServers.map(({ name }) => `mcp__${name}__*`);
    await writeFile(mcpPath, JSON.stringify({
      mcpServers: Object.fromEntries(activeMcpServers.map(({ name, command, args: serverArgs, env }) => [
        name, { command, args: serverArgs, ...(env ? { env } : {}) },
      ])),
    }), { mode: 0o600 });
    args.push("--mcp-config", mcpPath, "--allowedTools", mcpTools.join(","));
  }
  args.push("--no-session-persistence");
  return args;
}
