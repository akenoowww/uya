import { describe, expect, test } from "bun:test";
import { cliEnv } from "./agents";
import { gitEnv } from "./git-exec";
import { asObject, isPlainObject, stringValue, tokenCount } from "./json-utils";
import { terminateProcessTree } from "./process-utils";
import { nonEmptyNoNull, safeModelName, workspacePath } from "./schema-primitives";

describe("json-utils", () => {
  test("guards plain objects, non-empty strings, and non-negative safe integer token counts", () => {
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject("text")).toBe(false);

    expect(asObject({ a: 1 })).toEqual({ a: 1 });
    expect(asObject([])).toBeUndefined();
    expect(asObject(null)).toBeUndefined();

    expect(stringValue("ok")).toBe("ok");
    expect(stringValue("")).toBeUndefined();
    expect(stringValue(123)).toBeUndefined();

    expect(tokenCount(0)).toBe(0);
    expect(tokenCount(42)).toBe(42);
    expect(tokenCount(-1)).toBeUndefined();
    expect(tokenCount(1.5)).toBeUndefined();
    expect(tokenCount(Infinity)).toBeUndefined();
    expect(tokenCount("42")).toBeUndefined();
  });
});

describe("cliEnv and gitEnv", () => {
  test("cliEnv sets PWD to cwd, strips OLDPWD and sidecar secrets, and removes inherited PWD when cwd is omitted", () => {
    const prevPwd = process.env.PWD;
    const prevOldPwd = process.env.OLDPWD;
    const prevToken = process.env.IDE_SESSION_TOKEN;
    process.env.PWD = "/host/secret-cwd";
    process.env.OLDPWD = "/host/previous-cwd";
    process.env.IDE_SESSION_TOKEN = "secret-token";
    try {
      const isolated = cliEnv(undefined, "/tmp/uya-isolated");
      expect(isolated.PWD).toBe("/tmp/uya-isolated");
      expect(isolated.OLDPWD).toBeUndefined();
      expect(isolated.IDE_SESSION_TOKEN).toBeUndefined();

      const withoutCwd = cliEnv(undefined);
      expect(withoutCwd.PWD).toBeUndefined();
      expect(withoutCwd.OLDPWD).toBeUndefined();

      const explicitPwd = cliEnv({ PWD: "/explicit/cwd" });
      expect(explicitPwd.PWD).toBe("/explicit/cwd");
    } finally {
      if (prevPwd === undefined) delete process.env.PWD;
      else process.env.PWD = prevPwd;
      if (prevOldPwd === undefined) delete process.env.OLDPWD;
      else process.env.OLDPWD = prevOldPwd;
      if (prevToken === undefined) delete process.env.IDE_SESSION_TOKEN;
      else process.env.IDE_SESSION_TOKEN = prevToken;
    }
  });

  test("gitEnv strips all GIT_* variables regardless of case and enforces hardened defaults", () => {
    const prevAskpass = process.env.GIT_ASKPASS;
    const prevSsh = process.env.git_ssh_command;
    process.env.GIT_ASKPASS = "/bin/false";
    process.env.git_ssh_command = "evil";
    try {
      const env = gitEnv();
      expect(env.GIT_ASKPASS).toBeUndefined();
      expect(env.git_ssh_command).toBeUndefined();
      expect(env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(env.GIT_ALLOW_PROTOCOL).toBe("");
      expect(env.GIT_NO_LAZY_FETCH).toBe("1");
      expect(env.LC_ALL).toBe("C");
    } finally {
      if (prevAskpass === undefined) delete process.env.GIT_ASKPASS;
      else process.env.GIT_ASKPASS = prevAskpass;
      if (prevSsh === undefined) delete process.env.git_ssh_command;
      else process.env.git_ssh_command = prevSsh;
    }
  });
});

describe("process-utils", () => {
  test("rejects invalid PIDs cleanly without throwing", async () => {
    expect(await terminateProcessTree(0)).toBe(false);
    expect(await terminateProcessTree(-1)).toBe(false);
    expect(await terminateProcessTree(1.5)).toBe(false);
  });
});

describe("schema-primitives", () => {
  test("enforces non-empty UTF-16 length, NUL rejection, and safe model names", () => {
    expect(workspacePath.safeParse(" /keep/spaces ").data).toBe(" /keep/spaces ");
    expect(workspacePath.safeParse("   ").success).toBe(false);
    expect(workspacePath.safeParse("a\0b").success).toBe(false);
    expect(nonEmptyNoNull(4).safeParse("😀😀").success).toBe(true);
    expect(nonEmptyNoNull(3).safeParse("😀😀").success).toBe(false);
    expect(safeModelName().safeParse("gemini-4-neon").success).toBe(true);
    expect(safeModelName().safeParse("--flag").success).toBe(false);
  });
});
