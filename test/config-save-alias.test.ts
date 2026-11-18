import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const prefix = "openselect-config-save-alias-";
const childFlag = "OPENSELECT_CONFIG_SAVE_ALIAS_CHILD";
const rootFlag = "OPENSELECT_CONFIG_SAVE_ALIAS_ROOT";

if (process.env[childFlag] === "1") {
  const root = process.env[rootFlag] ?? "";
  const home = process.env.HOME ?? "";
  try {
    const realRoot = realpathSync(root);
    const realHome = realpathSync(home);
    const checks = {
      temporaryRoot: realRoot === realpathSync(tmpdir()) && basename(realRoot).startsWith(prefix),
      home: dirname(realHome) === realRoot && basename(realHome).startsWith("openselect-test-home-"),
      db: process.env.OPENSELECT_DB_PATH === join(root, "data.sqlite"),
      config: process.env.XDG_CONFIG_HOME === join(root, "xdg-config"),
      data: process.env.XDG_DATA_HOME === join(root, "xdg-data"),
      codex: process.env.CODEX_HOME === join(root, "codex"),
      cwd: realpathSync(process.cwd()) === realRoot,
    };
    const unsafe = Object.entries(checks)
      .filter(([, valid]) => !valid)
      .map(([name]) => name);
    if (unsafe.length) throw new Error(unsafe.join(", "));
  } catch (error) {
    throw new Error(`config-save isolation guard rejected non-isolated paths: ${error}`);
  }

  const networkDisabled = () => {
    throw new Error("network disabled in config-save test");
  };
  globalThis.fetch = Object.assign(async () => networkDisabled(), { preconnect: networkDisabled });
  const nativeFs = await import("node:fs");
  const realRename = nativeFs.renameSync;
  let failRename = false;
  mock.module("node:fs", () => ({
    ...nativeFs,
    renameSync: (...args: Parameters<typeof realRename>) => {
      if (failRename) {
        failRename = false;
        throw new Error("synthetic rename failure");
      }
      return realRename(...args);
    },
  }));
  const fileSystem = await import("node:fs/promises");
  const realOpen = fileSystem.open;
  const realUnlink = fileSystem.unlink;
  type LockCleanupStep = "lock.close" | "lock.unlink" | "advisory.close";
  const lockPath = join(home, ".openselect", "config.json.lock");
  const lockCleanupAttempts: LockCleanupStep[] = [];
  const lockCleanupFailures = new Set<LockCleanupStep>();
  let observeLockCleanup = false;
  const cleanupFailure = () => Object.assign(new Error("SYNTHETIC_CLEANUP_TEXT_MUST_NOT_LEAK"), { code: "EACCES" });
  const tempModes: number[] = [];
  const tempPaths: string[] = [];
  let createCollision = false;
  let failTempUnlink = false;
  let collisionPath = "";
  const tempPrefix = join(home, ".openselect", "config.json.tmp-");
  mock.module("node:fs/promises", () => ({
    ...fileSystem,
    open: async (path: Parameters<typeof realOpen>[0], flags: string | number, mode?: number) => {
      const isTemp = typeof path === "string" && path.startsWith(tempPrefix);
      if (isTemp && createCollision) {
        createCollision = false;
        collisionPath = path;
        const other = await realOpen(path, "wx", 0o600);
        await other.writeFile("synthetic-other");
        await other.close();
      }
      const handle = await realOpen(path, flags, mode);
      if (isTemp) {
        tempModes.push(statSync(path).mode & 0o777);
        tempPaths.push(path);
      }
      const step = path === lockPath ? "lock.close" : path === `${lockPath}.advisory` ? "advisory.close" : undefined;
      if (observeLockCleanup && step) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          lockCleanupAttempts.push(step);
          await close();
          if (lockCleanupFailures.has(step)) throw cleanupFailure();
        };
      }
      return handle;
    },
    unlink: async (path: Parameters<typeof realUnlink>[0]) => {
      if (observeLockCleanup && path === lockPath) {
        lockCleanupAttempts.push("lock.unlink");
        if (lockCleanupFailures.has("lock.unlink")) throw cleanupFailure();
      }
      if (typeof path === "string" && path.startsWith(tempPrefix) && failTempUnlink) {
        failTempUnlink = false;
        throw Object.assign(new Error("SYNTHETIC_CLEANUP_TEXT_MUST_NOT_LEAK"), { code: "EACCES" });
      }
      return realUnlink(path);
    },
  }));
  const { CONFIG_PATH, DB_PATH, ConfigConflict, defaultConfig, loadConfig, mutateConfig, normalizeConfig, saveConfig } =
    await import("../src/config");
  const { writeFileAtomic } = await import("../src/util");
  if (CONFIG_PATH !== join(home, ".openselect", "config.json") || DB_PATH !== join(root, "data.sqlite")) {
    throw new Error("config-save isolation guard rejected captured paths");
  }
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });

  function fixture() {
    const cfg = defaultConfig();
    cfg.policy.switchAt = 0.96;
    cfg.policy.alertQuiet = { from: "23:00", to: "07:00" };
    cfg.accounts = [
      {
        id: "fixture",
        label: "Fixture",
        integration: "opencode-go",
        key: "synthetic-key",
        enabled: true,
        note: "synthetic-note",
        addedAt: 1,
      },
    ];
    cfg.customRoutes = [];
    return Object.assign(cfg, { fixtureMetadata: { marker: "synthetic" } });
  }
  async function disk() {
    return await Bun.file(CONFIG_PATH).json();
  }
  beforeEach(async () => {
    await Bun.write(CONFIG_PATH, JSON.stringify(fixture()));
  });

  const expectedLockCleanup: LockCleanupStep[] =
    process.platform === "darwin" ? ["lock.close", "lock.unlink", "advisory.close"] : ["lock.close", "lock.unlink"];
  async function captureLockCleanup(failures: LockCleanupStep[], run: (warnings: string[]) => Promise<void>) {
    lockCleanupAttempts.length = 0;
    lockCleanupFailures.clear();
    for (const step of failures) lockCleanupFailures.add(step);
    observeLockCleanup = true;
    const warnings: string[] = [];
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    try {
      await run(warnings);
    } finally {
      warn.mockRestore();
      observeLockCleanup = false;
      lockCleanupFailures.clear();
      if (existsSync(lockPath)) await realUnlink(lockPath);
    }
  }

  test("lock cleanup failures preserve the callback conflict and report every failed step", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    const primary = Object.assign(new ConfigConflict("synthetic conflict"), {
      name: "SyntheticConflict",
      code: "ECONFLICT",
    });
    await captureLockCleanup(expectedLockCleanup, async (warnings) => {
      let rejected = false;
      let failure: unknown;
      try {
        await mutateConfig(() => {
          throw primary;
        });
      } catch (error) {
        rejected = true;
        failure = error;
      }
      expect(lockCleanupAttempts).toEqual(expectedLockCleanup);
      expect(rejected).toBe(true);
      expect(failure === primary).toBe(true);
      expect(failure).toBeInstanceOf(ConfigConflict);
      expect(primary.name).toBe("SyntheticConflict");
      expect(primary.code).toBe("ECONFLICT");
      expect(primary.message).toBe("synthetic conflict");
      expect(warnings).toEqual([`[openselect] lock cleanup failed: ${expectedLockCleanup.join(", ")}`]);
      expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
    });
  });

  test("lock cleanup failure rejects a successful callback with sanitized details", async () => {
    const failures: LockCleanupStep[] =
      process.platform === "darwin" ? ["lock.close", "advisory.close"] : ["lock.close"];
    await captureLockCleanup(failures, async () => {
      let rejected = false;
      let failure: unknown;
      try {
        await mutateConfig(() => "synthetic result");
      } catch (error) {
        rejected = true;
        failure = error;
      }
      expect(lockCleanupAttempts).toEqual(expectedLockCleanup);
      expect(rejected).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      const message = (failure as Error).message;
      expect(message.includes("SYNTHETIC_CLEANUP_TEXT_MUST_NOT_LEAK")).toBe(false);
      expect(message).toBe(`[openselect] lock cleanup failed: ${failures.join(", ")}`);
    });
  });

  test("falsy callback throws remain rejections when cleanup fails", async () => {
    await captureLockCleanup(["lock.close"], async (warnings) => {
      let rejected = false;
      let failure: unknown = "not rejected";
      try {
        await mutateConfig(() => {
          throw undefined;
        });
      } catch (error) {
        rejected = true;
        failure = error;
      }
      expect(lockCleanupAttempts).toEqual(expectedLockCleanup);
      expect(rejected).toBe(true);
      expect(failure === undefined).toBe(true);
      expect(warnings).toEqual(["[openselect] lock cleanup failed: lock.close"]);
    });
  });

  test("successful lock cleanup preserves the return value and config update", async () => {
    const before = await disk();
    const result = { marker: "synthetic result" };
    await captureLockCleanup([], async (warnings) => {
      const saved = await mutateConfig((raw) => {
        if (!raw.policy) throw new Error("synthetic policy missing");
        raw.policy.maxAttempts = 7;
        return result;
      });
      expect(saved).toBe(result);
      expect(lockCleanupAttempts).toEqual(expectedLockCleanup);
      expect(warnings).toEqual([]);
      expect(existsSync(lockPath)).toBe(false);
      if (process.platform === "darwin") expect(existsSync(`${lockPath}.advisory`)).toBe(true);
      const after = await disk();
      expect(after.policy.maxAttempts).toBe(7);
      expect(after.accounts).toEqual(before.accounts);
    });
  });

  test("mail address validation preserves ASCII control boundaries", () => {
    const configWith = (address: string) => {
      const cfg = defaultConfig();
      cfg.policy.alertEmail = { to: [address], from: "sender@example.invalid", host: "localhost", port: 25 };
      return normalizeConfig(cfg).policy.alertEmail;
    };
    expect(configWith("reader@example.invalid")?.to).toEqual(["reader@example.invalid"]);
    for (let code = 0; code <= 31; code++) {
      expect(configWith(`reader${String.fromCharCode(code)}@example.invalid`)).toBeUndefined();
    }
    expect(configWith(`reader${String.fromCharCode(127)}@example.invalid`)).toBeDefined();
    expect(configWith("reader @example.invalid")).toBeUndefined();
  });

  test("network guard blocks fetch and preconnect", async () => {
    await expect(fetch("https://example.invalid")).rejects.toThrow("network disabled in config-save test");
    expect(() => fetch.preconnect("https://example.invalid")).toThrow("network disabled in config-save test");
  });

  test("two unchanged saves preserve the exact raw configuration and in-memory state", async () => {
    await saveConfig(fixture());
    const initialDisk = await disk();
    const cfg = await loadConfig();
    const initialMemory = structuredClone(cfg);
    for (let i = 0; i < 2; i++) {
      await saveConfig(cfg);
      expect(await disk()).toEqual(initialDisk);
      expect(cfg).toEqual(initialMemory);
      expect(cfg).toEqual(await loadConfig());
    }
  });

  test("changed fields persist while unrelated fields and in-memory state remain intact", async () => {
    const cfg = await loadConfig();
    cfg.policy.switchAt = 0.98;
    cfg.accounts[0]!.enabled = false;
    await saveConfig(cfg);
    const stored = await disk();
    expect(stored.policy.switchAt).toBe(0.98);
    expect(stored.accounts[0].enabled).toBe(false);
    expect(stored.fixtureMetadata).toEqual({ marker: "synthetic" });
    expect(cfg).toEqual(await loadConfig());
    await saveConfig(cfg);
    expect(await disk()).toEqual(stored);
    expect(cfg).toEqual(await loadConfig());
  });

  test("explicit deletion removes top-level and nested fields without erasing unrelated data", async () => {
    const cfg = await loadConfig();
    delete cfg.customRoutes;
    delete cfg.policy.alertQuiet;
    delete cfg.accounts[0]!.note;
    await saveConfig(cfg);
    const stored = await disk();
    expect(Object.hasOwn(stored, "customRoutes")).toBe(false);
    expect(Object.hasOwn(stored.policy, "alertQuiet")).toBe(false);
    expect(Object.hasOwn(stored.accounts[0], "note")).toBe(false);
    expect(stored.accounts[0].id).toBe("fixture");
    expect(stored.fixtureMetadata).toEqual({ marker: "synthetic" });
    expect(cfg).toEqual(await loadConfig());
    await saveConfig(cfg);
    expect(await disk()).toEqual(stored);
    expect(cfg).toEqual(await loadConfig());
  });

  test("unchanged stale save preserves concurrent edits and refreshes in-memory state", async () => {
    const stale = await loadConfig();
    const writer = await loadConfig();
    writer.policy.maxAttempts = 8;
    writer.accounts[0]!.note = "changed by another synthetic writer";
    await saveConfig(writer);
    const written = await disk();
    await saveConfig(stale);
    expect(await disk()).toEqual(written);
    expect(stale.policy.maxAttempts).toBe(8);
    expect(stale.accounts[0]!.note).toBe("changed by another synthetic writer");
    expect(stale).toEqual(await loadConfig());
  });

  test("non-overlapping concurrent edits still merge", async () => {
    const first = await loadConfig();
    const second = await loadConfig();
    first.accounts[0]!.note = "concurrent note";
    second.accounts[0]!.enabled = false;
    await saveConfig(first);
    await saveConfig(second);
    const stored = await disk();
    expect(stored.accounts[0].note).toBe("concurrent note");
    expect(stored.accounts[0].enabled).toBe(false);
    expect(second).toEqual(await loadConfig());
  });

  test("conflicting concurrent edits still fail without overwriting the winner", async () => {
    const first = await loadConfig();
    const second = await loadConfig();
    first.policy.switchAt = 0.95;
    second.policy.switchAt = 0.98;
    await saveConfig(first);
    const winner = await disk();
    await expect(saveConfig(second)).rejects.toBeInstanceOf(ConfigConflict);
    expect(await disk()).toEqual(winner);
  });

  test("credential temp file starts private and the saved config keeps its bytes and final mode", async () => {
    const previousUmask = process.umask(0o022);
    try {
      const instrumented = await import("node:fs/promises");
      const control = await instrumented.open(`${tempPrefix}positive-control`, "wx", 0o644);
      await control.close();
      expect(tempModes.pop()).toBe(0o644);
      tempModes.length = 0;
      const cfg = fixture();
      const account = cfg.accounts[0];
      if (!account) throw new Error("synthetic account missing");
      account.key = "synthetic-rotated";
      await saveConfig(cfg);
      expect(tempModes).toEqual([0o600]);
      expect(statSync(CONFIG_PATH).mode & 0o777).toBe(0o600);
      const saved = await Bun.file(CONFIG_PATH).text();
      expect(JSON.parse(saved).accounts[0].key).toBe("synthetic-rotated");
      expect(saved.endsWith("\n")).toBe(true);
    } finally {
      process.umask(previousUmask);
    }
  });

  test("failed atomic write leaves the existing config unchanged and removes its temp", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    tempPaths.length = 0;
    await expect(writeFileAtomic(CONFIG_PATH, null as unknown as string)).rejects.toThrow();
    expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
    const temp = tempPaths[0];
    if (!temp) throw new Error("synthetic temp was not observed");
    expect(existsSync(temp)).toBe(false);
  });

  test("failed chmod preserves the original error and removes its private temp", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    tempPaths.length = 0;
    await expect(writeFileAtomic(CONFIG_PATH, "synthetic-credential", -1)).rejects.toThrow();
    expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
    const temp = tempPaths[0];
    if (!temp) throw new Error("synthetic temp was not observed");
    expect(existsSync(temp)).toBe(false);
  });

  test("failed rename preserves its error and removes its private temp", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    tempPaths.length = 0;
    failRename = true;
    await expect(writeFileAtomic(CONFIG_PATH, "synthetic-credential")).rejects.toThrow("synthetic rename failure");
    expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
    const temp = tempPaths[0];
    if (!temp) throw new Error("synthetic temp was not observed");
    expect(existsSync(temp)).toBe(false);
  });

  test("cleanup failure exposes a sanitized secondary error without losing the primary error", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    tempPaths.length = 0;
    failTempUnlink = true;
    let failure: unknown;
    try {
      await writeFileAtomic(CONFIG_PATH, null as unknown as string);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw new Error("expected aggregate failure");
    expect(failure.cause).toBeInstanceOf(Error);
    expect(failure.errors[0]).toBe(failure.cause);
    expect(failure.errors[1]).toMatchObject({ code: "EACCES", path: tempPaths[0] });
    expect(String(failure.errors[1])).not.toContain("SYNTHETIC_CLEANUP_TEXT_MUST_NOT_LEAK");
    expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
  });

  test("exclusive temp creation failure never removes another file", async () => {
    const before = await Bun.file(CONFIG_PATH).text();
    collisionPath = "";
    createCollision = true;
    await expect(writeFileAtomic(CONFIG_PATH, "synthetic-credential")).rejects.toThrow();
    expect(await Bun.file(CONFIG_PATH).text()).toBe(before);
    expect(collisionPath).not.toBe("");
    expect(await Bun.file(collisionPath).text()).toBe("synthetic-other");
  });

  test("atomic write replaces target bytes and honors an explicit non-secret mode", async () => {
    const target = join(home, ".openselect", "synthetic-atomic.txt");
    await Bun.write(target, "old");
    await writeFileAtomic(target, "synthetic replacement ✓\n", 0o644);
    expect(await Bun.file(target).text()).toBe("synthetic replacement ✓\n");
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });
} else {
  function isolatedEnv() {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const home = join(root, "openselect-test-home-launcher");
    mkdirSync(home);
    return {
      PATH: "/usr/bin:/bin",
      TMPDIR: root,
      HOME: home,
      OPENSELECT_DB_PATH: join(root, "data.sqlite"),
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      XDG_DATA_HOME: join(root, "xdg-data"),
      CODEX_HOME: join(root, "codex"),
      [childFlag]: "1",
      [rootFlag]: root,
    };
  }
  async function run(env: Record<string, string>, cwd?: string) {
    const root = env[rootFlag];
    if (!root) throw new Error("synthetic isolation root missing");
    const proc = Bun.spawn([process.execPath, "test", "--max-concurrency=1", import.meta.path], {
      env,
      cwd: cwd ?? root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    return { exit: await proc.exited, output: stdout + stderr };
  }

  test("isolation guard rejects an unexpected DB path before importing config", async () => {
    const env = isolatedEnv();
    env.OPENSELECT_DB_PATH = join(env[rootFlag]!, "unexpected.sqlite");
    const result = await run(env);
    expect(result.exit).not.toBe(0);
    expect(result.output).toContain("config-save isolation guard rejected");
  }, 15000);

  test("isolation guard rejects an unexpected working directory before importing config", async () => {
    const env = isolatedEnv();
    const root = env[rootFlag];
    if (!root) throw new Error("synthetic isolation root missing");
    const result = await run(env, dirname(root));
    expect(result.exit).not.toBe(0);
    expect(result.output).toContain("config-save isolation guard rejected");
  }, 15000);

  test("isolated config-save regressions execute", async () => {
    const result = await run(isolatedEnv());
    if (result.exit !== 0) throw new Error(`isolated config-save regressions failed:\n${result.output}`);
    expect(result.output).toContain("19 pass");
    console.log(result.output);
  }, 15000);
}
