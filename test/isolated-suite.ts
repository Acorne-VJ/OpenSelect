import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A separate process keeps module-captured HOME, databases and global mocks isolated. */
export function isolatedSuite(name: string, minimum: number): void {
  test(`isolated suite: ${name}`, async () => {
    if (process.env.OPENSELECT_ISOLATED_SUITE) throw new Error("recursive isolated suite");
    const home = mkdtempSync(join(tmpdir(), "openselect-suite-runner-"));
    const runner = join(home, "runner.test.ts");
    writeFileSync(runner, `import ${JSON.stringify(join(import.meta.dir, `${name}.fixture.ts`))};\n`);
    const child = Bun.spawn([process.execPath, "test", "--preload", join(import.meta.dir, "isolated-test-guard.ts"), "--max-concurrency", "1", runner], {
      env: { ...process.env, HOME: home, OPENSELECT_DB_PATH: join(home, "test.sqlite"), OPENSELECT_CHATGPT_PROXY: "", OPENSELECT_CHATGPT_ISSUER: "", OPENSELECT_ISOLATED_SUITE: name },
      stdout: "pipe", stderr: "pipe",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const status = await Promise.race([child.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => { child.kill(); reject(new Error(`${name} timed out`)); }, 90_000); })]);
      const [stdout, stderr] = await output;
      const combined = stdout + stderr;
      const match = combined.match(/Ran (\d+) tests? across/);
      if (status !== 0 || !match || Number(match[1]) < minimum) throw new Error(`${name}: exit=${status}, expected at least ${minimum} tests\n${combined}`);
      console.log(`[isolated] ${name}: ${match[1]} tests passed`);
      expect(Number(match[1])).toBeGreaterThanOrEqual(minimum);
    } finally {
      if (timer) clearTimeout(timer);
      if (child.exitCode === null) { child.kill(); await child.exited; }
      rmSync(home, { recursive: true, force: true });
    }
  }, 100_000);
}
