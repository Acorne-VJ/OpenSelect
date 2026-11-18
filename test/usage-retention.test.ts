import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "openselect-home-usageret-"));
process.env.OPENSELECT_DB_PATH = join(process.env.HOME, "usage-retention.sqlite");

const { getDb, pruneUsageSnapshots } = await import("../src/db");

test("usage_snapshots 分级保留", () => {
  const H = 3600_000;
  const now = Math.floor(Date.now() / H) * H + 30 * 60_000;
  const db = getDb();
  const ins = (acc: string, ts: number) =>
    db.query(`INSERT INTO usage_snapshots (account_id, ts, rolling_pct) VALUES (?1, ?2, 1)`).run(acc, ts);
  const day3 = Math.floor((now - 3 * 24 * H) / H) * H;
  for (const m of [1, 2, 3]) ins("a", day3 + m * 60_000);
  ins("b", day3 + 4 * 60_000); // 另一账号同小时独立保留
  for (const m of [10, 20, 30]) ins("a", now - H + m * 1000);
  ins("a", now - 100 * 24 * H);

  pruneUsageSnapshots(now);

  const rows = db.query(`SELECT account_id, ts FROM usage_snapshots ORDER BY ts`).all() as Array<{ account_id: string; ts: number }>;
  const old3 = rows.filter((r) => r.ts < now - 48 * H);
  expect(old3.length).toBe(2);
  expect(old3.find((r) => r.account_id === "a")!.ts).toBe(day3 + 3 * 60_000);
  expect(rows.filter((r) => r.ts >= now - 2 * H).length).toBe(3);
  expect(rows.some((r) => r.ts < now - 90 * 24 * H)).toBe(false);
  expect(rows.length).toBe(5);
});
