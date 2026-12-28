const protectedNames = new Set([
  ".aws", ".azure", ".claude", ".codex", ".config", ".continue", ".docker", ".gemini",
  ".git", ".gnupg", ".kimi", ".kimi-code", ".kube", ".netrc", ".npmrc", ".ollama",
  ".opencode", ".pypirc", ".qwen", ".ssh", "secrets", "credentials", "keychains",
  "private-keys", ".secrets", ".credentials",
]);
const sourceExtensions = new Set([
  ".c", ".cc", ".cpp", ".cs", ".cts", ".dart", ".ex", ".exs", ".go", ".h", ".hpp",
  ".java", ".js", ".jsx", ".kt", ".kts", ".lua", ".mjs", ".cjs", ".mts", ".php",
  ".py", ".pyi", ".rb", ".rs", ".scala", ".sql", ".swift", ".ts", ".tsx", ".vue", ".svelte",
]);
const dotenv = /^\.env(?:rc)?(?:\.|$)|\.env(?:rc)?(?:\.example)?$/u;
const dotenvExample = /^\.env(?:rc)?(?:\.[a-z0-9_-]+)*\.example$|\.(?:example\.env(?:rc)?|env(?:rc)?\.example)$/u;
const configExample = /\.(?:example\.(?:jsonc?|ya?ml|toml|ini|conf|cfg)|(?:jsonc?|ya?ml|toml|ini|conf|cfg)\.example)$/u;

export function isProtectedWorkspacePath(parts: readonly string[], kind: "file" | "directory"): boolean {
  return parts.some((part, index) => {
    const name = part.toLowerCase();
    if (name === "ai" && parts[index - 1]?.toLowerCase() === "var") return true;
    if (protectedNames.has(name)) return true;
    if (/\.(key|pem|p12|pfx|jks|keystore)$/u.test(name) ||
      /^(id_(rsa|dsa|ecdsa|ed25519)(?:_sk)?)(\.|$)/u.test(name)) return true;
    const isFile = kind === "file" && index === parts.length - 1;
    if (dotenv.test(name)) return !isFile || !dotenvExample.test(name);
    if (isFile && configExample.test(name)) return false;
    if (name.startsWith(".aider.conf.")) return true;
    const dot = name.lastIndexOf(".");
    if (isFile && dot > 0 && sourceExtensions.has(name.slice(dot))) return false;
    return /(?:credentials?|secrets?|api[_-]?keys?|access[_-]?tokens?|private[_-]?keys?|private[_-]?api|service[_-]?accounts?)/u.test(name)
      || /^(auth|providers?|models?)(?:[._-].+)?\.(jsonc?|ya?ml|toml)$/u.test(name);
  });
}
