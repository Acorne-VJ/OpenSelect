import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";

const root = resolve(tmpdir()) + sep;
if (
  !process.env.HOME ||
  !resolve(process.env.HOME).startsWith(root) ||
  !process.env.OPENSELECT_DB_PATH ||
  !resolve(process.env.OPENSELECT_DB_PATH).startsWith(root)
) {
  throw new Error("isolated test HOME and DB required");
}
process.env.OPENSELECT_DISABLE_DESKTOP_NOTIFY = "1";
const original = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("isolated test guard blocked nonlocal fetch");
  return original(input, init);
}) as typeof fetch;
