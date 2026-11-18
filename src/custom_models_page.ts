import { navHtml, UI_CSS } from "./ui";

export function customModelsPage(): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>模型与线路画布 · OpenSelect</title><style>${UI_CSS}
  main{max-width:1440px}
  .mode-tabs{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 14px;padding-bottom:12px;border-bottom:1px solid #223044}
  .mode-tab{display:inline-flex;align-items:center;gap:7px;background:#111926;border:1px solid #273851;color:#b8c7d9;border-radius:10px;padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer;transition:all .15s}
  .mode-tab:hover{border-color:#58a6ff;color:#fff;background:#162234}
  .mode-tab.is-active{background:#172b46;border-color:#58a6ff;color:#fff;box-shadow:0 0 0 1px rgba(88,166,255,.35)}
  .mode-tab .tag{font-size:10.5px;padding:1px 7px;border-radius:999px;background:rgba(63,185,80,.16);color:#7ee787;border:1px solid rgba(63,185,80,.35)}
  .route-list{display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center}
  .canvas-board{background:radial-gradient(circle at 1px 1px,rgba(88,166,255,.12) 1px,transparent 0) 0 0/22px 22px,#0b121c;border:1px solid #283a54;border-radius:14px;padding:18px;display:grid;gap:16px}
  .board-head{background:#121d2d;border:1px solid #2a3e5c;border-radius:11px;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .board-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .board-title strong{font-size:15px;color:#f0f6fc}
  .seg-group{display:inline-flex;background:#0b111b;border:1px solid #26364d;border-radius:8px;padding:2px;gap:2px;flex-wrap:wrap}
  .seg-btn{background:transparent;border:0;color:#93a4b8;padding:5px 10px;border-radius:6px;font-size:12px;cursor:pointer;font-weight:500}
  .seg-btn.is-on{background:#1f6feb;color:#fff;font-weight:600}
  .flow-track{display:flex;align-items:stretch;gap:0;overflow-x:auto;padding:8px 4px 12px}
  .flow-entry{flex:0 0 158px;background:linear-gradient(160deg,#162840,#0f1a2a);border:1.5px solid #388bfd;border-radius:12px;padding:12px;display:flex;flex-direction:column;justify-content:center;gap:6px}
  .flow-entry .eyebrow{font-size:10.5px;color:#79c0ff;font-weight:700;letter-spacing:.04em}
  .flow-entry code{font-size:13px;color:#fff;word-break:break-all}
  .flow-link{flex:0 0 38px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#58a6ff;font-size:16px;user-select:none;position:relative}
  .flow-link span{font-size:10px;color:#6e8199;white-space:nowrap;margin-top:2px}
  .node-card,.candidate{flex:0 0 242px;background:#131e2e;border:1.5px solid #2c405e;border-radius:12px;padding:12px 13px;display:flex;flex-direction:column;gap:8px;cursor:grab;transition:transform .12s,border-color .15s,box-shadow .15s,opacity .15s;position:relative}
  .node-card:hover,.candidate:hover{border-color:#58a6ff;transform:translateY(-2px)}
  .node-card.is-selected,.candidate.is-selected{outline:2px solid #58a6ff;outline-offset:2px}
  .node-card.is-dragging,.candidate.is-dragging{opacity:.4;transform:scale(.97)}
  .node-card.is-drop-target,.candidate.is-drop-target{border-color:#58a6ff;box-shadow:0 0 0 3px rgba(88,166,255,.3)}
  .node-card.hit-active,.candidate.hit-active{border-color:#2ea043;background:linear-gradient(180deg,rgba(46,160,67,.16) 0%,#131e2e 52%);box-shadow:0 6px 20px rgba(46,160,67,.16)}
  .node-card.hit-standby,.candidate.hit-standby{border-color:#2d5682}
  .node-card.hit-skip,.candidate.hit-skip,.node-card.is-disabled,.candidate.is-disabled{border-style:dashed;border-color:#484f58;opacity:.58}
  .node-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px}
  .node-rank{font-weight:700;color:#e6edf3;display:inline-flex;align-items:center;gap:5px}
  .node-Grip{color:#6e7681;font-size:14px}
  .node-prov{font-size:14px;font-weight:700;color:#f0f6fc;line-height:1.3}
  .node-mod{font-size:11.5px;color:#9ecbff;font-family:ui-monospace,monospace;background:#0c131f;border:1px solid #24354d;border-radius:6px;padding:3px 7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .node-hit{font-size:11.5px;padding:5px 8px;border-radius:7px;line-height:1.4;margin-top:auto}
  .node-hit.ok{background:rgba(46,160,67,.18);border:1px solid rgba(63,185,80,.45);color:#7ee787;font-weight:600}
  .node-hit.standby{background:rgba(56,139,253,.12);border:1px solid rgba(88,166,255,.3);color:#a5d6ff}
  .node-hit.skip{background:rgba(210,153,34,.12);border:1px solid rgba(210,153,34,.32);color:#e3b341}
  .node-foot{display:flex;align-items:center;justify-content:space-between;gap:4px;padding-top:6px;border-top:1px solid rgba(139,152,169,.14);font-size:11px;color:#8b949e}
  .icon-btn{background:#1b283b;border:1px solid #2f4463;color:#c9d1d9;border-radius:5px;padding:1px 6px;font-size:11px;cursor:pointer}
  .icon-btn:hover:not(:disabled){border-color:#58a6ff;color:#fff}
  .icon-btn:disabled{opacity:.35;cursor:default}
  .icon-btn.danger{color:#ff7b72;border-color:#6b2a28}
  .drop-add{flex:0 0 170px;border:1.5px dashed #355075;border-radius:12px;background:rgba(18,29,45,.55);color:#9cb8df;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:14px;cursor:pointer;font-size:12.5px;text-align:center;transition:all .15s}
  .drop-add:hover,.drop-add.is-drop-target{border-color:#58a6ff;background:rgba(56,139,253,.14);color:#fff}
  .palette-bar{background:#101926;border:1px solid #24354d;border-radius:11px;padding:11px 14px}
  .palette-head{font-size:12px;color:#93a4b8;margin-bottom:8px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px}
  .palette-chips{display:flex;gap:8px;flex-wrap:wrap}
  .sup-pill{display:inline-flex;align-items:center;gap:7px;background:#162336;border:1px solid #2d4566;border-left:3px solid #3fb950;border-radius:9px;padding:6px 11px;font-size:12.5px;color:#e6edf3;cursor:grab;transition:all .12s}
  .sup-pill:hover{border-color:#58a6ff;background:#1c2e47;transform:translateY(-1px)}
  .sup-pill.is-empty{border-left-color:#484f58;opacity:.68}
  .inspector{background:#111b29;border:1px solid #293d59;border-radius:11px;padding:13px 15px;display:grid;gap:10px}
  .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}
  .field{display:grid;gap:4px;color:var(--muted);font-size:12px}
  .field input,.field select,.field textarea{width:100%}
  .acct-chips{display:flex;gap:7px;flex-wrap:wrap;margin-top:6px}
  .acct-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid #2d3f59;background:#0d1420;color:#c9d1d9;font-size:12px;cursor:pointer}
  .acct-chip.is-picked{background:rgba(56,139,253,.2);border-color:#58a6ff;color:#fff;font-weight:600}
  .dot{width:7px;height:7px;border-radius:50%;display:inline-block}
  .dot.ok{background:#3fb950}.dot.warn{background:#d29922}.dot.bad{background:#6e7681}
  .adv-drawer{border:1px solid #223044;border-radius:10px;padding:9px 13px;background:#0d141f}
  .adv-drawer summary{cursor:pointer;color:#8b949e;font-size:12px;font-weight:600}
  .preview{width:100%;min-height:80px;background:#0b111b;color:var(--text);border:1px solid var(--line2);border-radius:8px;padding:8px}
  .result{white-space:pre-wrap;overflow-wrap:anywhere}
  .error{color:var(--red)}.ok{color:#3fb950}
  .pill-mini{font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--line2);color:#58a6ff}
  </style></head><body>${navHtml("my-models")}<main>
  <div class="hero" style="margin-bottom:12px">
    <div>
      <h1>模型与线路画布</h1>
      <p>横向卡片从左到右即为请求依次尝试的顺序；绿灯卡片代表当前真正接管流量的渠道与账号，拖拉卡片点保存即刻热生效。</p>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" id="tplGeminiZero">+ 零充值 Gemini 4 线路</button>
      <button class="btn" id="tplGptMain">+ GPT 主备线路</button>
      <button class="btn primary" id="newRoute">+ 新建自定义线路</button>
    </div>
  </div>

  <div class="mode-tabs">
    <button type="button" class="mode-tab is-active" id="tabCodingAuto">🔥 全局主力 <code>coding-auto</code> <span class="tag">实时生效</span></button>
    <button type="button" class="mode-tab" id="tabGeminiAuto">⚡ 内置 <code>gemini-auto</code></button>
    <button type="button" class="mode-tab" id="tabGptAuto">🚀 内置 <code>gpt-auto</code></button>
    <div id="list" class="route-list"></div>
  </div>

  <section class="canvas-board">
    <div id="editor" class="editor"><p class="muted">正在载入实时线路画布…</p></div>
  </section>
  </main>
<script>
(function(){
  var data=null, activeView='coding-auto', draft=null, expected=null, selectedIdx=0, dirty=false;
  var livePlan=null, codingPreview=null, previewSeq=0, previewTimer=null, dragPayload=null;
  var codingOrder=[], codingMode='manual';
  var list=document.getElementById('list'), editor=document.getElementById('editor');
  var tabCoding=document.getElementById('tabCodingAuto'), tabGem=document.getElementById('tabGeminiAuto'), tabGpt=document.getElementById('tabGptAuto');

  var PROV_NAMES={
    'opencode-go':'OpenCode Go',
    'opencode':'OpenCode Go',
    'chatgpt':'ChatGPT 订阅',
    'opendesign':'OpenDesign Cloud',
    'zai':'Z.ai (GLM)',
    'minimax':'MiniMax',
    'google':'Google 官方',
    'commandcode':'Command Code',
    'ollama':'Ollama Cloud',
    'deepseek':'DeepSeek 兜底'
  };
  var CODING_MODELS={
    'opendesign':'deepseek-v4.1-flash',
    'opencode':'deepseek-v4.1-flash',
    'zai':'glm-5.3-flash',
    'minimax':'MiniMax-M3.1-Flash',
    'deepseek':'deepseek-flash'
  };
  var ALL_CODING_STEPS=['opendesign','opencode','zai','minimax','deepseek'];
  var SKIP_LABELS={
    'no-eligible-accounts':'无可用账号',
    'candidate-disabled':'已手动关闭',
    'route-disabled':'线路已停用',
    'capability-unsupported':'能力不支持',
    'capability-unknown':'能力未核实',
    'unsupported-history':'历史块不兼容'
  };

  function esc(v){return String(v == null ? '' : v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function copy(x){return JSON.parse(JSON.stringify(x));}
  function id(){return 'c-'+Math.random().toString(36).slice(2,10);}
  function integration(p){return (p==='deepseek')?'deepseek-api':(p==='google')?'google-api':(p==='opencode')?'opencode-go':p;}
  function provLabel(p){return PROV_NAMES[p]||p;}

  function preferredCgModel(){
    var fromBuiltin=data && data.gptAuto && data.gptAuto.candidates && data.gptAuto.candidates[0] && data.gptAuto.candidates[0].model;
    if(fromBuiltin) return fromBuiltin;
    var m=(data && data.models && data.models.chatgpt)||[];
    var hit=m.find(function(x){return !/-(?:mini|nano|spark)\\b/i.test(x);});
    return hit || m[0] || 'gpt-5.3-codex';
  }
  function preferredGoGptModel(){
    var m=(data && data.models && data.models['opencode-go'])||[];
    if(m.indexOf('gpt-6-luna')>=0) return 'gpt-6-luna';
    if(m.indexOf('gpt-5.6-luna')>=0) return 'gpt-5.6-luna';
    return m.find(function(x){return x.indexOf('gpt-')===0;}) || 'gpt-6-luna';
  }
  function defaultModelFor(prov){
    var m=(data && data.models && data.models[prov])||[];
    if(prov==='opencode-go'){
      if(m.indexOf('gemini-4-argon-contributor')>=0) return 'gemini-4-argon-contributor';
      if(m.indexOf('deepseek-v4.1-flash')>=0) return 'deepseek-v4.1-flash';
    }
    if(prov==='chatgpt') return preferredCgModel();
    if(prov==='google') return 'gemini-4-hydrogen';
    if(prov==='opendesign') return 'deepseek-v4.1-flash';
    if(prov==='zai') return 'glm-5.3-flash';
    if(prov==='minimax') return 'MiniMax-M3.1-Flash';
    if(prov==='deepseek') return 'deepseek-flash';
    return m[0]||'';
  }
  function candidate(prov,mod){
    var p=prov||'opencode-go';
    return {id:id(),provider:p,model:mod!==undefined?mod:defaultModelFor(p),enabled:true,accounts:{mode:'all'}};
  }
  function poolStats(prov){
    var accs=(data && Array.isArray(data.accounts))?data.accounts.filter(function(a){return a.integration===integration(prov) && a.enabled;}):[];
    var ready=accs.filter(function(a){return a.ready!==false;});
    var pending=accs.filter(function(a){return a.pendingReset===true;});
    return {total:accs.length,ready:ready.length,pending:pending.length,accs:accs};
  }
  function poolSummary(prov){
    var s=poolStats(prov);
    return s.ready+'/'+s.total+' 就绪'+(s.pending?(' · '+s.pending+' 待重置'):'');
  }
  function accLabelById(accId){
    var hit=(data && Array.isArray(data.accounts))?data.accounts.find(function(a){return a.id===accId;}):null;
    return hit?(hit.label||hit.id):accId;
  }
  function request(path,method,payload){
    return fetch(path,{method:method,headers:{'content-type':'application/json'},body:JSON.stringify(payload)}).then(async function(r){
      var j=await r.json();
      if(!r.ok) throw new Error(j.error||'请求失败');
      return j;
    });
  }
  function msg(text,bad){
    var el=document.getElementById('message');
    if(el){el.textContent=text;el.className=bad?'error':'ok';}
  }
  function clipText(text){
    if(!navigator.clipboard || !navigator.clipboard.writeText){ msg('请手动复制',true); return; }
    navigator.clipboard.writeText(text).then(function(){ msg('✓ 已复制到剪贴板'); }).catch(function(){ msg('复制失败',true); });
  }

  function syncTabClasses(){
    if(tabCoding) tabCoding.className='mode-tab'+(activeView==='coding-auto'?' is-active':'');
    if(tabGem) tabGem.className='mode-tab'+(activeView==='gemini-auto'?' is-active':'');
    if(tabGpt) tabGpt.className='mode-tab'+(activeView==='gpt-auto'?' is-active':'');
    renderList();
  }

  function renderList(){
    if(!list || !data) return;
    list.innerHTML='';
    (data.routes||[]).forEach(function(r){
      var b=document.createElement('button');
      var on=(activeView==='custom' && draft && draft.id===r.id && expected!==null);
      b.className='mode-tab btn'+(on?' is-active':'');
      b.textContent='📌 '+r.name+' ('+r.id+')';
      b.onclick=function(){
        activeView='custom'; draft=copy(r); expected=r.version; selectedIdx=0; dirty=false; livePlan=null;
        syncTabClasses(); render();
      };
      list.appendChild(b);
    });
  }

  function fetchCodingPreview(){
    if(typeof window==='undefined') return;
    fetch('/api/routes/preview?thinking=unspecified&image=&context=1000000&client=claude-code').then(function(r){return r.ok?r.json():null;}).then(function(d){
      if(!d) return;
      codingPreview=d;
      if(activeView==='coding-auto') renderCodingAuto();
    }).catch(function(){});
  }

  function renderCodingAuto(){
    if(!editor || !data) return;
    var port=data.proxyPort||8788;
    var claudeCmd="env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY -u OPENAI_BASE_URL NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1 ANTHROPIC_BASE_URL=http://127.0.0.1:"+port+" ANTHROPIC_AUTH_TOKEN=openselect claude --model coding-auto";
    var html='<div class="board-head">'
      +'<div class="board-title"><strong>🔥 全局主力编码线路 <code>coding-auto</code></strong><span class="pill-mini" style="color:#7ee787;border-color:#238636">你当前 Claude Code / OpenCode 正在使用的主入口</span></div>'
      +'<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">'
      +'<div class="seg-group" id="codingModeGroup">'
      +[['manual','✋ 手动固定顺序'],['speed','⚡ 速度优先'],['cost','💰 成本优先'],['stable','🛡️ 稳定优先']].map(function(m){
        return '<button type="button" class="seg-btn'+(codingMode===m[0]?' is-on':'')+'" data-cmode="'+m[0]+'">'+m[1]+'</button>';
      }).join('')
      +'</div>'
      +'<button type="button" class="btn primary" id="saveCodingBtn">💾 保存并立即生效</button>'
      +'<button type="button" class="btn sm" id="copyCodingCmd">复制启动命令</button>'
      +'<span id="message" role="status"></span>'
      +'</div></div>';

    html+='<div class="flow-track">'
      +'<div class="flow-entry"><span class="eyebrow">CLIENT ENTRY</span><code>coding-auto</code><span class="muted" style="font-size:11px">1M 上下文自动路由</span></div>';

    var activeRank=0;
    codingOrder.forEach(function(item,idx){
      var step=item.id, on=item.enabled;
      if(on) activeRank++;
      var st=poolStats(step);
      var pRow=(codingPreview && codingPreview.rows)?codingPreview.rows.find(function(r){return r.route===step;}):null;
      var isWinner=on && codingPreview && codingPreview.selectedRoute===step;
      var selAcc=(pRow && pRow.selectedAccount)?accLabelById(pRow.selectedAccount):(st.accs.find(function(a){return a.ready!==false;})||{}).label;
      var cls='node-card'+(!on?' is-disabled':isWinner?' hit-active':(st.ready>0?' hit-standby':' hit-skip'));
      var hitHtml=!on
        ? '<div class="node-hit skip">⏸ 已从主力链关闭</div>'
        : isWinner
          ? '<div class="node-hit ok">🟢 当前正在走此卡！<br>命中账号：'+esc(selAcc||'自动优选')+'</div>'
          : st.ready>0
            ? '<div class="node-hit standby">🛡️ 第 '+activeRank+' 顺位待命<br>首选：'+esc(selAcc||('共 '+st.ready+' 个就绪'))+'</div>'
            : '<div class="node-hit skip">⏭ 暂无就绪账号，自动跳过</div>';

      html+='<div class="flow-link">━━▶<span>'+(idx===0?'首选':'回退')+'</span></div>'
        +'<div class="'+cls+'" draggable="true" data-cstep-idx="'+idx+'">'
        +'<div class="node-top"><span class="node-rank"><span class="node-Grip">⠿</span> #'+(idx+1)+'</span>'
        +'<span style="display:inline-flex;gap:4px;align-items:center">'
        +'<input type="checkbox" data-ctoggle="'+idx+'" '+(on?'checked':'')+' title="启用/停用此渠道">'
        +'<button type="button" class="icon-btn" data-cmove="-1" data-cidx="'+idx+'" '+(idx===0?'disabled':'')+'>◀</button>'
        +'<button type="button" class="icon-btn" data-cmove="1" data-cidx="'+idx+'" '+(idx===codingOrder.length-1?'disabled':'')+'>▶</button>'
        +'</span></div>'
        +'<div class="node-prov">'+esc(provLabel(step))+'</div>'
        +'<div class="node-mod">'+esc(CODING_MODELS[step]||step)+'</div>'
        +hitHtml
        +'<div class="node-foot"><span>'+esc(poolSummary(step))+'</span><span>'+(step==='deepseek'?'仅兜底':'自动轮换')+'</span></div>'
        +'</div>';
    });
    html+='</div>';
    html+='<div class="muted" style="font-size:12px">💡 提示：直接左右拖动上方卡片（或点 ◀ ▶）调整先后顺序，点右上角「💾 保存并立即生效」后，你正在跑的所有 <code>coding-auto</code> 会话新请求立即切换。</div>';
    editor.innerHTML=html;

    editor.querySelectorAll('[data-cmode]').forEach(function(b){
      b.onclick=function(){ codingMode=this.dataset.cmode; renderCodingAuto(); };
    });
    editor.querySelectorAll('[data-ctoggle]').forEach(function(chk){
      chk.onchange=function(){
        var ix=Number(this.dataset.ctoggle);
        codingOrder[ix].enabled=this.checked;
        renderCodingAuto();
      };
    });
    editor.querySelectorAll('[data-cmove]').forEach(function(b){
      b.onclick=function(){
        var ix=Number(this.dataset.cidx), to=ix+Number(this.dataset.cmove);
        if(to<0||to>=codingOrder.length) return;
        var tmp=codingOrder[ix]; codingOrder[ix]=codingOrder[to]; codingOrder[to]=tmp;
        renderCodingAuto();
      };
    });
    editor.querySelectorAll('[data-cstep-idx]').forEach(function(card){
      var ix=Number(card.dataset.cstepIdx);
      card.ondragstart=function(ev){
        dragPayload={kind:'coding',index:ix};
        card.classList.add('is-dragging');
        if(ev && ev.dataTransfer){ ev.dataTransfer.effectAllowed='move'; try{ev.dataTransfer.setData('text/plain',String(ix));}catch(e){} }
      };
      card.ondragend=function(){ dragPayload=null; card.classList.remove('is-dragging'); };
      card.ondragover=function(ev){
        if(!dragPayload || dragPayload.kind!=='coding') return;
        if(ev && ev.preventDefault) ev.preventDefault();
        card.classList.add('is-drop-target');
      };
      card.ondragleave=function(){ card.classList.remove('is-drop-target'); };
      card.ondrop=function(ev){
        if(ev && ev.preventDefault) ev.preventDefault();
        card.classList.remove('is-drop-target');
        if(!dragPayload || dragPayload.kind!=='coding' || dragPayload.index===ix) return;
        var moved=codingOrder.splice(dragPayload.index,1)[0];
        codingOrder.splice(ix,0,moved);
        dragPayload=null;
        renderCodingAuto();
      };
    });
    var saveC=document.getElementById('saveCodingBtn');
    if(saveC) saveC.onclick=function(){
      var chosen=codingOrder.filter(function(x){return x.enabled;}).map(function(x){return x.id;});
      if(!chosen.length){ msg('请至少保留 1 张开启的渠道卡片',true); return; }
      saveC.disabled=true;
      request('/api/settings','POST',{codingAutoOrder:chosen,routingMode:codingMode}).then(function(){
        if(data && data.codingAuto){ data.codingAuto.order=chosen; data.codingAuto.routingMode=codingMode; }
        msg('✓ 已保存！全局 coding-auto 流量已立即按新卡片顺序生效');
        fetchCodingPreview();
      }).catch(function(e){ msg(e.message,true); }).finally(function(){ saveC.disabled=false; });
    };
    var cpC=document.getElementById('copyCodingCmd');
    if(cpC) cpC.onclick=function(){ clipText(claudeCmd); };
  }

  function renderBuiltinView(routeObj, customId, customName, subtitle){
    if(!editor || !routeObj) return;
    var port=(data&&data.proxyPort)||8788;
    var claudeCmd="env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY -u OPENAI_BASE_URL NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1 ANTHROPIC_BASE_URL=http://127.0.0.1:"+port+" ANTHROPIC_AUTH_TOKEN=openselect claude --model "+routeObj.id;
    var cands=(routeObj.candidates||[]);
    var winnerFound=false;
    var html='<div class="board-head">'
      +'<div class="board-title"><strong>内置复合线路：<code>'+esc(routeObj.id)+'</code></strong><span class="muted" style="font-size:12px">'+esc(subtitle)+'</span></div>'
      +'<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
      +'<button type="button" class="btn primary" id="forkBuiltinBtn">✏️ 复制为自定义线路自由拖拽增删</button>'
      +'<button type="button" class="btn sm" id="copyBuiltinCmd">复制 Claude 启动命令</button>'
      +'<span id="message" role="status"></span></div></div>'
      +'<div class="flow-track">'
      +'<div class="flow-entry"><span class="eyebrow">CLIENT ENTRY</span><code>'+esc(routeObj.id)+'</code><span class="muted" style="font-size:11px">/model '+esc(routeObj.id)+'</span></div>';

    cands.forEach(function(c,idx){
      var st=poolStats(c.provider);
      var readyOne=st.accs.find(function(a){return a.ready!==false;});
      var isHit=c.enabled!==false && st.ready>0 && !winnerFound;
      if(isHit) winnerFound=true;
      var cls='node-card'+(c.enabled===false || st.ready===0?' hit-skip':isHit?' hit-active':' hit-standby');
      var hitHtml=isHit
        ? '<div class="node-hit ok">🟢 当前走此卡！<br>首选：'+esc(readyOne?(readyOne.label||readyOne.id):'可用池')+'</div>'
        : st.ready>0
          ? '<div class="node-hit standby">🛡️ 备选就绪 ('+st.ready+' 个账号待命)</div>'
          : '<div class="node-hit skip">⏭ 未配该渠道账号，自动跳过</div>';
      html+='<div class="flow-link">━━▶<span>#'+(idx+1)+'</span></div>'
        +'<div class="'+cls+'" style="cursor:default">'
        +'<div class="node-top"><span class="node-rank">候选 '+(idx+1)+'</span><span class="pill-mini">'+esc(poolSummary(c.provider))+'</span></div>'
        +'<div class="node-prov">'+esc(provLabel(c.provider))+'</div>'
        +'<div class="node-mod">'+esc(c.model)+'</div>'
        +hitHtml
        +'</div>';
    });
    html+='</div>';
    editor.innerHTML=html;
    var fk=document.getElementById('forkBuiltinBtn');
    if(fk) fk.onclick=function(){
      var cloned=cands.filter(function(c){return c.enabled!==false || poolStats(c.provider).total>0;}).map(function(c){
        return {id:id(),provider:c.provider,model:c.model,enabled:true,accounts:{mode:'all'}};
      });
      activeView='custom';
      draft={id:customId,name:customName,enabled:true,version:1,mode:'cross-model',candidates:cloned.length?cloned:[candidate()]};
      expected=null; selectedIdx=0; dirty=true; livePlan=null;
      syncTabClasses(); render();
    };
    var cp=document.getElementById('copyBuiltinCmd');
    if(cp) cp.onclick=function(){ clipText(claudeCmd); };
  }

  function options(values,selected,labelFn){
    return values.map(function(v){
      var lbl=labelFn?labelFn(v):v;
      return '<option value="'+esc(v)+'"'+(v===selected?' selected':'')+'>'+esc(lbl)+'</option>';
    }).join('');
  }

  function updateCustomLiveBadges(){
    if(!editor || activeView!=='custom' || !draft) return;
    editor.querySelectorAll('.candidate[data-index]').forEach(function(el){
      var idx=Number(el.dataset.index), c=draft.candidates[idx];
      if(!c) return;
      var sel=(idx===selectedIdx)?' is-selected':'';
      var hitBox=el.querySelector('.node-hit');
      if(!c.enabled){
        el.className='candidate is-disabled'+sel;
        if(hitBox){ hitBox.className='node-hit skip'; hitBox.textContent='⏸ 已手动关闭'; }
        return;
      }
      if(!c.model || (c.accounts && c.accounts.mode==='ids' && (!c.accounts.ids || !c.accounts.ids.length))){
        el.className='candidate hit-skip'+sel;
        if(hitBox){ hitBox.className='node-hit skip'; hitBox.textContent=!c.model?'⚠️ 请在下方选模型':'⚠️ 请在下方勾选账号'; }
        return;
      }
      if(!livePlan){
        el.className='candidate hit-standby'+sel;
        return;
      }
      var cIdx=livePlan.candidates.findIndex(function(x){return x.candidate.id===c.id;});
      if(cIdx===0){
        el.className='candidate hit-active'+sel;
        var names=livePlan.candidates[0].accountIds.slice(0,2).map(accLabelById).join('、');
        if(hitBox){ hitBox.className='node-hit ok'; hitBox.textContent='🟢 当前走此卡 · '+names; }
      } else if(cIdx>0){
        el.className='candidate hit-standby'+sel;
        if(hitBox){ hitBox.className='node-hit standby'; hitBox.textContent='🛡️ 第 '+(cIdx+1)+' 备选待命 ('+livePlan.candidates[cIdx].accountIds.length+' 号)'; }
      } else {
        el.className='candidate hit-skip'+sel;
        var sk=(livePlan.skipped||[]).filter(function(x){return x.candidateId===c.id;});
        var rText=sk.length?(SKIP_LABELS[sk[0].reason]||sk[0].reason):'无可用号';
        if(hitBox){ hitBox.className='node-hit skip'; hitBox.textContent='⏭ 自动跳过 ('+rText+')'; }
      }
    });
  }

  function scheduleCustomPreview(){
    if(typeof window==='undefined') return;
    if(previewTimer) clearTimeout(previewTimer);
    if(activeView!=='custom' || !draft || !draft.candidates || !draft.candidates.length) return;
    var invalid=draft.candidates.some(function(c){
      return !c.model || (c.accounts && c.accounts.mode==='ids' && (!c.accounts.ids || !c.accounts.ids.length));
    });
    if(invalid){ livePlan=null; updateCustomLiveBadges(); return; }
    var seq=++previewSeq;
    previewTimer=setTimeout(function(){
      var safe=copy(draft);
      delete safe.checked;
      if(!(new RegExp('^my/[^\\s/]+$').test(safe.id||''))) safe.id='my/_canvas_preview';
      if(!safe.name || !safe.name.trim()) safe.name='预览';
      safe.version=1;
      request('/api/my-models/preview','POST',{
        route:safe,
        protocol:'messages',
        body:{model:safe.id,messages:[{role:'user',content:'hi'}],max_tokens:64}
      }).then(function(v){
        if(seq!==previewSeq) return;
        livePlan=v.plan;
        updateCustomLiveBadges();
      }).catch(function(){ if(seq===previewSeq) livePlan=null; });
    }, 60);
  }

  function addCustomCard(prov, mod, atIdx){
    var c=candidate(prov,mod);
    if(draft.mode==='same-model' && draft.candidates[0] && draft.candidates[0].modelIdentity){
      c.modelIdentity=draft.candidates[0].modelIdentity;
    }
    if(typeof atIdx==='number' && atIdx>=0 && atIdx<=draft.candidates.length){
      draft.candidates.splice(atIdx,0,c);
      selectedIdx=atIdx;
    } else {
      draft.candidates.push(c);
      selectedIdx=draft.candidates.length-1;
    }
    dirty=true;
    render();
  }

  function renderCustom(){
    if(!draft || !editor) return;
    if(selectedIdx>=draft.candidates.length) selectedIdx=Math.max(0,draft.candidates.length-1);
    var port=(data&&data.proxyPort)||8788;
    var displayId=(draft.id && draft.id!=='my/')?draft.id:'my/example';
    var selCand=draft.candidates[selectedIdx]||null;

    var html='<div class="board-head">'
      +'<div class="fields" style="flex:1;min-width:280px">'
      +'<label class="field">逻辑 ID（客户端 --model 名称）<input class="input" id="routeId" '+(expected!==null?'disabled':'')+' value="'+esc(draft.id)+'" placeholder="my/gemini-go"></label>'
      +'<label class="field">显示名称<input class="input" id="routeName" value="'+esc(draft.name)+'" placeholder="如：主力 Gemini + 兜底"></label>'
      +'</div>'
      +'<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'
      +'<label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer"><input type="checkbox" id="routeEnabled" '+(draft.enabled?'checked':'')+'> 启用</label>'
      +'<button type="button" class="btn primary" id="save">💾 保存线路</button>'
      +'<button type="button" class="btn sm" id="copyId">复制 model</button>'
      +'<button type="button" class="btn sm" id="copyConfig">复制配置</button>'
      +'<span id="message" role="status"></span>'
      +'</div></div>';

    html+='<div class="flow-track">'
      +'<div class="flow-entry"><span class="eyebrow">CLIENT ENTRY</span><code>'+esc(displayId)+'</code><span class="muted" style="font-size:11px">/model '+esc(displayId)+'</span></div>';

    draft.candidates.forEach(function(c,i){
      var accTxt=c.accounts.mode==='all'?'自动优选 ('+poolSummary(c.provider)+')':'指定 '+c.accounts.ids.length+' 个账号';
      html+='<div class="flow-link">━━▶<span>#'+(i+1)+'</span></div>'
        +'<div class="candidate'+(i===selectedIdx?' is-selected':'')+'" draggable="true" data-index="'+i+'">'
        +'<div class="node-top"><strong class="node-rank"><span class="node-Grip">⠿</span> 候选 '+(i+1)+'</strong>'
        +'<span style="display:inline-flex;gap:4px;align-items:center">'
        +'<input type="checkbox" data-card-enable="'+i+'" '+(c.enabled?'checked':'')+'>'
        +'<button type="button" class="icon-btn" data-action="up" data-cidx="'+i+'" '+(i===0?'disabled':'')+'>◀</button>'
        +'<button type="button" class="icon-btn" data-action="down" data-cidx="'+i+'" '+(i===draft.candidates.length-1?'disabled':'')+'>▶</button>'
        +'<button type="button" class="icon-btn danger" data-action="remove" data-cidx="'+i+'" '+(draft.candidates.length<=1?'disabled':'')+'>✕</button>'
        +'</span></div>'
        +'<div class="node-prov">'+esc(provLabel(c.provider))+'</div>'
        +'<div class="node-mod">'+esc(c.model||'未选模型')+'</div>'
        +'<div class="node-hit standby">实时测算中…</div>'
        +'<div class="node-foot"><span>'+esc(accTxt)+'</span><span style="color:#58a6ff">点此调参</span></div>'
        +'</div>';
    });

    html+='<div class="flow-link">━━▶</div>'
      +'<div class="drop-add" id="add"><strong style="font-size:18px">＋</strong><span>拖入下方供应商胶囊<br>或点击新增下一张卡</span></div>'
      +'</div>';

    var provList=(data && Array.isArray(data.providers))?data.providers:['opencode-go'];
    html+='<div class="palette-bar"><div class="palette-head"><span>📦 <b>可用供应商胶囊池</b>（按住拖进上方画布任意位置，或点击直接追加到末尾）：</span></div><div class="palette-chips">'
      +provList.slice().sort(function(a,b){return poolStats(b).ready-poolStats(a).ready;}).map(function(p){
        var st=poolStats(p);
        return '<div class="sup-pill'+(st.ready===0?' is-empty':'')+'" draggable="true" data-pal-prov="'+esc(p)+'"><span class="node-Grip">⠿</span><b>'+esc(provLabel(p))+'</b><span class="muted" style="font-size:11px">'+esc(st.ready+'/'+st.total)+'</span></div>';
      }).join('')
      +'</div></div>';

    if(selCand){
      var cModels=((data&&data.models&&data.models[selCand.provider])||[]).slice();
      if(selCand.model && cModels.indexOf(selCand.model)<0) cModels.unshift(selCand.model);
      var pAccs=((data&&data.accounts)||[]).filter(function(a){return a.integration===integration(selCand.provider);});
      var picked=(selCand.accounts.mode==='ids' && Array.isArray(selCand.accounts.ids))?selCand.accounts.ids:[];

      html+='<div class="inspector" id="cardInspector">'
        +'<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">'
        +'<strong style="font-size:13px;color:#9ecbff">⚙️ 正在配置：候选 '+(selectedIdx+1)+'（'+esc(provLabel(selCand.provider))+'）</strong>'
        +'<span class="muted" style="font-size:12px">点击画布上其他卡片可切换编辑对象</span></div>'
        +'<div class="fields">'
        +'<label class="field">供应商<select data-ins-field="provider">'+options(provList,selCand.provider,function(p){return provLabel(p)+' ('+poolSummary(p)+')';})+'</select></label>'
        +'<label class="field">实际模型<select data-ins-field="model"><option value="">选择模型</option>'+options(cModels,selCand.model)+'</select></label>'
        +'<label class="field">账号分配<select data-ins-field="pool"><option value="all"'+(selCand.accounts.mode==='all'?' selected':'')+'>自动优选全部可用号（按最低压力）</option><option value="ids"'+(selCand.accounts.mode==='ids'?' selected':'')+'>手动点选指定账号胶囊</option></select></label>'
        +'</div>';
      if(selCand.accounts.mode==='ids'){
        html+='<div class="acct-chips">'+(pAccs.length?pAccs.map(function(a){
          var on=picked.indexOf(a.id)>=0;
          var dotCls=a.ready!==false?'ok':(a.pendingReset?'warn':'bad');
          var note=a.pendingReset?' · 待重置':(typeof a.pressure==='number'?' · '+Math.round(a.pressure*100)+'%':'');
          return '<label class="acct-chip'+(on?' is-picked':'')+'"><input type="checkbox" style="display:none" data-ins-acc="'+esc(a.id)+'" '+(on?'checked':'')+'><span class="dot '+dotCls+'"></span>'+esc(a.label||a.id)+esc(note)+'</label>';
        }).join(''):'<span class="muted">该渠道暂无账号</span>')+'</div>';
      }
      html+='</div>';
    }

    html+='<details class="adv-drawer"><summary>高级调试（路由模式 / 报文预演'+(expected!==null?' / 会话重新选路':'')+'）</summary>'
      +'<div style="display:grid;gap:10px;margin-top:10px">'
      +'<div class="fields"><label class="field">模式<select id="routeMode"><option value="cross-model"'+(draft.mode==='cross-model'?' selected':'')+'>允许混合</option><option value="same-model"'+(draft.mode==='same-model'?' selected':'')+'>保持同一模型身份</option></select></label>'
      +(draft.mode==='same-model'?'<label class="field">同一模型身份声明<input class="input" id="identity" value="'+esc(draft.candidates[0]&&draft.candidates[0].modelIdentity||'')+'"></label>':'')
      +'<label class="field">协议<select id="protocol"><option value="messages">Messages</option><option value="responses">Responses</option></select></label>'
      +'<label class="field">上下文窗口请求头（x-openselect-context-window）<input class="input" id="contextHeader"></label></div>'
      +'<label class="field">请求 JSON<textarea class="preview" id="body">'+esc(JSON.stringify({model:draft.id,messages:[{role:'user',content:'hi'}],max_tokens:100},null,2))+'</textarea></label>'
      +'<div><button type="button" class="btn" id="preview">预览选路</button></div>'
      +'<pre class="result" id="result"></pre>';

    if(expected!==null){
      html+='<section class="inspector"><h2>重新选路</h2><p class="muted">仅影响指定项目和完整会话的下一次请求；进行中的请求不取消。</p>'
        +'<div class="fields"><label class="field">项目<input class="input" id="reselectProject" value="local-default"></label>'
        +'<label class="field">完整会话 ID<input class="input" id="reselectSession" autocomplete="off"></label></div>'
        +'<div class="btnrow"><button type="button" class="btn" id="reselect">重新选路</button></div>'
        +'<div id="reselectResult" role="status"></div></section>';
    }
    html+='</div></details>';

    editor.innerHTML=html;

    if(expected!==null){
      var rs=document.getElementById('reselect');
      if(rs) rs.onclick=function(){
        var b=this,project=document.getElementById('reselectProject').value,session=document.getElementById('reselectSession').value,out=document.getElementById('reselectResult');
        if(!project.trim()||!session.trim()){out.textContent='请填写项目和完整会话 ID';return;}
        if(!confirm('重新选路仅影响此项目和会话的下一次请求，继续？'))return;
        b.disabled=true;
        request('/api/my-models/reselect','POST',{routeId:draft.id,project:project,session:session}).then(function(v){
          out.textContent=v.cleared?'已清除绑定；下一次请求将按顺序选路。':'当前没有绑定；下一次请求将按顺序选路。';
        }).catch(function(e){out.textContent=e.message;}).finally(function(){b.disabled=false;});
      };
    }

    var rId=document.getElementById('routeId');
    if(rId) rId.oninput=function(){ draft.id=this.value; dirty=true; };
    var rName=document.getElementById('routeName');
    if(rName) rName.oninput=function(){ draft.name=this.value; dirty=true; };
    var rEn=document.getElementById('routeEnabled');
    if(rEn) rEn.onchange=function(){ draft.enabled=this.checked; dirty=true; scheduleCustomPreview(); };
    var rMode=document.getElementById('routeMode');
    if(rMode) rMode.onchange=function(){
      draft.mode=this.value; dirty=true;
      if(draft.mode==='same-model'){
        var identVal=(draft.candidates[0]&&draft.candidates[0].modelIdentity)||'';
        draft.candidates.forEach(function(c){if(identVal)c.modelIdentity=identVal;else delete c.modelIdentity;});
      }
      render();
    };
    var identEl=document.getElementById('identity');
    if(identEl) identEl.oninput=function(){
      var v=this.value; dirty=true;
      draft.candidates.forEach(function(c){if(v)c.modelIdentity=v;else delete c.modelIdentity;});
    };

    editor.querySelectorAll('.candidate[data-index]').forEach(function(el){
      var i=Number(el.dataset.index);
      el.onclick=function(ev){
        var tg=ev&&ev.target;
        if(tg && (tg.tagName==='INPUT' || tg.tagName==='BUTTON')) return;
        selectedIdx=i;
        renderCustom();
      };
      el.ondragstart=function(ev){
        dragPayload={kind:'custom-card',index:i};
        el.classList.add('is-dragging');
        if(ev&&ev.dataTransfer){ ev.dataTransfer.effectAllowed='move'; try{ev.dataTransfer.setData('text/plain',String(i));}catch(e){} }
      };
      el.ondragend=function(){ dragPayload=null; el.classList.remove('is-dragging'); };
      el.ondragover=function(ev){
        if(!dragPayload || (dragPayload.kind!=='custom-card' && dragPayload.kind!=='palette')) return;
        if(ev&&ev.preventDefault) ev.preventDefault();
        el.classList.add('is-drop-target');
      };
      el.ondragleave=function(){ el.classList.remove('is-drop-target'); };
      el.ondrop=function(ev){
        if(ev&&ev.preventDefault) ev.preventDefault();
        el.classList.remove('is-drop-target');
        if(!dragPayload) return;
        if(dragPayload.kind==='palette'){
          addCustomCard(dragPayload.provider,defaultModelFor(dragPayload.provider),i);
        } else if(dragPayload.kind==='custom-card' && dragPayload.index!==i){
          var mv=draft.candidates.splice(dragPayload.index,1)[0];
          draft.candidates.splice(i,0,mv);
          selectedIdx=i; dirty=true; renderCustom();
        }
        dragPayload=null;
      };
    });

    editor.querySelectorAll('[data-card-enable]').forEach(function(chk){
      chk.onchange=function(){
        var ix=Number(this.dataset.cardEnable);
        draft.candidates[ix].enabled=this.checked;
        dirty=true; renderCustom();
      };
    });

    editor.querySelectorAll('[data-action]').forEach(function(b){
      b.onclick=function(){
        var ix=Number(this.dataset.cidx), act=this.dataset.action;
        dirty=true;
        if(act==='remove'){
          if(draft.candidates.length>1) draft.candidates.splice(ix,1);
          if(selectedIdx>=draft.candidates.length) selectedIdx=draft.candidates.length-1;
        } else {
          var to=act==='up'?ix-1:ix+1;
          var tmp=draft.candidates[ix]; draft.candidates[ix]=draft.candidates[to]; draft.candidates[to]=tmp;
          selectedIdx=to;
        }
        renderCustom();
      };
    });

    editor.querySelectorAll('[data-pal-prov]').forEach(function(pill){
      var p=pill.dataset.palProv;
      pill.onclick=function(){ addCustomCard(p,defaultModelFor(p)); };
      pill.ondragstart=function(ev){
        dragPayload={kind:'palette',provider:p};
        if(ev&&ev.dataTransfer){ ev.dataTransfer.effectAllowed='copy'; try{ev.dataTransfer.setData('text/plain',p);}catch(e){} }
      };
      pill.ondragend=function(){ dragPayload=null; };
    });

    editor.querySelectorAll('[data-ins-field]').forEach(function(inp){
      inp.onchange=function(){
        if(!selCand) return;
        var f=this.dataset.insField;
        dirty=true;
        if(f==='provider'){
          selCand.provider=this.value;
          selCand.model=defaultModelFor(this.value);
          selCand.accounts={mode:'all'};
        } else if(f==='pool'){
          if(this.value==='all') selCand.accounts={mode:'all'};
          else {
            var rAccs=poolStats(selCand.provider).accs.filter(function(a){return a.ready!==false;}).map(function(a){return a.id;});
            selCand.accounts={mode:'ids',ids:rAccs.slice(0,1)};
          }
        } else {
          selCand[f]=this.value;
        }
        renderCustom();
      };
    });

    editor.querySelectorAll('[data-ins-acc]').forEach(function(chk){
      chk.onchange=function(){
        if(!selCand || !selCand.accounts || !Array.isArray(selCand.accounts.ids)) return;
        dirty=true;
        var aid=this.dataset.insAcc, arr=selCand.accounts.ids;
        if(this.checked){ if(arr.indexOf(aid)<0) arr.push(aid); }
        else { var k=arr.indexOf(aid); if(k>=0) arr.splice(k,1); }
        renderCustom();
      };
    });

    var addBox=document.getElementById('add');
    if(addBox){
      addBox.onclick=function(){ addCustomCard('opencode-go'); };
      addBox.ondragover=function(ev){
        if(!dragPayload) return;
        if(ev&&ev.preventDefault) ev.preventDefault();
        addBox.classList.add('is-drop-target');
      };
      addBox.ondragleave=function(){ addBox.classList.remove('is-drop-target'); };
      addBox.ondrop=function(ev){
        if(ev&&ev.preventDefault) ev.preventDefault();
        addBox.classList.remove('is-drop-target');
        if(!dragPayload) return;
        if(dragPayload.kind==='palette') addCustomCard(dragPayload.provider,defaultModelFor(dragPayload.provider));
        else if(dragPayload.kind==='custom-card'){
          var mv=draft.candidates.splice(dragPayload.index,1)[0];
          draft.candidates.push(mv);
          selectedIdx=draft.candidates.length-1; dirty=true; renderCustom();
        }
        dragPayload=null;
      };
    }

    var sv=document.getElementById('save');
    if(sv) sv.onclick=function(){
      var b=this; b.disabled=true; delete draft.checked;
      request('/api/my-models','POST',{route:draft,expectedVersion:expected}).then(function(v){
        draft=v.route; expected=v.route.version; dirty=false;
        return load(true).then(function(){ render(); msg('✓ 已保存！用 /model '+draft.id+' 调用'); });
      }).catch(function(e){ msg(e.message,true); }).finally(function(){ b.disabled=false; });
    };
    var cpI=document.getElementById('copyId');
    if(cpI) cpI.onclick=function(){ clipText(draft.id); };
    var cpCf=document.getElementById('copyConfig');
    if(cpCf) cpCf.onclick=function(){ clipText(JSON.stringify({base_url:'http://127.0.0.1:'+port+'/v1',api_key:'YOUR_API_KEY',model:draft.id},null,2)); };

    var prEl=document.getElementById('protocol');
    if(prEl) prEl.onchange=function(){
      document.getElementById('body').value=JSON.stringify(this.value==='messages'?{model:draft.id,messages:[{role:'user',content:'hi'}],max_tokens:100}:{model:draft.id,input:'hi'},null,2);
    };
    var pvBtn=document.getElementById('preview');
    if(pvBtn) pvBtn.onclick=function(){
      var out=document.getElementById('result'),body;
      try{body=JSON.parse(document.getElementById('body').value);}catch(e){out.textContent='JSON 无效';return;}
      request('/api/my-models/preview','POST',{route:draft,protocol:document.getElementById('protocol').value,contextHeader:document.getElementById('contextHeader').value,body:body}).then(function(v){
        livePlan=v.plan;
        updateCustomLiveBadges();
        var p=v.plan;
        out.textContent=draft.candidates.map(function(c,i){
          var chosen=p.candidates.find(function(x){return x.candidate.id===c.id;});
          var skipped=p.skipped.filter(function(x){return x.candidateId===c.id;}).map(function(x){return x.reason+(x.detail?' ('+x.detail+')':'');});
          return (i+1)+'. '+c.provider+' / '+c.model+' — '+(chosen?'可用账号: '+chosen.accountIds.join(', '):'跳过')+(skipped.length?'；'+skipped.join(', '):'');
        }).join('\\n');
      }).catch(function(e){out.textContent=e.message;});
    };

    updateCustomLiveBadges();
    scheduleCustomPreview();
  }

  function render(){
    if(activeView==='coding-auto') renderCodingAuto();
    else if(activeView==='gemini-auto') renderBuiltinView(data&&data.geminiAuto,'my/gemini-custom','我的 Gemini 线路','零充值自动走 OpenCode Go Argon ➔ OpenDesign 1M 兜底');
    else if(activeView==='gpt-auto') renderBuiltinView(data&&data.gptAuto,'my/gpt-custom','我的 GPT 线路','优先走 ChatGPT 订阅 ➔ 限流自动切 OpenCode Go GPT');
    else renderCustom();
  }

  function initCodingState(){
    var saved=(data && data.codingAuto && Array.isArray(data.codingAuto.order))?data.codingAuto.order:['zai','minimax','opencode'];
    codingMode=(data && data.codingAuto && data.codingAuto.routingMode)||'manual';
    codingOrder=saved.map(function(s){return {id:s,enabled:true};});
    ALL_CODING_STEPS.forEach(function(s){
      if(saved.indexOf(s)<0) codingOrder.push({id:s,enabled:false});
    });
  }

  function load(keepCurrent){
    return fetch('/api/my-models').then(function(r){if(!r.ok)throw Error('加载失败');return r.json();}).then(function(v){
      data=v;
      if(!keepCurrent) initCodingState();
      syncTabClasses();
      render();
      fetchCodingPreview();
    }).catch(function(e){if(editor) editor.textContent=e.message;});
  }

  if(tabCoding) tabCoding.onclick=function(){ activeView='coding-auto'; syncTabClasses(); render(); fetchCodingPreview(); };
  if(tabGem) tabGem.onclick=function(){ activeView='gemini-auto'; syncTabClasses(); render(); };
  if(tabGpt) tabGpt.onclick=function(){ activeView='gpt-auto'; syncTabClasses(); render(); };

  var newBtn=document.getElementById('newRoute');
  if(newBtn) newBtn.onclick=function(){
    activeView='custom';
    draft={id:'my/',name:'',enabled:true,version:1,mode:'cross-model',candidates:[candidate()]};
    expected=null; selectedIdx=0; dirty=true; livePlan=null;
    syncTabClasses(); render();
  };
  var tplZero=document.getElementById('tplGeminiZero');
  if(tplZero) tplZero.onclick=function(){
    activeView='custom';
    draft={id:'my/gemini-go',name:'零充值 Gemini 4 编码链',enabled:true,version:1,mode:'cross-model',candidates:[candidate('opencode-go','gemini-4-argon-contributor'),candidate('opendesign','deepseek-v4.1-flash'),candidate('zai','glm-5.3-flash')]};
    expected=null; selectedIdx=0; dirty=true; livePlan=null;
    syncTabClasses(); render();
  };
  var tplMain=document.getElementById('tplGptMain');
  if(tplMain) tplMain.onclick=function(){
    activeView='custom';
    draft={id:'my/gpt-main',name:'GPT 跨渠道主备',enabled:true,version:1,mode:'cross-model',candidates:[candidate('chatgpt',preferredCgModel()),candidate('opencode-go',preferredGoGptModel())]};
    expected=null; selectedIdx=0; dirty=true; livePlan=null;
    syncTabClasses(); render();
  };

  load(false);
})();
</script></body></html>`;
}
