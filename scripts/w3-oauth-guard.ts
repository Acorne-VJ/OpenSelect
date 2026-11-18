import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";

// OAuth credentials are stored in HOME/.openselect/config.json, not the backup Keychain.
const e = process.env;
try {
  const root = realpathSync(e.W3_ROOT!);
  const temp = realpathSync(tmpdir());
  if (!root.startsWith(temp + sep) || !basename(root).startsWith("openselect-w3-oauth.") || (statSync(root).mode & 0o077) !== 0 ||
      e.HOME !== join(e.W3_ROOT!, "home") || realpathSync(e.HOME) !== join(root, "home") ||
      e.CODEX_HOME !== join(e.W3_ROOT!, "codex") || realpathSync(e.CODEX_HOME) !== join(root, "codex") ||
      e.OPENSELECT_DB_PATH !== join(e.HOME, "data.sqlite") || !["--real", "--local"].includes(e.W3_MODE!)) throw new Error();
} catch { throw new Error("W3 isolation guard rejected launch"); }

let local: URL | undefined;
if (e.W3_MODE === "--local") {
  try {
    local = new URL(e.W3_LOCAL_URL!);
    if (local.protocol !== "http:" || local.hostname !== "127.0.0.1" || !local.port || local.pathname !== "/" || local.search || local.hash || local.username || local.password || e.OPENSELECT_CHATGPT_ISSUER !== local.origin) throw new Error();
  } catch { throw new Error("W3 invalid local placeholder endpoint"); }
} else if (e.OPENSELECT_CHATGPT_ISSUER || e.W3_LOCAL_URL || e.OPENSELECT_CHATGPT_PROXY) {
  throw new Error("W3 unexpected network configuration");
}

const original = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  const token = url.origin === (local?.origin ?? "https://auth.openai.com") && url.pathname === "/oauth/token";
  const usage = url.origin === "https://chatgpt.com" && url.pathname === "/backend-api/wham/usage";
  const models = url.origin === "https://chatgpt.com" && url.pathname === "/backend-api/codex/models";
  if (!token && !usage && !models) throw new Error("W3 network guard blocked request");
  if (local && (usage || models)) { url.protocol = local.protocol; url.host = local.host; }
  return original(url, { ...init, redirect: "manual" });
}) as typeof fetch;
