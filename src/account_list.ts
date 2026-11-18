/** Account-list presentation for the dashboard; routing and account mutations remain in dashboard.ts. */
export const ACCOUNT_LIST_CSS = `
  #accounts { min-width:0; }
  .provider-cards-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin:18px 0 10px; }
  .provider-cards-head h2 { margin:0; font-size:15px; color:#e6edf3; font-weight:650; }
  .provider-cards-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr)); gap:12px; margin:0 0 18px; }
  .provider-card { background:#131c28; border:1px solid #28374a; border-left:3px solid #238636; border-radius:10px; padding:12px 14px; min-width:0; cursor:pointer; transition:border-color .15s,background .15s; text-align:left; color:inherit; font:inherit; width:100%; }
  .provider-card:hover { background:#182434; border-color:#49647d; }
  .provider-card.is-selected { outline:2px solid #58a6ff; outline-offset:1px; background:#182638; }
  .provider-card--warn { border-left-color:#d29922; }
  .provider-card--bad { border-left-color:#f85149; }
  .provider-card--fallback { border-left-color:#58a6ff; }
  .provider-card__top { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .provider-card__name { font-size:14px; font-weight:650; color:#f0f6fc; overflow-wrap:anywhere; }
  .provider-card__lead { margin-top:7px; font-size:12.5px; color:#c9d1d9; overflow-wrap:anywhere; }
  .provider-card__wins { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; margin-top:8px; }
  .provider-card__win { background:#0d1117; border:1px solid #21262d; border-radius:6px; padding:5px 6px; min-width:0; }
  .provider-card__win-lbl { display:flex; justify-content:space-between; gap:4px; font-size:10.5px; color:#8b949e; }
  .provider-card__win-lbl b { color:#e6edf3; font-weight:600; }
  .provider-card__bar { height:5px; background:#21262d; border-radius:3px; margin-top:4px; overflow:hidden; }
  .provider-card__bar i { display:block; height:100%; border-radius:3px; }
  .provider-card__bar i.green { background:#238636; }
  .provider-card__bar i.amber { background:#9e6a03; }
  .provider-card__bar i.red { background:#da3633; }
  .provider-card__note { margin-top:7px; font-size:11.5px; color:#8b949e; overflow-wrap:anywhere; }
  .account-provider-filter { display:flex; align-items:center; gap:6px; min-width:0; max-width:100%; color:#a8b5c5; font-size:12px; }
  .account-provider-filter select { width:auto; min-width:0; max-width:min(220px,calc(100vw - 105px)); min-height:36px; }
  .account-provider-filter select:focus-visible { outline:2px solid #86b7ff; outline-offset:2px; }
  .account-group { margin:12px 0 18px; border:1px solid var(--line); border-radius:10px; background:rgba(15,22,33,.72); overflow:hidden; }
  .account-group-header { display:flex; align-items:baseline; gap:10px; padding:9px 12px; background:#151f2d; border-bottom:1px solid var(--line); }
  .account-group-header strong { font-size:13px; letter-spacing:.01em; overflow-wrap:anywhere; }
  .account-group-header span { color:#a8b5c5; font-size:12px; }
  .account-column-heads, .account-row { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(0,1.1fr) minmax(0,1.1fr) minmax(0,1.1fr) minmax(0,1.7fr); gap:8px 14px; }
  .account-column-heads { padding:7px 12px; color:#a8b5c5; font-size:11px; border-bottom:1px solid var(--line); }
  .account-row { padding:11px 12px 9px; border-bottom:1px solid rgba(42,58,84,.7); align-items:start; }
  .account-row:last-child { border-bottom:0; }
  .account-row > *, .account-details-body > * { min-width:0; }
  .account-name { font-size:13px; font-weight:650; color:var(--text); overflow-wrap:anywhere; }
  .account-primary { color:var(--text); font-size:12.5px; line-height:1.45; overflow-wrap:anywhere; }
  .account-meta { margin-top:3px; color:#a8b5c5; font-size:11.5px; line-height:1.5; overflow-wrap:anywhere; }
  .account-status.attention .account-primary { color:#f5c36e; }
  .account-status.unavailable .account-primary { color:#ffaaa5; }
  .account-quota.high .account-primary { color:#f5c36e; }
  .account-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
  .account-actions .account-meta { flex-basis:100%; margin:0; }
  .account-actions .btn, .account-actions select { min-height:36px; max-width:100%; }
  .account-actions select { width:auto; min-width:0; }
  .account-details { grid-column:1 / -1; margin:0; color:#a8b5c5; font-size:12px; }
  .account-details > summary { display:list-item; width:max-content; max-width:100%; padding:3px 0; color:#9cb8df; cursor:pointer; }
  .account-details > summary:focus-visible, .account-actions :focus-visible { outline:2px solid #86b7ff; outline-offset:2px; }
  .account-details-body { margin:8px 0 3px; padding:10px 12px; border-left:2px solid #344d6f; background:#101a27; }
  .account-windows { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; }
  .account-window { min-width:0; overflow-wrap:anywhere; }
  .account-window strong { display:block; color:var(--text); font-size:12px; font-weight:600; }
  .account-record { margin-top:10px; overflow-wrap:anywhere; white-space:pre-wrap; }
  .account-record strong { color:#c7d3e3; }
  .account-curve { margin-top:9px; }
  @media (max-width: 840px) {
    .account-column-heads { display:none; }
    .account-row { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 12px; }
    .account-identity, .account-actions, .account-details { grid-column:1 / -1; }
    .account-actions { margin-top:2px; }
    .account-actions .btn, .account-actions select, .account-provider-filter select { min-height:44px; }
    .account-windows { grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr)); }
  }
`;

