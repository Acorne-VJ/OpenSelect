import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home=mkdtempSync(join(tmpdir(),"openselect-trace-isolated-"));
if (!home.startsWith(join(tmpdir(),"openselect-trace-isolated-"))) throw new Error("isolated home required");
process.env.HOME=home;
process.env.OPENSELECT_DB_PATH=join(home,"old.sqlite");
if (!process.env.OPENSELECT_DB_PATH.startsWith(home+"/")) throw new Error("isolated DB required");
const old=new Database(process.env.OPENSELECT_DB_PATH);
old.exec(`CREATE TABLE request_traces (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, path TEXT, state TEXT, status INTEGER, duration_ms INTEGER, attempts INTEGER, final_provider TEXT, final_model TEXT, first_content_ms INTEGER, generation_ms INTEGER, retry_ms INTEGER);
CREATE TABLE request_attempts (trace_id TEXT NOT NULL, ordinal INTEGER NOT NULL, started_at INTEGER, provider TEXT, model TEXT, account_id TEXT, header_status INTEGER, header_ms INTEGER, PRIMARY KEY(trace_id,ordinal));
INSERT INTO request_traces(id,started_at) VALUES ('old',1);
INSERT INTO request_attempts(trace_id,ordinal) VALUES ('old',1);`);
old.close();
const { getDb }=await import("../src/db");
const { withRequestTrace, tracedFetch, readTraces, setCustomRouteTraceMetadata, recordCustomAttemptFailure }=await import("../src/request_trace");
const { withCustomRouteTraceContext }=await import("../src/custom_route_trace_context");

test("migration retains historical rows and leaves new fields null",()=>{
  const db=getDb();
  expect(db.query("SELECT route_id,route_version FROM request_traces WHERE id='old'").get()).toEqual({route_id:null,route_version:null});
  expect(db.query("SELECT candidate_id,failure_scope,failure_reason FROM request_attempts WHERE trace_id='old'").get()).toEqual({candidate_id:null,failure_scope:null,failure_reason:null});
});

test("concurrent requests preserve independent route and candidate snapshots",async()=>{
  const saved=globalThis.fetch;
  globalThis.fetch=(async()=>{await Bun.sleep(3);return new Response("ok");}) as unknown as typeof fetch;
  try {
    const run=(id:string,version:number) => withRequestTrace(new Request("http://localhost/v1/messages",{method:"POST"}),async()=>{
      setCustomRouteTraceMetadata(`my/${id}`,version);
      return withCustomRouteTraceContext({routeId:`my/${id}`,version,candidateId:id},()=>tracedFetch("http://localhost/mock",{}, {provider:"zai",model:id,accountId:id}));
    });
    const [a,b]=await Promise.all([run("a",1),run("b",2)]);
    const ra=readTraces(a.headers.get("x-openselect-request-id")!) as any;
    const rb=readTraces(b.headers.get("x-openselect-request-id")!) as any;
    expect(ra.attempts[0]).toMatchObject({route_id:"my/a",route_version:1,candidate_id:"a"});
    expect(rb.attempts[0]).toMatchObject({route_id:"my/b",route_version:2,candidate_id:"b"});
    await Promise.all([a.text(),b.text()]);
  } finally { globalThis.fetch=saved; }
});

test("records exact candidate snapshots and sanitized failure metadata",async()=>{
  const saved=globalThis.fetch;
  globalThis.fetch=(async()=>new Response("ignored secret",{status:503})) as unknown as typeof fetch;
  try {
    const response=await withRequestTrace(new Request("http://localhost/v1/messages",{method:"POST"}),async()=>{
      setCustomRouteTraceMetadata("my/a",7);
      return withCustomRouteTraceContext({routeId:"my/a",version:7,candidateId:"first"},async()=>{
        const upstream=await tracedFetch("http://localhost/mock",{}, {provider:"zai",model:"m",accountId:"a"});
        recordCustomAttemptFailure("transient",upstream.status);
        return upstream;
      });
    });
    const id=response.headers.get("x-openselect-request-id")!;
    await response.text();
    const detail=readTraces(id) as any;
    expect(detail.traces[0].route_id).toBe("my/a");
    expect(detail.traces[0].route_version).toBe(7);
    expect(detail.attempts[0]).toMatchObject({candidate_id:"first",route_id:"my/a",route_version:7,account_id:"a",failure_scope:"transient",failure_reason:"HTTP 503"});
    expect(JSON.stringify(detail)).not.toContain("ignored secret");
  } finally {globalThis.fetch=saved;}
});
