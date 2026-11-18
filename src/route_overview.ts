import { CONTEXT_PROFILE_CSS, CONTEXT_PROFILE_SCRIPT } from "./context_profile_view";

/** Shared, read-only view of one completed request trace. */
export const ROUTE_OVERVIEW_CSS = `
${CONTEXT_PROFILE_CSS}
  .route-overview { margin: 22px 0 28px; border-top: 1px solid #40516a; border-bottom: 1px solid #28374a; padding: 22px 0 24px; color: #e6edf6; }
  .route-overview__head { display:flex; align-items:flex-end; justify-content:space-between; gap:20px; flex-wrap:wrap; margin-bottom:20px; }
  .route-overview__eyebrow { color:#91abc5; font:600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing:.12em; text-transform:uppercase; }
  .route-overview__head h2 { color:#f2f6fa; font-size:24px; line-height:1.25; margin:6px 0 3px; letter-spacing:-.03em; }
  .route-overview__caption, .route-overview__meta { color:#acbacb; font-size:13px; line-height:1.5; }
  .route-overview__tools { display:flex; align-items:center; gap:14px; flex-wrap:wrap; }
  .route-overview__button { min-height:44px; padding:0 16px; background:#1a2a3a; border:1px solid #49647d; border-radius:6px; color:#f2f6fa; font:inherit; font-size:14px; font-weight:600; cursor:pointer; }
  .route-overview__button:hover { background:#253b50; }
  .route-overview :focus-visible { outline:2px solid #86b7ff; outline-offset:3px; }
  .route-overview__body { background:#111c27; border-left:3px solid #7db9d4; padding:22px 24px; }
  .route-overview__statusline { display:flex; align-items:center; gap:10px 20px; flex-wrap:wrap; color:#b3c0cf; font-size:13px; }
  .route-overview__status { font-size:15px; font-weight:700; color:#c7e6f1; }
  .route-overview__status--bad { color:#ff9994; }
  .route-overview__route-label { margin:25px 0 10px; color:#a9b9c9; font-size:12px; letter-spacing:.04em; }
  .route-overview__path { display:flex; align-items:stretch; flex-wrap:wrap; gap:8px 0; }
  .route-overview__node { min-width:0; max-width:100%; flex:1 1 150px; }
  .route-overview__node + .route-overview__node { border-left:1px solid #40516a; padding-left:20px; margin-left:20px; }
  .route-overview__node span { display:block; color:#acbacb; font-size:12px; }
  .route-overview__node strong { display:block; margin-top:3px; font-size:clamp(17px, 1.7vw, 23px); line-height:1.25; overflow-wrap:anywhere; font-weight:650; }
  .route-overview__id { margin-top:20px; color:#aebdcb; font:12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap:anywhere; }
  .route-overview__usage { margin-top:12px; color:#d2dde8; font-size:13px; line-height:1.6; }
  .route-overview__details { margin:18px 0 0; padding-top:14px; border-top:1px solid #344457; color:#c0cedb; font-size:13px; }
  .route-overview__details summary { color:#a9d8ee; font-size:14px; font-weight:600; padding:5px 0; }
  .route-overview__facts { margin:10px 0; line-height:1.8; overflow-wrap:anywhere; }
  .route-overview__attempts { list-style:none; padding:0; margin:10px 0; }
  .route-overview__attempts li { display:grid; grid-template-columns:3em minmax(0,1fr); gap:8px; padding:10px 0; border-top:1px solid #29394b; line-height:1.6; overflow-wrap:anywhere; }
  .route-overview__attempts b { color:#ebf1f7; }
  .route-overview__empty { color:#c0cedb; font-size:15px; line-height:1.7; }
  .route-overview__log { display:inline-block; padding:8px 0; color:#a9d8ee; font-size:13px; }
  .secondary-disclosure { margin:14px 0; border-top:1px solid #28374a; padding-top:12px; }
  .secondary-disclosure > summary { cursor:pointer; padding:8px 0; color:#c7d3e3; font-size:15px; font-weight:600; }
  .secondary-disclosure > summary:focus-visible { outline:2px solid #86b7ff; outline-offset:3px; }
  @media (max-width:620px) {
    .route-overview { margin:12px 0 18px; padding:12px 0 16px; }
    .route-overview__head { gap:8px; margin-bottom:10px; }
    .route-overview__eyebrow { display:none; }
    .route-overview__head h2 { font-size:21px; margin:0 0 2px; }
    .route-overview__caption, .route-overview__meta { font-size:12px; }
    .route-overview__tools { gap:8px; }
    .route-overview__button { min-height:36px; padding:0 12px; }
    .route-overview__body { padding:14px 12px; }
    .route-overview__statusline { gap:4px 12px; font-size:12px; }
    .route-overview__status { font-size:14px; }
    .route-overview__route-label { margin:12px 0 6px; }
    .route-overview__path { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 12px; }
    .route-overview__node + .route-overview__node { border:0; margin:0; padding:0; }
    .route-overview__node:last-child { grid-column:1 / -1; }
    .route-overview__node strong { font-size:15px; }
  }
`;

