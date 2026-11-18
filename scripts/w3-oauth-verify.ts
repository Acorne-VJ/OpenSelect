import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchChatGptUsage } from "../src/chatgpt_auth";
import type { Account } from "../src/types";

// The preload guard validates isolation before this module reads any configuration.
try {
  const config = JSON.parse(await readFile(join(process.env.HOME!, ".openselect/config.json"), "utf8"));
  const accounts = (Array.isArray(config.accounts) ? config.accounts : []).filter((a: Account) => a.integration === "chatgpt");
  if (accounts.length !== 1) throw new Error();
  const account: Account = accounts[0];
  if (!account.enabled || !account.oauth?.accountId || !account.oauth.accessToken || !account.oauth.refreshToken || !account.key) throw new Error();
  const result = await fetchChatGptUsage(account);
  if (!result.ok) throw new Error();
  console.log("account=enabled callback_saved=yes usage=ok");
} catch {
  console.error("W3 verification failed: account, saved login, or usage unavailable");
  process.exitCode = 1;
}
