import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "openselect-catalog-startup-"));
  mkdirSync(join(home, ".openselect"));
  const account = { id: "cg", label: "cg", integration: "chatgpt", key: "test", enabled: true, addedAt: 0,
    oauth: { accountId: "fake", accessToken: "test", refreshToken: "test", expiresAt: Date.now() + 86400000 } };
  return { home, account };
}

test("启动不等待慢 ChatGPT 模型发现，发现完成后客户端可见", async () => {
  const { home, account } = fixture();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let discoveries = 0;
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (new URL(req.url).pathname === "/models") {
      discoveries++;
      await gate;
      return Response.json({ models: [{ slug: "startup-model", visibility: "list" }] });
    }
    return Response.json({});
  } });
  const reservation = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = reservation.port;
  reservation.stop(true);
  const preload = join(home, "mock.ts");
  writeFileSync(preload, `const original=globalThis.fetch; globalThis.fetch=((url,init)=>{const u=String(url);return original('http://127.0.0.1:${mock.port}/'+(u.includes('/codex/models?')?'models':'usage'));}) as typeof fetch;`);
  writeFileSync(join(home, ".openselect/config.json"), JSON.stringify({ version: 1,
    proxy: { host: "127.0.0.1", port }, dashboard: { host: "127.0.0.1", port: 0 },
    monitor: { pollSec: 3600 }, opencode: { autoActivate: false }, accounts: [account] }));
  const child = Bun.spawn([process.execPath, "--preload", preload, "src/cli.ts", "serve", "--proxy-only"], {
    env: { ...process.env, HOME: home, OPENSELECT_DB_PATH: join(home, "test.sqlite") }, stdout: "pipe", stderr: "pipe",
  });
  let output = "";
  const pump = (async () => { for await (const chunk of child.stdout) output += new TextDecoder().decode(chunk); })();
  const err = new Response(child.stderr).text();
  try {
    const deadline = Date.now() + 5000;
    while (!output.includes("✓ 代理") && Date.now() < deadline && child.exitCode == null) await Bun.sleep(20);
    expect(output).toContain("✓ 代理");
    // 远程模型仍被 gate 阻塞；启动监听日志已经产生。
    release();
    const response = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(3000) });
    const body = await response.json() as { data: Array<{ id: string }> };
    expect(body.data.some((model) => model.id === "chatgpt/startup-model")).toBe(true);
    const discoveryDeadline = Date.now() + 2000;
    while (!discoveries && Date.now() < discoveryDeadline) await Bun.sleep(10);
    expect(discoveries).toBe(1);
  } finally {
    release(); child.kill(); await child.exited; await pump; await err; mock.stop(true);
  }
}, 10000);

test("目录单飞、失败保留三家模型、到期重试并更新共享对象", async () => {
  const { home, account } = fixture();
  writeFileSync(join(home, ".openselect/config.json"), JSON.stringify({ version: 1, accounts: [account,
    { id: "ol", integration: "ollama", enabled: true, key: "test" },
    { id: "od", integration: "opendesign", enabled: true, key: "test" },
  ] }));
  const script = `
    import { strict as assert } from 'node:assert';
    let fail='', cgCalls=0;
    globalThis.fetch=async(url)=>{
      const u=String(url);
      if((fail==='cg' && u.includes('/codex/models?')) || (fail==='others' && !u.includes('/codex/models?'))) return new Response('',{status:503});
      if(u.includes('/api/tags')) return Response.json({models:[{name:'ollama-test'}]});
      if(u.includes('/v1/models')) return Response.json({data:[{id:'opendesign-test'}]});
      cgCalls++; await Bun.sleep(30);
      return Response.json({models:[{slug:'gpt-test',visibility:'list'}]});
    };
    const {loadCatalog,loadLocalCatalog}=await import(${JSON.stringify(resolve("src/catalog.ts"))});
    const local=await loadLocalCatalog();
    assert.ok(Object.keys(local.models).length>0);
    const [a,b]=await Promise.all([loadCatalog(),loadCatalog()]);
    assert.equal(cgCalls,1); assert.equal(a,b); assert.equal(a,local);
    for(const id of ['ollama/ollama-test','opendesign/opendesign-test','chatgpt/gpt-test']) assert.ok(local.models[id]);
    // 成功目录永久缓存；先在新模块实例模拟首轮失败，再恢复并验证到期重试。
    fail='cg';
    const fresh=await import(${JSON.stringify(resolve("src/catalog.ts") + "?failed")});
    const incomplete=await fresh.loadCatalog();
    assert.ok(Object.keys(incomplete.models).length>0);
    assert.ok(incomplete.models['ollama/ollama-test']);
    assert.ok(incomplete.models['opendesign/opendesign-test']);
    assert.ok(!incomplete.models['chatgpt/gpt-test']);
    fail='others';
    const now=Date.now; Date.now=()=>now()+61000;
    const recovered=await fresh.loadCatalog();
    assert.equal(recovered,incomplete);
    for(const id of ['ollama/ollama-test','opendesign/opendesign-test','chatgpt/gpt-test']) assert.ok(recovered.models[id]);
    console.log('ok');
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, HOME: home, OPENSELECT_DB_PATH: join(home, "test.sqlite") }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(err).toBe(""); expect(code).toBe(0); expect(out).toContain("ok");
}, 10000);
