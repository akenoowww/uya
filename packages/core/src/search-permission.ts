import type { ApprovalOption } from "@ide/protocol";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isProtectedRelativePath } from "./workspace-files";

// Deliberately accept a small grammar, never a shell pipeline or a display title.
// Granting a search is optional and scoped to this turn, even for a warm CLI.
export function eligibleSearch(call: Record<string, unknown>, command: string | undefined, root: string): boolean {
  if (!command) return false;
  const raw = call.rawInput;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const input = raw as Record<string, unknown>;
  const commands = ["command", "cmd", "commandLine", "command_line", "CommandLine"];
  const names = Object.keys(input).filter((k) => commands.includes(k));
  if (names.length !== 1 || input[names[0]] !== command || call.command != null || call.commandLine != null) return false;
  for (const [key, value] of Object.entries(input)) {
    if (key === names[0] || ["toolSummary", "description", "Description", "explanation"].includes(key)) continue;
    if (["SafeToAutoRun", "Blocking"].includes(key) && typeof value === "boolean") continue;
    if (key === "WaitMsBeforeAsync" && typeof value === "number") continue;
    if (["cwd", "Cwd", "working_directory", "workingDirectory"].includes(key) && (value === root || value === ".")) continue;
    return false;
  }
  return isProjectSearch(command, root);
}

export function offerTurnSearch(options: ApprovalOption[], command: string, cwd: string | undefined) {
  const once = options.find((o) => o.kind === "allow_once");
  if (once && cwd && isProjectSearch(command, cwd)) {
    options.push({ kind: "allow_search", id: once.id, label: "Разрешить поиск до конца хода" });
  }
  return options;
}

function isProjectSearch(command: string, root: string) {
  if (!command || command.length > 4096 || /[^a-zA-Z0-9а-яА-ЯёЁ_.:/ '"-]/u.test(command)) return false;
  const [program, ...args] = command.trim().split(/ +/u);
  if (program !== "rg" && program !== "grep") return false;
  const flags = program === "rg" ? /^-[inFwlSc]+$/ : /^-[inrFwlEc]+$/;
  const filesOnly = program === "rg" && args.includes("--files");
  let pattern = false;
  for (const arg of args) {
    if (arg.startsWith("-")) {
      if (flags.test(arg) || (program === "rg" && ["--files", "--line-number", "--fixed-strings", "--ignore-case"].includes(arg))) continue;
      return false;
    }
    if (!/^(?:[\w./-]+|"[\w./-]+"|'[\w./-]+')$/u.test(arg)) return false;
    const word = arg.replace(/['"]/g, "");
    if (word.startsWith("-") || word.startsWith("/") || word.includes("..")) return false;
    if (!pattern && !filesOnly) {
      pattern = true;
      continue;
    }
    if (word === ".") continue;
    const path = word.replace(/^\.\//, "").replace(/\/$/, "");
    try {
      if (isProtectedRelativePath(path)) return false;
      let current = root;
      for (const part of path.split("/")) {
        current = join(current, part);
        if (part.startsWith(".") || lstatSync(current).isSymbolicLink()) return false;
      }
    } catch {
      return false;
    }
  }
  return pattern || filesOnly;
}
