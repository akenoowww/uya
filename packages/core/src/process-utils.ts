import { execFile } from "node:child_process";
import { join } from "node:path";

export function killProcessGroup(pid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

export async function terminateProcessTree(
  pid: number,
  signal: NodeJS.Signals = "SIGKILL",
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform !== "win32") {
    if (killProcessGroup(pid, signal)) return true;
    try {
      process.kill(pid, signal);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === "ESRCH";
    }
  }
  const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise<boolean>((resolve) => {
    execFile(taskkill, ["/T", "/F", "/PID", String(pid)], {
      windowsHide: true,
      timeout: options.timeoutMs ?? 3000,
      ...(options.env ? { env: options.env } : {}),
    }, (error) => resolve(!error));
  }).catch(() => false);
}
