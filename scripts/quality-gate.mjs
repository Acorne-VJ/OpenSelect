import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [mode, ...input] = process.argv.slice(2);
const files = input[0] === "--" ? input.slice(1) : input;
const usage = "Usage: bun run fmt:check|lint <file.ts|file.js> [...files]";

if (!["fmt", "lint"].includes(mode) || files.length === 0) {
  console.error(usage);
  process.exit(2);
}

for (const file of files) {
  if (file.startsWith("-") || !/\.[cm]?[jt]sx?$/i.test(file)) {
    console.error(`${usage}\nInvalid file argument: ${file}`);
    process.exit(2);
  }
  try {
    if (!statSync(file).isFile()) throw new Error("not a regular file");
  } catch (error) {
    console.error(`Cannot check ${file}: ${error.message}`);
    process.exit(2);
  }
}

async function waitForLoad() {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (loadavg()[0] > 32) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      console.error("load1 remained above 32 for 20 minutes; remaining files not checked");
      process.exit(75);
    }
    console.error(`load1 above 32; waiting up to ${Math.ceil(remaining / 1000)} seconds`);
    await delay(Math.min(15_000, remaining));
  }
}

const biome = path.join(root, "node_modules", ".bin", "biome");
let failed = false;
for (const file of files) {
  await waitForLoad();
  const result = spawnSync(
    "nice",
    [
      "-n",
      "10",
      biome,
      "ci",
      "--threads=4",
      `--config-path=${root}`,
      `--formatter-enabled=${mode === "fmt"}`,
      `--linter-enabled=${mode === "lint"}`,
      "--assist-enabled=false",
      "--colors=off",
      "--max-diagnostics=none",
      path.resolve(file),
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) console.error(`Could not run Biome: ${result.error.message}`);
  if (result.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;
