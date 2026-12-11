import { link, symlink } from "node:fs/promises";

// Windows may deny symbolic links without Developer Mode. Junctions still exercise
// directory traversal checks. Use a real symlink wherever the OS permits it.
export async function fixtureLink(target: string, path: string, type: "file" | "dir") {
  try {
    await symlink(target, path, type);
  } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    if (type === "dir") await symlink(target, path, "junction");
    else await link(target, path);
  }
}