export const ROUTE_OVERVIEW_HTML = `
  <section class="route-overview" id="routeOverviewSection" data-view="dashboard" aria-label="最近已结束请求">
    <div class="route-overview__head">
      <div><div class="route-overview__eyebrow">REQUEST TRACE / 01</div><h2 id="routeOverviewTitle">最近已结束请求</h2><div class="route-overview__caption" id="routeOverviewCaption">本机最近 30 条追踪 · 按开始时间选择 · 不是实时线路</div></div>
      <div class="route-overview__tools"><span class="route-overview__meta" id="routeOverviewMeta" role="status"></span><button type="button" class="route-overview__button" id="routeOverviewRefresh">刷新</button></div>
    </div>
    <div id="routeOverviewContent" aria-live="polite"><div class="route-overview__empty">读取请求追踪中…</div></div>
  </section>
`;

// The log page and overview share the same recorded-state wording.
const TRACE_STATUS_JS = `
function routeTraceStatus(t){
  var ended=t.state==='complete', failed=t.state==='failed', cancelled=t.state==='cancelled';
  var lifecycle=ended?osT('传输：已结束','Transport: ended'):failed?osT('传输：失败','Transport: failed'):cancelled?osT('传输：已取消','Transport: cancelled'):osT('传输：结束状态未知','Transport: end state unknown');
  var code=typeof t.status==='number' && t.status>=100 && t.status<=599?t.status:null;
  var response=code==null?osT('响应：未记录','Response: not recorded'):osT('响应：','Response: ')+(code>=400?osT('失败 · ','failed · '):'')+'HTTP '+code;
  return {lifecycle:lifecycle,response:response,transportBad:failed||cancelled,responseBad:code>=400};
}
`;

/** Apply shared status wording to the existing request-log trace renderer. */
export function requestLogWithTraceStatus(html: string): string {
  return html
    .replace("function loadTraces(){", TRACE_STATUS_JS + "\nfunction loadTraces(){")
    .replace(
      "esc(t.state)+' '+esc(t.status||'')",
      "esc(routeTraceStatus(t).lifecycle+' · '+routeTraceStatus(t).response+' · '+osT('客户端验收未知','Client acceptance unknown'))",
    );
}

