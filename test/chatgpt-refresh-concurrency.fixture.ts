import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "openselect-refresh-test-"));
process.env.HOME = home;
process.env.OPENSELECT_DB_PATH = join(home, "test.sqlite");
const { defaultConfig, saveConfig, loadConfig, CONFIG_PATH, DB_PATH } = await import("../src/config");
if (
  !home.startsWith(join(tmpdir(), "openselect-refresh-test-")) ||
  CONFIG_PATH !== join(home, ".openselect", "config.json") ||
  DB_PATH !== join(home, "test.sqlite")
)
  throw new Error("Refusing non-isolated test");
const account = (id: string) => ({
  id,
  label: id,
  integration: "chatgpt",
  key: "mock-access-" + id,
  enabled: true,
  addedAt: 0,
  oauth: {
    accessToken: "mock-access-" + id,
    refreshToken: "mock-refresh-" + id,
    idToken: "",
    accountId: id,
    expiresAt: 0,
    lastRefresh: 0,
  },
});

test("cross-process refresh serializes per account and preserves latest configuration", async () => {
  let calls: string[] = [],
    active = 0,
    peak = 0,
    fail = false;
  let requestSeen: (() => void) | undefined, unblock: Promise<void> | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const token = new URLSearchParams(await req.text()).get("refresh_token") || "";
      if (!token.startsWith("mock-")) return new Response("", { status: 400 });
      calls.push(token);
      active++;
      peak = Math.max(peak, active);
      requestSeen?.();
      try {
        if (unblock) await unblock;
        else await Bun.sleep(200);
        if (fail) return new Response("mock failure", { status: 500 });
        return Response.json({ access_token: token + "-access-new", refresh_token: token + "-new" });
      } finally {
        active--;
      }
    },
  });
  const authPath = join(import.meta.dir, "../src/chatgpt_auth.ts");
  const configPath = join(import.meta.dir, "../src/config.ts");
  const script = `const {loadConfig}=await import(${JSON.stringify(configPath)});const {ensureChatGptToken}=await import(${JSON.stringify(authPath)});const a=(await loadConfig()).accounts.find(a=>a.id===process.argv[1]);await Bun.sleep(150);try{await ensureChatGptToken(a,{force:true});process.exit(0)}catch{process.exit(2)}`;
  const child = (id: string) =>
    Bun.spawn([process.execPath, "-e", script, id], {
      env: {
        ...process.env,
        HOME: home,
        OPENSELECT_DB_PATH: join(home, "test.sqlite"),
        OPENSELECT_CHATGPT_ISSUER: `http://127.0.0.1:${server.port}`,
        OPENSELECT_CHATGPT_PROXY: "",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
  async function seed(ids: string[]) {
    const cfg = defaultConfig();
    cfg.accounts = ids.map(account);
    await saveConfig(cfg);
    calls = [];
    peak = 0;
  }
  try {
    await seed(["a"]);
    let children = [child("a"), child("a")];
    const firstResults = await Promise.all(children.map((p) => p.exited));
    expect(calls).toHaveLength(1);
    expect(firstResults).toEqual([0, 0]);
    expect((await loadConfig()).accounts[0]?.oauth?.refreshToken).toBe("mock-refresh-a-new");
    await seed(["a", "b"]);
    children = [child("a"), child("b")];
    expect(await Promise.all(children.map((p) => p.exited))).toEqual([0, 0]);
    expect(calls).toHaveLength(2);
    expect(peak).toBe(2);
    await seed(["a"]);
    fail = true;
    expect(await child("a").exited).toBe(2);
    fail = false;
    expect(await child("a").exited).toBe(0);
    await seed(["a"]);
    let resumeChanged!: () => void;
    unblock = new Promise<void>((r) => {
      resumeChanged = r;
    });
    const seenChanged = new Promise<void>((r) => {
      requestSeen = r;
    });
    const changed = child("a");
    await seenChanged;
    const changedCfg = await loadConfig();
    changedCfg.accounts[0]!.oauth!.accessToken = "mock-access-newer";
    await saveConfig(changedCfg);
    resumeChanged();
    expect(await changed.exited).toBe(2);
    expect((await loadConfig()).accounts[0]?.oauth?.accessToken).toBe("mock-access-newer");
    await seed(["a"]);
    let release!: () => void;
    unblock = new Promise<void>((r) => {
      release = r;
    });
    const seen = new Promise<void>((r) => {
      requestSeen = r;
    });
    const p = child("a");
    await seen;
    const cfg = await loadConfig();
    cfg.accounts = [];
    await saveConfig(cfg);
    release();
    expect(await p.exited).toBe(2);
    expect((await loadConfig()).accounts).toEqual([]);
    const { withAccountRefreshLock } = await import("../src/config");
    let unlock!: () => void, locked!: () => void;
    const lockedSignal = new Promise<void>((r) => {
      locked = r;
    });
    const heldGate = new Promise<void>((r) => {
      unlock = r;
    });
    const held = withAccountRefreshLock("timeout", async () => {
      locked();
      await heldGate;
    });
    await lockedSignal;
    await expect(withAccountRefreshLock("timeout", async () => {}, 50)).rejects.toThrow("Lock busy");
    unlock();
    await held;
    await expect(withAccountRefreshLock("timeout", async () => "ok", 50)).resolves.toBe("ok");
    const { ensureChatGptToken } = await import("../src/chatgpt_auth");
    const injected = account("injected");
    let refreshes = 0,
      saves = 0;
    await Promise.all(
      [0, 1].map(() =>
        ensureChatGptToken(injected, {
          force: true,
          refresh: async () => {
            refreshes++;
            await Bun.sleep(20);
            return { access_token: "mock-injected", refresh_token: "mock-injected-next" };
          },
          save: async () => {
            saves++;
          },
        }),
      ),
    );
    expect(refreshes).toBe(1);
    expect(saves).toBe(1);
  } finally {
    server.stop(true);
  }
});

test("same-process refresh updates distinct account snapshots without changing their other fields", async () => {
  const { ensureChatGptToken } = await import("../src/chatgpt_auth");
  const cfg = defaultConfig();
  cfg.accounts = [account("snapshots")];
  await saveConfig(cfg);
  const first = (await loadConfig()).accounts[0];
  const second = (await loadConfig()).accounts[0];
  if (!first || !second) throw new Error("mock account missing");
  second.label = "keep-second-label";
  let release!: () => void,
    refreshes = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = async () => {
    refreshes++;
    await gate;
    return { access_token: "mock-snapshot-new", refresh_token: "mock-snapshot-next" };
  };
  const pending = [ensureChatGptToken(first, { refresh }), ensureChatGptToken(second, { refresh })];
  release();
  await Promise.all(pending);
  expect(refreshes).toBe(1);
  expect(first.key).toBe("mock-snapshot-new");
  expect(second.key).toBe("mock-snapshot-new");
  expect(first.oauth?.refreshToken).toBe("mock-snapshot-next");
  expect(second.oauth?.refreshToken).toBe("mock-snapshot-next");
  expect(second.label).toBe("keep-second-label");
  expect((await loadConfig()).accounts[0]?.oauth?.refreshToken).toBe("mock-snapshot-next");
});

test("same-process failed save leaves both snapshots unchanged and permits a later retry", async () => {
  const { ensureChatGptToken } = await import("../src/chatgpt_auth");
  const first = account("save-failure"),
    second = structuredClone(first);
  let release!: () => void,
    refreshes = 0,
    saves = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = async () => {
    refreshes++;
    await gate;
    return { access_token: "mock-new", refresh_token: "mock-next" };
  };
  const save = async () => {
    saves++;
    throw new Error("mock save failure");
  };
  const pending = [ensureChatGptToken(first, { refresh, save }), ensureChatGptToken(second, { refresh, save })];
  release();
  const results = await Promise.allSettled(pending);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(results.every((r) => r.status === "rejected" && String(r.reason).includes("mock save failure"))).toBe(true);
  expect(refreshes).toBe(1);
  expect(saves).toBe(1);
  expect(first.key).toBe("mock-access-save-failure");
  expect(second.key).toBe("mock-access-save-failure");
  expect(first.oauth.refreshToken).toBe("mock-refresh-save-failure");
  expect(second.oauth.refreshToken).toBe("mock-refresh-save-failure");
  await ensureChatGptToken(first, {
    refresh: async () => ({ access_token: "mock-retry", refresh_token: "mock-retry-next" }),
    save: async () => {},
  });
  expect(first.key).toBe("mock-retry");
});

function refreshLockPath(id: string): string {
  return join(home, ".openselect", `refresh-${createHash("sha256").update(id).digest("hex")}.lock`);
}

test("legacy unknown locks and live owner markers are not deleted", async () => {
  const { withAccountRefreshLock } = await import("../src/config");
  mkdirSync(join(home, ".openselect"), { recursive: true });
  const legacy = refreshLockPath("legacy-unknown");
  writeFileSync(legacy, "", { mode: 0o600, flag: "wx" });
  await expect(withAccountRefreshLock("legacy-unknown", async () => {}, 60)).rejects.toThrow("Lock busy");
  expect(existsSync(legacy)).toBe(true);
  expect(readFileSync(legacy, "utf8")).toBe("");
  if (process.platform === "darwin") {
    const live = refreshLockPath("live-marker");
    const marker = JSON.stringify({ owner: "openselect-advisory-v1", pid: process.pid, token: randomUUID() });
    writeFileSync(live, marker, { mode: 0o600, flag: "wx" });
    await expect(withAccountRefreshLock("live-marker", async () => {}, 60)).rejects.toThrow("Lock busy");
    expect(readFileSync(live, "utf8")).toBe(marker);
  }
});

test("a new writer waits for an existing legacy sentinel to release", async () => {
  const { withAccountRefreshLock } = await import("../src/config");
  const legacy = refreshLockPath("legacy-live");
  mkdirSync(join(home, ".openselect"), { recursive: true });
  writeFileSync(legacy, "", { mode: 0o600, flag: "wx" });
  const waiting = withAccountRefreshLock("legacy-live", async () => "acquired", 1000);
  await Bun.sleep(80);
  expect(existsSync(legacy)).toBe(true);
  unlinkSync(legacy); // This synthetic file was created by this test.
  await expect(waiting).resolves.toBe("acquired");
});

test("legacy exclusive creation waits while a new writer holds the sentinel", async () => {
  const { withAccountRefreshLock } = await import("../src/config");
  const path = refreshLockPath("new-live");
  let signalHeld!: () => void, release!: () => void;
  const heldSignal = new Promise<void>((resolve) => {
    signalHeld = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = withAccountRefreshLock("new-live", async () => {
    signalHeld();
    await gate;
  });
  await heldSignal;
  expect(() => writeFileSync(path, "", { mode: 0o600, flag: "wx" })).toThrow();
  release();
  await held;
  writeFileSync(path, "", { mode: 0o600, flag: "wx" });
  expect(existsSync(path)).toBe(true);
  unlinkSync(path); // This synthetic file was created by this test.
});

test("lock closes after a callback throws", async () => {
  const { withAccountRefreshLock } = await import("../src/config");
  await expect(
    withAccountRefreshLock("exception", async () => {
      throw new Error("synthetic failure");
    }),
  ).rejects.toThrow("synthetic failure");
  await expect(withAccountRefreshLock("exception", async () => "recovered", 100)).resolves.toBe("recovered");
  if (process.platform === "darwin") {
    const advisory = refreshLockPath("exception") + ".advisory";
    expect(existsSync(advisory)).toBe(true);
    expect(statSync(advisory).mode & 0o777).toBe(0o600);
  }
});

test.skipIf(process.platform !== "darwin")(
  "a crashed own holder recovers and two contenders stay mutually exclusive",
  async () => {
    let active = 0,
      peak = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        active++;
        peak = Math.max(peak, active);
        await Bun.sleep(80);
        active--;
        return new Response("synthetic");
      },
    });
    const configPath = join(import.meta.dir, "../src/config.ts");
    const script = `const {loadConfig}=await import(${JSON.stringify(configPath)});const {withAccountRefreshLock}=await import(${JSON.stringify(configPath)});await withAccountRefreshLock(process.argv[1],async()=>{console.log("LOCK_ACQUIRED");await new Promise(r=>setInterval(r,60000))})`;
    const holder = Bun.spawn([process.execPath, "-e", script, "crashed-holder"], {
      env: {
        ...process.env,
        HOME: home,
        OPENSELECT_DB_PATH: join(home, "test.sqlite"),
        OPENSELECT_CHATGPT_ISSUER: `http://127.0.0.1:${server.port}`,
        OPENSELECT_CHATGPT_PROXY: "",
      },
      stdout: "pipe",
      stderr: "ignore",
    });
    console.log(`[synthetic] own holder pid=${holder.pid}`);
    const contenders: Array<ReturnType<typeof Bun.spawn>> = [];
    const killDenied = new Set<number>();
    const killOwn = (processToStop: ReturnType<typeof Bun.spawn>) => {
      try {
        processToStop.kill("SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") killDenied.add(processToStop.pid);
        throw error;
      }
    };
    try {
      const reader = holder.stdout.getReader();
      const received = await Promise.race([
        reader.read(),
        Bun.sleep(5000).then(() => {
          throw new Error("synthetic holder timed out");
        }),
      ]);
      expect(new TextDecoder().decode(received.value)).toContain("LOCK_ACQUIRED");
      killOwn(holder);
      expect(await holder.exited).not.toBe(0);
      expect(existsSync(refreshLockPath("crashed-holder"))).toBe(true);
      const contenderScript = `const {loadConfig}=await import(${JSON.stringify(configPath)});const {withAccountRefreshLock}=await import(${JSON.stringify(configPath)});await withAccountRefreshLock(process.argv[1],async()=>{const r=await fetch(process.env.OPENSELECT_CHATGPT_ISSUER);if(!r.ok)throw Error("synthetic upstream failed")},2000)`;
      for (let i = 0; i < 2; i++) {
        const contender = Bun.spawn([process.execPath, "-e", contenderScript, "crashed-holder"], {
          env: {
            ...process.env,
            HOME: home,
            OPENSELECT_DB_PATH: join(home, "test.sqlite"),
            OPENSELECT_CHATGPT_ISSUER: `http://127.0.0.1:${server.port}`,
            OPENSELECT_CHATGPT_PROXY: "",
          },
          stdout: "ignore",
          stderr: "ignore",
        });
        contenders.push(contender);
        console.log(`[synthetic] own contender pid=${contender.pid}`);
      }
      expect(await Promise.all(contenders.map((p) => p.exited))).toEqual([0, 0]);
      expect(peak).toBe(1);
      expect(existsSync(refreshLockPath("crashed-holder"))).toBe(false);
    } finally {
      for (const child of [holder, ...contenders]) {
        if (child.exitCode === null && !killDenied.has(child.pid)) {
          killOwn(child);
          await child.exited;
        }
      }
      server.stop(true);
    }
  },
  10000,
);