// Runs inside the existing dashboard script and uses its escaping, localization and action helpers.
export const ACCOUNT_LIST_SCRIPT = String.raw`
function accountListTime(ts){
  if(typeof ts!=="number" || !isFinite(ts) || ts<=0) return osT("未记录","Not recorded");
  var d=new Date(ts);
  return isNaN(d.getTime()) ? osT("未记录","Not recorded") : d.toLocaleString(osLang==="en"?"en-US":"zh-CN",{hour12:false});
}
function accountListPercent(w){
  return w && typeof w.percent==="number" && isFinite(w.percent) && w.percent>=0 ? w.percent : null;
}
function accountListError(text){
  return String(text).replace(/\bBearer\s+[^\s,;]+/gi,"Bearer [hidden]")
    .replace(/\b((?:api[-_ ]?key|access[-_ ]?token|authorization|token)\s*[:=]\s*)[^\s,;]+/gi,"$1[hidden]")
    .replace(/\bsk-[A-Za-z0-9_-]{4,}/g,"[hidden]");
}
function accountListStatus(a){
  var text=osT("可用性未知","Availability unknown"), note="", cls="";
  if(!a.enabled || a.status==="已禁用") { text=osT("已禁用","Disabled"); cls="unavailable"; }
  else if(a.status==="Key 无效") { text=osT("密钥无效","Invalid credential"); cls="unavailable"; }
  else if(a.status==="冷却中") { text=osT("冷却中","Cooling down"); cls="attention"; if(a.cooldownLeftMs>0) note=osT("剩余 ","Remaining ")+dur(a.cooldownLeftMs); }
  else if(a.status==="已限流") { text=osT("限流或额度耗尽","Rate limited or quota exhausted"); cls="attention"; }
  else if(a.status==="仅凭据") { text=osT("仅凭据","Credentials only"); cls=""; }
  else if(a.status==="正常" && a.integration==="opendesign") { text=osT("无已知异常","No known issue"); note=osT("上游可用性未验证","Upstream availability not verified"); }
  else if(a.status==="正常") note=osT("状态：无已知异常","Status: no known issue");
  else if(a.status==="接近阈值") note=osT("状态：接近额度阈值","Status: near quota threshold");
  var time=osT("状态时间未记录","Status time not recorded");
  return '<div class="account-status'+(cls?' '+cls:'')+'"><div class="account-primary">'+esc(text)+'</div><div class="account-meta">'+esc((note?note+' · ':'')+time)+'</div></div>';
}
function accountListWindows(u){
  return [
    {label:osT("5小时","5h"), value:u.rolling},
    {label:osT("周","Week"), value:u.weekly},
    {label:osT("月","Month"), value:u.monthly}
  ];
}
function accountListQuota(u, unavailable, stale){
  var entries=accountListWindows(u), selected=null;
  entries.forEach(function(entry){
    var p=accountListPercent(entry.value), limited=entry.value && entry.value.status==="rate-limited";
    if(limited && (!selected || !selected.limited)) selected={entry:entry,p:p,limited:true};
    else if(p!==null && (!selected || (!selected.limited && p>selected.p))) selected={entry:entry,p:p,limited:false};
  });
  var label=osT("额度未知","Quota unknown"), cls="";
  if(selected){
    label=selected.entry.label+osT("已用 "," used ")+(selected.p===null?osT("未知","unknown"):(selected.p*100).toFixed(1)+"%");
    if(selected.limited) label+=' · '+osT("限流","Rate limited");
    if(selected.limited || (selected.p!==null && selected.p>=0.7)) cls=" high";
  } else if(u.balance && typeof u.balance.total==="number" && isFinite(u.balance.total)) {
    label=osT("余额 ","Balance ")+String(u.balance.currency||"")+" "+u.balance.total.toFixed(2)+(u.balance.available?"":osT(" · 不可用"," · Unavailable"));
  }
  var collected=typeof u.ts==="number" && isFinite(u.ts) && u.ts>0 ? osT("额度采集 ","Quota collected ")+accountListTime(u.ts) : osT("额度采集时间未记录","Quota collection time not recorded");
  if(unavailable) collected+=' · '+osT("此接入暂未支持套餐用量查询","Plan usage query is not yet supported for this integration");
  else if(stale) collected+=' · '+osT("采集已过期","Collection expired");
  else if(!u.ts && !selected && !u.balance) collected+=' · '+osT("尚未获取","Not yet collected");
  var guide=unavailable ? '<div class="account-meta">'+esc(osT("选择工作空间 → Usage（用量）","Select workspace → Usage"))+' · <a href="https://open-design.ai/cloud/dashboard" target="_blank" rel="noopener noreferrer">'+esc(osT("打开官方用量","Open official usage"))+'</a> · <a href="https://open-design.ai/zh/help/billing/" target="_blank" rel="noopener noreferrer">'+esc(osT("查看帮助","View help"))+'</a></div>' : '';
  return '<div class="account-quota'+cls+'"><div class="account-primary">'+esc(label)+'</div><div class="account-meta">'+esc(collected)+'</div>'+guide+'</div>';
}
function accountListDetails(a, u, s, opened, stale){
  var windows=accountListWindows(u).map(function(entry){
    var w=entry.value, p=accountListPercent(w), reset=w && w.resetsAt && !isNaN(new Date(w.resetsAt).getTime()) ? fmtReset(w.resetsAt) : osT("未记录","Not recorded");
    var status=w && w.status==="rate-limited" ? ' · '+osT("限流","Rate limited") : '';
    return '<div class="account-window"><strong>'+esc(entry.label+osT("已用 "," used ")+(p===null?osT("未知","unknown"):(p*100).toFixed(1)+"%")+status)+'</strong><span>'+esc(osT("重置：","Resets: ")+reset)+'</span></div>';
  }).join("");
  var error=a.lastError ? '<div class="account-record"><strong>'+esc(osT("历史错误 · 时间未记录","Historical error · time not recorded"))+'</strong><br>'+esc(accountListError(a.lastError))+'</div>' : '<div class="account-record">'+esc(osT("历史错误：无记录","Historical error: no record"))+'</div>';
  var balance=u.balance && typeof u.balance.total==="number" && isFinite(u.balance.total) ? '<div class="account-record">'+esc(osT("余额：","Balance: ")+String(u.balance.currency||"")+" "+u.balance.total.toFixed(2)+(u.balance.available?"":osT(" · 不可用"," · Unavailable")))+'</div>' : '';
  var curve=(!stale && a.integration!=="opendesign" && a.history && a.history.length) ? '<div class="account-curve">'+spark(a.history,s.config.switchAt)+'</div>' : '';
  return '<details class="account-details"'+(opened?' open':'')+'><summary>'+esc(osT("额度与错误详情","Quota and error details"))+'</summary><div class="account-details-body"><div class="account-windows">'+windows+'</div>'+balance+error+curve+'</div></details>';
}
function accountListRow(a,s,opened){
  var unavailable=a.integration==="opendesign", raw=a.usage||{}, now=typeof s.now==="number" && isFinite(s.now) ? s.now : Date.now();
  // Match Runtime's 24-hour snapshot restore limit; an old snapshot is not current quota.
  var stale=!unavailable && typeof raw.ts==="number" && isFinite(raw.ts) && raw.ts>0 && now-raw.ts>24*60*60*1000;
  var u=unavailable?{}:stale?{ts:raw.ts}:raw, label=a.label || osT("未命名账号","Unnamed account");
  var preferred=s.current && s.current.forcedAccountId===a.id;
  var policy=s.preferredAccountId===a.id;
  var mark=preferred?osT("配置首选","Configured preference"):policy?osT("策略上次选择","Last policy selection"):"";
  if(a.fallbackOnly) mark+=(mark?' · ':'')+osT("兜底","Fallback");
  var used=a.lastUsed===0 ? osT("从未","Never") : accountListTime(a.lastUsed);
  var recent='<div class="account-recent"><div class="account-primary">'+esc(osT("最近使用：","Last used: ")+used)+'</div><div class="account-meta">'+esc(a.lastError?osT("历史错误 · 时间未记录","Historical error · time not recorded"):osT("历史错误：无记录","Historical error: no record"))+'</div></div>';
  var actions='<div class="account-actions">'+(mark?'<div class="account-meta">'+esc(mark)+'</div>':'')
    +(planOptionsFor(a.integration).length?'<select class="input" aria-label="'+esc(osT("套餐：","Plan: ")+label)+'" onchange="setPlan('+q(a.id)+',this.value)">'+planOptionsHtml(a.integration,a.plan)+'</select>':'')
    +(!a.fallbackOnly?'<button type="button" class="btn sm" onclick="forceAcct('+q(a.id)+')">'+esc(preferred?osT("取消首选","Clear preference"):osT("设为首选","Prefer"))+'</button>':'')
    +(a.cooldownLeftMs>0?'<button type="button" class="btn sm" onclick="clearCooldown('+q(a.id)+')">'+esc(osT("清除冷却","Clear cooldown"))+'</button>':'')
    +'<button type="button" class="btn sm danger" onclick="delAcct('+q(a.id)+')">'+esc(osT("删除","Delete"))+'</button></div>';
  return '<div class="account-row" data-account-id="'+esc(a.id)+'"><div class="account-identity"><div class="account-name" title="'+esc(label)+'">'+esc(label)+'</div></div>'
    +accountListStatus(a)+accountListQuota(u,unavailable,stale)+recent+actions+accountListDetails(a,u,s,opened,stale)+'</div>';
}
function accountListGroupName(k){
  if(k==="deepseek-api") return osT("DeepSeek 官方（兜底）","DeepSeek official (fallback)");
  if(k==="google-api") return osT("Google 官方","Google official");
  return Object.prototype.hasOwnProperty.call(ACC_GROUP_NAMES,k) ? ACC_GROUP_NAMES[k] : k;
}
function accountListGroupOrder(x,y){
  var i=ACC_GROUP_ORDER.indexOf(x), j=ACC_GROUP_ORDER.indexOf(y);
  return (i<0?99:i)-(j<0?99:j);
}
function accountSortRank(a){
  if(!a.enabled || a.status==="已禁用") return 5;
  if(a.status==="Key 无效") return 4;
  if(a.status==="已限流" || a.status==="冷却中") return 3;
  if(a.status==="接近阈值") return 2;
  if(a.fallbackOnly) return 1;
  return 0;
}
function renderAccountList(list,s,openIds){
  var groups=Object.create(null), keys=[];
  list.forEach(function(a){ if(!groups[a.integration]){ groups[a.integration]=[]; keys.push(a.integration); } groups[a.integration].push(a); });
  keys.sort(accountListGroupOrder);
  return keys.map(function(k){
    var g=groups[k].map(function(item,idx){return {item:item,idx:idx};}).sort(function(x,y){
      var d=accountSortRank(x.item)-accountSortRank(y.item);
      return d!==0 ? d : x.idx-y.idx;
    }).map(function(x){return x.item;});
    var name=accountListGroupName(k);
    var readyInGroup=g.filter(function(a){return a.enabled && a.status==="正常";}).length;
    var heads=[osT("账号","Account"),osT("可用性","Availability"),osT("额度重点","Quota"),osT("最近活动","Recent activity"),osT("配置与操作","Preferences and actions")].map(function(x){return '<span>'+esc(x)+'</span>';}).join("");
    return '<section class="account-group"><div class="account-group-header"><strong>'+esc(name)+'</strong><span>'+g.length+esc(osT(' 个账号',' accounts'))+' · '+readyInGroup+esc(osT(' 可用',' ready'))+'</span></div><div class="account-column-heads" aria-hidden="true">'+heads+'</div>'
      +g.map(function(a){return accountListRow(a,s,(openIds||[]).indexOf(a.id)>=0);}).join("")+'</section>';
  }).join("");
}
var accountListState=null;
function selectProviderCard(integration){
  var sel=document.getElementById("accountProviderFilter");
  if(!sel) return;
  sel.value=(sel.value===integration) ? "" : integration;
  var details=document.getElementById("s1AccountsDetails");
  if(details) details.open=true;
  accountProviderChanged();
}
function renderProviderCards(allAccs,s,selectedProvider){
  var wrap=document.getElementById("providerCards");
  if(!wrap) return;
  var titleEl=document.getElementById("providerCardsTitle"), metaEl=document.getElementById("providerCardsMeta");
  if(titleEl) titleEl.textContent=osT("供应商实时状态","Live provider status");
  var groups=Object.create(null), keys=[];
  allAccs.forEach(function(a){ if(!groups[a.integration]){ groups[a.integration]=[]; keys.push(a.integration); } groups[a.integration].push(a); });
  var now=typeof s.now==="number" && isFinite(s.now) ? s.now : Date.now();
  function pending402(err){
    if(!err) return false;
    var m=/额度用尽，(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})\s*重置/.exec(String(err));
    if(!m) return false;
    var cur=new Date(now);
    var dt=new Date(cur.getFullYear(),Number(m[1])-1,Number(m[2]),Number(m[3]),Number(m[4]),0,0);
    if(dt.getTime()<now-180*86400000) dt.setFullYear(cur.getFullYear()+1);
    return dt.getTime()>now;
  }
  var items=keys.map(function(k){
    var g=groups[k];
    var enabledList=g.filter(function(a){return a.enabled;});
    var readyNormal=enabledList.filter(function(a){return a.status==="正常" && !a.fallbackOnly && !pending402(a.lastError);});
    var readyFallback=enabledList.filter(function(a){return a.status==="正常" && a.fallbackOnly && !pending402(a.lastError);});
    var near=enabledList.filter(function(a){return a.status==="接近阈值";});
    var limited=enabledList.filter(function(a){return a.status==="冷却中" || a.status==="已限流" || a.status==="Key 无效" || (a.status==="正常" && pending402(a.lastError));});
    var tier=readyNormal.length>0 ? 0 : readyFallback.length>0 ? 1 : 2;
    return {key:k,g:g,enabledList:enabledList,readyNormal:readyNormal,readyFallback:readyFallback,near:near,limited:limited,tier:tier};
  });
  items.sort(function(a,b){ return a.tier!==b.tier ? a.tier-b.tier : accountListGroupOrder(a.key,b.key); });
  var totalReady=items.reduce(function(sum,it){return sum+it.readyNormal.length+it.readyFallback.length;},0);
  var readyProviders=items.filter(function(it){return it.readyNormal.length+it.readyFallback.length>0;}).length;
  if(metaEl){
    metaEl.textContent=items.length
      ? osT("可用供应商 "+readyProviders+" / "+items.length+" · 立即可用账号 "+totalReady+" / "+allAccs.length+"（点击卡片可筛选下方明细）","Available providers "+readyProviders+" / "+items.length+" · Ready accounts "+totalReady+" / "+allAccs.length+" (click card to filter)")
      : osT("尚未添加账号","No accounts configured");
  }
  if(!items.length){
    wrap.innerHTML='<div class="card muted">'+esc(osT("暂无供应商账号，请前往「接入」页添加。","No provider accounts yet; add one on the Connect page."))+'</div>';
    return;
  }
  wrap.innerHTML=items.map(function(it){
    var k=it.key, name=accountListGroupName(k), readyCount=it.readyNormal.length+it.readyFallback.length, total=it.g.length;
    var isSelected=selectedProvider===k;
    var onlyFallback=it.readyNormal.length===0 && it.readyFallback.length>0;
    var cls="provider-card"+(readyCount===0?" provider-card--bad":onlyFallback?" provider-card--fallback":(it.near.length||it.limited.length)?" provider-card--warn":"")+(isSelected?" is-selected":"");
    var pillCls=readyCount===0?"bad":onlyFallback?"dim":(it.near.length&&readyCount<=1)?"warn":"ok";
    var pillText=onlyFallback
      ? osT("兜底 "+readyCount+" / "+total,"Fallback "+readyCount+" / "+total)
      : k==="opendesign" && readyCount>0
        ? osT(readyCount+" / "+total+" 无异常",readyCount+" / "+total+" ready")
        : osT(readyCount+" / "+total+" 可用",readyCount+" / "+total+" available");
    var sortedReady=it.readyNormal.concat(it.readyFallback).slice().sort(function(x,y){return (x.pressure||0)-(y.pressure||0);});
    var best=sortedReady[0]||it.near[0]||it.g[0];
    var lead=readyCount>0
      ? (onlyFallback?osT("兜底就绪：","Fallback ready: "):osT("当前优选：","Best ready: "))+(best.label||best.id)
      : osT("当前无可用账号","No eligible account right now");
    var raw=best&&best.usage?best.usage:{};
    var stale=k!=="opendesign" && typeof raw.ts==="number" && isFinite(raw.ts) && raw.ts>0 && now-raw.ts>24*60*60*1000;
    var winsHtml="";
    if(k!=="opendesign" && !stale && (accountListPercent(raw.rolling)!==null || accountListPercent(raw.weekly)!==null || accountListPercent(raw.monthly)!==null)){
      winsHtml='<div class="provider-card__wins">'+accountListWindows(raw).map(function(entry){
        var p=accountListPercent(entry.value), w=p===null?0:Math.min(100,Math.max(0,p*100));
        var barCls=(entry.value&&entry.value.status==="rate-limited")||(p!==null&&p>=0.95)?"red":(p!==null&&p>=0.7)?"amber":"green";
        return '<div class="provider-card__win"><div class="provider-card__win-lbl"><span>'+esc(entry.label)+'</span><b>'+esc(p===null?"—":(p*100).toFixed(1)+"%")+'</b></div><div class="provider-card__bar"><i class="'+barCls+'" style="width:'+w.toFixed(1)+'%"></i></div></div>';
      }).join("")+'</div>';
    } else if(raw.balance && typeof raw.balance.total==="number" && isFinite(raw.balance.total)){
      winsHtml='<div class="provider-card__note" style="color:#58a6ff">'+esc(osT("账户余额：","Balance: ")+String(raw.balance.currency||"")+" "+raw.balance.total.toFixed(2))+'</div>';
    }
    var notes=[];
    if(k==="opendesign") notes.push(osT("套餐用量未接入自动查询","Plan quota query not connected"));
    else if(stale) notes.push(osT("额度快照已过期","Quota snapshot expired"));
    if(it.near.length) notes.push(osT("达切换阈值 "+it.near.length+" 个",it.near.length+" at threshold"));
    if(it.limited.length) notes.push(osT("冷却/限流/异常 "+it.limited.length+" 个",it.limited.length+" cooling/limited"));
    if(!notes.length && readyCount>0 && !winsHtml) notes.push(osT("状态正常，随时可承接流量","Healthy and ready"));
    var noteHtml=notes.length?'<div class="provider-card__note">'+esc(notes.join(" · "))+'</div>':'';
    return '<button type="button" class="'+cls+'" data-provider-card="'+esc(k)+'" aria-pressed="'+(isSelected?"true":"false")+'" onclick="selectProviderCard('+q(k)+')">'
      +'<div class="provider-card__top"><span class="provider-card__name">'+esc(name)+'</span><span class="pill '+pillCls+'">'+esc(pillText)+'</span></div>'
      +'<div class="provider-card__lead">'+esc(lead)+'</div>'
      +winsHtml+noteHtml+'</button>';
  }).join("");
}
function accountProviderChanged(){
  if(accountListState) renderAccountSection(accountListState);
}
function clearAccountProviderFilter(){
  document.getElementById("accountProviderFilter").value="";
  accountProviderChanged();
}
function renderAccountSection(s){
  accountListState=s;
  var showAll=document.getElementById("showAllAccounts").checked;
  var allAccs=(s.accounts||[]).filter(isPoolAcct);
  var usableAccs=showAll ? allAccs : allAccs.filter(accountUsable);
  var provider=document.getElementById("accountProviderFilter"), selected=provider.value;
  var keys=[], seen=Object.create(null);
  allAccs.forEach(function(a){ if(!seen[a.integration]){ seen[a.integration]=true; keys.push(a.integration); } });
  keys.sort(accountListGroupOrder);
  if(selected && keys.indexOf(selected)<0) selected="";
  renderProviderCards(allAccs,s,selected);
  var options='<option value="">'+esc(osT("全部供应商","All providers"))+'</option>'
    +keys.map(function(k){return '<option value="'+esc(k)+'">'+esc(accountListGroupName(k))+'</option>';}).join("");
  if(provider.innerHTML!==options) provider.innerHTML=options;
  provider.value=selected;
  document.getElementById("accountProviderLabel").textContent=osT("供应商","Provider");
  var visibleAccs=selected ? usableAccs.filter(function(a){return a.integration===selected;}) : usableAccs;
  document.getElementById("accCount").textContent=osT("显示 ","Showing ")+visibleAccs.length+" / "+allAccs.length+osT(" 个账号"," accounts")
    +(showAll ? "" : osT("（已隐藏 "+(allAccs.length-usableAccs.length)+" 个已耗尽/冷却/仅凭据）", " (hidden: "+(allAccs.length-usableAccs.length)+" exhausted, cooling down or credentials-only)"));
  var acc=document.getElementById("accounts");
  var openAccountIds=Array.prototype.map.call(acc.querySelectorAll('.account-row > details.account-details[open]'),function(details){return details.parentElement.getAttribute('data-account-id');});
  var empty=selected
    ? '<div class="muted">'+esc(showAll ? osT('没有匹配的账号。','No accounts match this provider.') : osT('没有匹配的账号，可勾选「显示全部账号」。','No accounts match this provider; select Show all accounts.'))+' <button type="button" class="btn sm" onclick="clearAccountProviderFilter()">'+esc(osT('显示全部供应商','Show all providers'))+'</button></div>'
    : '<div class="muted">'+esc(osT('没有可用账号 — 勾选「显示全部账号」查看已耗尽/冷却/仅凭据账号','No available accounts — select Show all accounts to view exhausted, cooling down, and credentials-only accounts'))+'</div>';
  acc.innerHTML=renderAccountList(visibleAccs,s,openAccountIds)||empty;
}
`;