export const ROUTE_OVERVIEW_SCRIPT = String.raw`<script id="route-overview-script">
(function(){
${TRACE_STATUS_JS}
  if(typeof location !== 'undefined' && location.pathname !== '/' && location.pathname !== '/index.html' && location.pathname !== '/routes') return;
  var content=document.getElementById('routeOverviewContent'), meta=document.getElementById('routeOverviewMeta'), button=document.getElementById('routeOverviewRefresh');
  if(!content || !meta || !button) return;
  var title=document.getElementById('routeOverviewTitle'), caption=document.getElementById('routeOverviewCaption'), section=document.getElementById('routeOverviewSection');
  if(title) title.textContent=osT('最近已结束请求','Latest ended request');
  if(section) section.setAttribute('aria-label',osT('最近已结束请求','Latest ended request'));
  if(caption) caption.textContent=osT('本机最近 30 条追踪 · 按开始时间选择 · 不是实时线路','Latest 30 local traces · ordered by start time · not a live route');
  var copy={s1StatsSummary:['概览统计','Overview statistics'],s1AccountsSummary:['账号池与管理','Accounts and management'],s1AdviceSummary:['建议线路（非实际请求）','Suggested route (not an actual request)'],s1ModelsSummary:['模型可用性与价格对比','Model availability and pricing'],s1BindingsSummary:['账号选择与会话绑定','Account selection and session bindings'],s1HistorySummary:['请求与切换统计','Request and switch statistics'],s1PrioritySummary:['线路优先级与保存','Route priority and saving'],s1CapabilitiesSummary:['能力矩阵（参考信息）','Capability matrix (reference)'],s1PreviewSummary:['线路预览（只读，非实际请求）','Route preview (read-only, not an actual request)'],s1AdvancedSummary:['建议、排行与高级信息','Suggestions, rankings and advanced information'],s1RoutesTitle:['线路','Routes'],s1RoutesSubtitle:['查看最近请求，管理后续请求的线路策略','Inspect the latest request and manage routes for future requests']};
  Object.keys(copy).forEach(function(id){var el=document.getElementById(id);if(el) el.textContent=osT(copy[id][0],copy[id][1]);});
  if(typeof location !== 'undefined' && location.pathname === '/routes'){
    var priEl=document.getElementById('s1PrioritySummary'), prvEl=document.getElementById('s1PreviewSummary');
    if(priEl && priEl.parentElement){
      priEl.parentElement.open=true;
      if(section && section.parentNode && priEl.parentElement !== section.previousElementSibling){
        try{ section.parentNode.insertBefore(priEl.parentElement, section); }catch(e){}
      }
      if(!document.getElementById('canvasJumpBanner') && document.createElement){
        try{
          var jump=document.createElement('div');
          jump.id='canvasJumpBanner';
          jump.style.cssText='margin:0 0 14px;padding:10px 14px;border-radius:9px;background:#132236;border:1px solid #2e4b73;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:13px;color:#c9dcf5';
          jump.innerHTML='<span>'+osT('💡 想用更直观的横向卡片画布调整 coding-auto 与多模型主备？','💡 Prefer a visual horizontal card canvas for coding-auto and custom pipelines?')+'</span><a class="btn primary" href="/my-models" style="text-decoration:none">'+osT('打开可视化模型画布 →','Open visual model canvas →')+'</a>';
          if(section && section.parentNode) section.parentNode.insertBefore(jump, priEl.parentElement);
        }catch(e){}
      }
    }
    if(prvEl && prvEl.parentElement) prvEl.parentElement.open=true;
  }
  button.textContent=osT('刷新','Refresh');
  var generation=0, lastSuccess=null, hasResult=false;
  function esc(value){return String(value==null?'':value).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function time(value){var d=new Date(value);return value!=null && !isNaN(d.getTime()) ? d.toLocaleString(osLang==='en'?'en-US':'zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : osT('时间未记录','Time not recorded');}
  function duration(value){return typeof value==='number' && isFinite(value) && value>=0 ? (value/1000).toFixed(value<10000?2:1)+'s' : osT('未记录','Not recorded');}
  function known(value){return value==null || value==='' ? osT('未记录','Not recorded') : String(value);}
  function clientProtocol(path){
    if(typeof path!=='string') return osT('未记录','Not recorded');
    if(/\/messages\/?$/.test(path)) return 'Messages';
    if(/\/chat\/completions\/?$/.test(path)) return 'Chat Completions';
    if(/\/responses\/?$/.test(path)) return 'Responses';
    if(/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(path)) return 'Gemini';
    return osT('未记录','Not recorded');
  }
  function number(v){return typeof v==='number' && isFinite(v) && v>=0 ? v.toLocaleString(osLang==='en'?'en-US':'zh-CN') : null;}
${CONTEXT_PROFILE_SCRIPT}
  function usageSummary(u){
    if(!u || u.completeness==='ambiguous') return '';
    var fields=[['inputTokens',osT('输入','Input')],['outputTokens',osT('输出','Output')],['cacheReadTokens',osT('缓存读取','Cache read')],['cacheWriteTokens',osT('缓存写入','Cache write')]];
    var parts=fields.filter(function(f){return typeof u[f[0]]==='number' && u[f[0]]>0 && isFinite(u[f[0]]);}).map(function(f){return f[1]+' '+number(u[f[0]]);});
    if(!parts.length) return '';
    return '<div class="route-overview__usage">'+esc(osT('本次请求 Token','Request tokens'))+' · '+esc(parts.join(' · '))+' <span class="route-overview__caption">('+esc(u.provenance==='estimated'?osT('估算','Estimated'):osT('来源未知','Source unknown'))+')</span></div>';
  }
  function usageDetail(u){
    if(!u) return osT('本次用量未记录','Request usage not recorded');
    if(u.completeness==='ambiguous') return osT('本次用量归属不明确，未合计','Request usage is ambiguous; not summed');
    var fields=[['inputTokens',osT('输入','Input')],['outputTokens',osT('输出','Output')],['cacheReadTokens',osT('缓存读取','Cache read')],['cacheWriteTokens',osT('缓存写入','Cache write')]];
    var parts=fields.map(function(f){var n=number(u[f[0]]); return f[1]+' '+(n==null?osT('未记录','Not recorded'):n+(u[f[0]]===0?osT('（可能为默认值）',' (may be a default)'):''));});
    return osT('本次请求 Token：','Request tokens: ')+parts.join(' · ')+' · '+(u.provenance==='estimated'?osT('估算','Estimated'):osT('来源未知','Source unknown'))+osT('；缓存与输入是否重叠未知，费用未记录','; cache/input overlap unknown; cost not recorded');
  }
  function attemptReason(a){
    var reason=typeof a.failure_reason==='string'?a.failure_reason:'';
    if(/^HTTP [1-5][0-9][0-9]$/.test(reason)) return reason;
    if(reason==='network error') return osT('网络错误','Network error');
    if(reason==='stream interrupted') return osT('流中断','Stream interrupted');
    return '';
  }
  function account(id, labels){return id==null || id==='' ? osT('未记录','Not recorded') : (labels[id] || String(id));}
  function render(t, detail, labels){
    var attempts=detail.attempts.slice().sort(function(a,b){return Number(a.ordinal)-Number(b.ordinal);});
    var last=attempts.length?attempts[attempts.length-1]:null, status=routeTraceStatus(t);
    var node=function(label,value){return '<div class="route-overview__node"><span>'+esc(label)+'</span><strong>'+esc(known(value))+'</strong></div>';};
    var route=last ? '<div class="route-overview__path">'+node(osT('提供商','Provider'),last.provider)+node(osT('模型','Model'),last.model)+node(osT('账号','Account'),account(last.account_id,labels))+'</div>' : '<div class="route-overview__empty">'+esc(osT('未记录尝试','No attempts recorded'))+'</div>';
    var rows=attempts.map(function(a){
      var hs=typeof a.header_status==='number' && a.header_status>0 ? 'HTTP '+a.header_status : osT('响应头未记录','Response headers not recorded');
      var reason=attemptReason(a); if(reason===hs) reason='';
      return '<li><b>#'+esc(a.ordinal)+'</b><div><b>'+esc(known(a.provider))+' / '+esc(known(a.model))+'</b> · '+esc(account(a.account_id,labels))+'<br>'+esc(time(a.started_at))+' · '+esc(osT('上游','Upstream')+' '+hs)+(a.header_status>=400?' '+esc(osT('（失败）','(failed)')):'')+(reason?' · '+esc(osT('记录的失败原因：','Recorded failure reason: ')+reason):'')+'</div></li>';
    }).join('');
    return '<div class="route-overview__body">'
      +'<div class="route-overview__statusline"><span class="route-overview__status'+(status.transportBad?' route-overview__status--bad':'')+'">'+esc(status.lifecycle)+'</span><span class="route-overview__status'+(status.responseBad?' route-overview__status--bad':'')+'">'+esc(status.response)+'</span><span>'+esc(osT('客户端验收未知','Client acceptance unknown'))+'</span><span>'+esc(osT('开始','Started')+' '+time(t.started_at))+'</span><span>'+esc(osT('耗时','Duration')+' '+duration(t.duration_ms))+'</span></div>'
      +'<div class="route-overview__route-label">'+esc(osT('本次最后尝试','Last attempt for this request')+(attempts.length?' · '+attempts.length+osT(' 次尝试',' attempts'):''))+'</div>'+route
      +usageSummary(detail.usage)
      +'<details class="route-overview__details"><summary>'+esc(osT('查看详情与尝试链','View details and attempts'))+'</summary>'
      +'<div class="route-overview__id">TRACE / '+esc(t.id)+'</div>'
      +'<div class="route-overview__facts">'+esc(osT('客户端验收未知；上游响应头不代表客户端验收。','Client acceptance unknown; upstream headers do not establish acceptance.'))+'<br>'
      +esc(osT('未记录选择原因','Selection reason not recorded'))+'<br>'+esc(osT('是否回退：未知（未记录）','Fallback: unknown (not recorded)'))+'<br>'
      +esc(osT('客户端协议：','Client protocol: ')+clientProtocol(t.path))+esc(osT(' · 上游协议：未记录',' · Upstream protocol: not recorded'))+'<br>'
      +esc(osT('自定义逻辑线路：','Custom logical route: ')+known(t.route_id))+'<br>'+esc(usageDetail(detail.usage))+'</div>'
      +renderContextProfile(detail.contextProfile)
      +'<div>'+esc(osT('尝试链（观察记录）','Attempt chain (observed records)'))+'</div>'
      +(rows?'<ol class="route-overview__attempts">'+rows+'</ol>':'<p>'+esc(osT('未记录尝试','No attempts recorded'))+'</p>')
      +'<a class="route-overview__log" href="/requests">'+esc(osT('打开请求日志 →','Open request log →'))+'</a></details></div>';
  }
  function get(path){return fetch(path).then(function(r){if(!r.ok) throw new Error('http');return r.json();});}
  function success(){lastSuccess=Date.now();hasResult=true;meta.textContent=osT('上次查询 ','Last queried ')+time(lastSuccess)+osT(' · 手动刷新',' · Manual refresh');}
  function load(){
    var token=++generation;
    Promise.all([get('/api/traces'),get('/api/state?view=dashboard').catch(function(){return {accounts:[]};})]).then(function(results){
      if(token!==generation) return;
      var list=results[0]; if(!list || !Array.isArray(list.traces)) throw new Error('invalid list');
      var traces=list.traces.filter(function(t){return t && typeof t.id==='string' && ['complete','failed','cancelled'].indexOf(t.state)>=0;}).sort(function(a,b){return Number(b.started_at)-Number(a.started_at);});
      if(!traces.length){content.innerHTML='<div class="route-overview__body route-overview__empty">'+esc(osT('暂无可展示的已结束追踪','No ended traces available in this window'))+'</div>';success();return;}
      var selected=traces[0], labels={};
      (Array.isArray(results[1].accounts)?results[1].accounts:[]).forEach(function(a){if(a && typeof a.id==='string' && typeof a.label==='string' && a.label) labels[a.id]=a.label;});
      return get('/api/traces?id='+encodeURIComponent(selected.id)).then(function(detail){
        if(token!==generation) return;
        if(!detail || !Array.isArray(detail.traces) || detail.traces.length!==1 || detail.traces[0].id!==selected.id || !Array.isArray(detail.attempts)) throw new Error('trace mismatch');
        var actual=detail.traces[0];
        if(['complete','failed','cancelled'].indexOf(actual.state)<0) throw new Error('trace not ended');
        content.innerHTML=render(actual,detail,labels);success();
      });
    }).catch(function(){
      if(token!==generation) return;
      if(!hasResult) content.innerHTML='<div class="route-overview__body route-overview__empty">'+esc(osT('读取失败，请刷新重试','Could not load traces; refresh to retry'))+'</div>';
      meta.textContent=osT('刷新失败','Refresh failed')+(lastSuccess==null?'':osT(' · 上次查询 ',' · Last queried ')+time(lastSuccess));
    });
  }
  button.addEventListener('click',load);load();
})();
</script>`;
