import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";

const home=mkdtempSync(join(tmpdir(),"openselect-usage-details-"));
if (!home.startsWith(join(tmpdir(),"openselect-usage-details-"))) throw new Error("isolated home required");
process.env.HOME=home;
process.env.OPENSELECT_DB_PATH=join(home,"data.sqlite");
if (!process.env.OPENSELECT_DB_PATH.startsWith(home+"/")) throw new Error("isolated DB required");
const { getDb, logRequest }=await import("../src/db");
const { readTraces, withRequestTrace }=await import("../src/request_trace");
const { tapUsageStream }=await import("../src/tokens");
const { requestsPage }=await import("../src/logs");
const { updateRequestTokens }=await import("../src/db");
const responseFor=async (usage: object | null) => {
  const source=Response.json({model:"mock",...(usage ? {usage} : {})});
  const res=await withRequestTrace(new Request("http://localhost/v1/messages",{method:"POST"}),async()=>{
    const id=logRequest({ts:Date.now(),sessionId:null,model:"my/test",family:"anthropic",accountId:"a",status:200,attempts:1,latencyMs:0,error:null,path:"/v1/messages"})!;
    return new Response(tapUsageStream(source.body!, u=>updateRequestTokens(id,u)),{status:200});
  });
  const id=res.headers.get("x-openselect-request-id")!;
  return {res,id};
};

test("mock response usage 12/7 appears on trace and request details",async()=>{
  const {res,id}=await responseFor({input_tokens:12,output_tokens:7});
  await res.text();
  const detail=readTraces(id) as any;
  expect(detail.usage).toMatchObject({inputTokens:12,outputTokens:7,completeness:"unknown",provenance:"unknown"});
  const html=requestsPage();
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts.length).toBeGreaterThan(0);
  for (const item of scripts) expect(() => new Script(item[1]!)).not.toThrow();
  const script=html.slice(html.indexOf("function usageText("),html.indexOf("function loadTraces()"));
  const format=new Function("osT",script+";return usageText;")((zh:string)=>zh);
  const rendered=format(detail.usage);
  expect(rendered).toContain("输入 12");
  expect(rendered).toContain("输出 7");
  expect(rendered).toContain("完整性未知");
  expect(format({inputTokens:0,outputTokens:0,cacheReadTokens:null,cacheWriteTokens:0,totalTokens:0,completeness:"unknown",provenance:"unknown"})).toContain("输入 0");
  expect(format({inputTokens:null,outputTokens:null,completeness:"unknown",provenance:"unknown"})).toContain("输入 未记录");
});

test("local mock provider 12/7 is visible through its trace",async()=>{
  const server=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>Response.json({type:"message",role:"assistant",content:[],usage:{input_tokens:12,output_tokens:7}})});
  try {
    const { defaultConfig }=await import("../src/config");
    const { Runtime }=await import("../src/state");
    const { handleProxyRequest }=await import("../src/proxy");
    const cfg=defaultConfig();
    cfg.accounts=[{id:"a",label:"a",integration:"zai",key:"test-only",enabled:true,addedAt:0,baseUrl:`http://127.0.0.1:${server.port}`}];
    const runtime=new Runtime(cfg,{models:{},limits:{}});
    const response=await handleProxyRequest(runtime,new Request("http://localhost/v1/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"zai/glm-5.3-flash",max_tokens:32,messages:[{role:"user",content:"hello"}]})}));
    const id=response.headers.get("x-openselect-request-id")!;
    await response.text();
    expect((readTraces(id) as any).usage).toMatchObject({inputTokens:12,outputTokens:7,completeness:"unknown",provenance:"unknown"});
  } finally { server.stop(true); }
});

test("missing usage and zero recorded usage stay distinct",async()=>{
  const noRow=await withRequestTrace(new Request("http://localhost/v1/messages",{method:"POST"}),async()=>new Response("ok"));
  const noRowId=noRow.headers.get("x-openselect-request-id")!; await noRow.text();
  expect((readTraces(noRowId) as any).usage).toMatchObject({inputTokens:null,outputTokens:null,successfulRecords:0});
  const missing=await responseFor(null); await missing.res.text();
  expect((readTraces(missing.id) as any).usage).toMatchObject({inputTokens:null,outputTokens:null});
  const zero=await responseFor({input_tokens:0,output_tokens:0}); await zero.res.text();
  expect((readTraces(zero.id) as any).usage).toMatchObject({inputTokens:0,outputTokens:0,completeness:"unknown",provenance:"unknown"});
});

test("active and interrupted traces never imply complete usage",async()=>{
  const active=await responseFor({input_tokens:12,output_tokens:7});
  expect((readTraces(active.id) as any).usage).toMatchObject({completeness:"in_progress"});
  await active.res.body!.cancel();
  expect((readTraces(active.id) as any).usage).toMatchObject({completeness:"interrupted"});
});

test("failed attempts are not summed and multiple successful records remain ambiguous",async()=>{
  const response=await withRequestTrace(new Request("http://localhost/v1/messages",{method:"POST"}),async()=>{
    const base={ts:Date.now(),sessionId:null,model:"my/test",family:"anthropic" as const,accountId:"a",attempts:1,latencyMs:0,path:"/v1/messages"};
    logRequest({...base,status:503,error:"failed",inputTokens:100,outputTokens:100});
    logRequest({...base,status:200,error:null,inputTokens:12,outputTokens:7});
    return new Response("ok");
  });
  const id=response.headers.get("x-openselect-request-id")!; await response.text();
  expect((readTraces(id) as any).usage).toMatchObject({inputTokens:12,outputTokens:7});
  const db=getDb();
  db.query("INSERT INTO requests (ts,model,family,account_id,status,attempts,latency_ms,trace_id,input_tokens,output_tokens) VALUES (?,?,?,?,?,?,?,?,?,?)").run(Date.now(),"my/test","anthropic","b",200,1,0,id,3,4);
  expect((readTraces(id) as any).usage).toMatchObject({completeness:"ambiguous",inputTokens:null,outputTokens:null});
});
