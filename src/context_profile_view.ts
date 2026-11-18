/** The profile is read only from the selected trace detail, never from a separate request. */
export const CONTEXT_PROFILE_CSS = `
  .context-profile { margin:16px 0 20px; padding:11px 0 0; border-top:1px solid #344457; }
  .context-profile > summary { color:#a9d8ee; cursor:pointer; padding:6px 0; font-size:14px; font-weight:600; }
  .context-profile > summary:focus-visible { outline:2px solid #86b7ff; outline-offset:3px; }
  .context-profile__note { margin:9px 0; color:#b8c8d7; font-size:13px; line-height:1.6; overflow-wrap:anywhere; }
  .context-profile__reference { color:#edc693; }
  .context-profile__table { width:100%; border-collapse:collapse; margin:12px 0; table-layout:fixed; font-size:13px; line-height:1.5; }
  .context-profile__table th, .context-profile__table td { border-bottom:1px solid #29394b; padding:7px 8px 7px 0; text-align:left; vertical-align:top; white-space:normal; overflow:visible; text-overflow:clip; overflow-wrap:anywhere; }
  .context-profile__table thead th { color:#9fb2c4; font-weight:500; font-size:12px; }
  .context-profile__table tbody th { color:#e2ebf3; font-weight:600; }
  .context-profile__table th:first-child { width:29%; }
  .context-profile__table th:nth-child(2) { width:19%; }
  .context-profile__table td:last-child { color:#c8d6e2; }
  .context-profile__estimate { color:#e4edf5; }
  @media (max-width:620px) {
    .context-profile__table { font-size:12px; }
    .context-profile__table th:first-child { width:31%; }
    .context-profile__table th:nth-child(2) { width:20%; }
    .context-profile__table th, .context-profile__table td { padding-right:5px; }
  }
`;

/** This source is inserted inside the overview's existing browser closure. */
export const CONTEXT_PROFILE_SCRIPT = String.raw`
  function renderContextProfile(profile){
    var t=function(zh,en){return osT(zh,en);};
    var summary='<summary>'+esc(t('上下文构成','Context composition'))+'</summary>';
    var start='<details class="context-profile">'+summary;
    var paragraph=function(text,extra){return '<p class="context-profile__note'+(extra?' '+extra:'')+'">'+esc(text)+'</p>';};
    if(!profile || typeof profile!=='object' || Array.isArray(profile)){
      return start+paragraph(t('该请求暂无本进程画像（可能是历史请求、服务重启、进程分离或画像已淘汰）。','No profile is available in this process for this request (it may be historical, after a restart, in another process, or evicted).'))+'</details>';
    }
    var result=start+paragraph(profile.scope==='submitted_input_only'
      ?t('本次可见输入，不等于完整会话/服务端历史。','This is the visible input for this request, not the full conversation or server-side history.')
      :t('画像范围未记录；不能视为完整会话或服务端历史。','Profile scope was not recorded; it is not a complete conversation or server-side history.'));
    var refs=profile.references && typeof profile.references==='object' ? profile.references : {};
    var refLabels=[];
    if(refs.previousResponse===true) refLabels.push('previous_response');
    if(refs.conversation===true) refLabels.push(t('会话引用','conversation reference'));
    if(refs.cachedContent===true) refLabels.push(t('缓存内容引用','cached content reference'));
    var refCount=number(refs.itemReferences);
    if(refCount!==null && refs.itemReferences>0) refLabels.push(t('引用项 ','item references ')+refCount);
    if(profile.coverage==='visible_input_with_server_reference' || refLabels.length){
      result+=paragraph(t('含服务端引用，本次可见范围受限','Server-side references limit the visible scope of this request')+(refLabels.length?' · '+refLabels.join(' · '):'')+'。','context-profile__reference');
    }
    var parts=profile.parts && typeof profile.parts==='object' && !Array.isArray(profile.parts)?profile.parts:{};
    var definitions=[
      ['system',t('系统指令/消息','System instructions / messages'),'text'],['developer',t('开发者消息','Developer messages'),'text'],
      ['user',t('用户消息','User messages'),'text'],['assistant',t('助手消息','Assistant messages'),'text'],
      ['toolCalls',t('工具调用','Tool calls'),'text'],['toolResults',t('工具结果','Tool results'),'text'],
      ['toolDefinitions',t('工具定义','Tool definitions'),'text'],['images',t('图片','Images'),'image'],
      ['thinkingOpaque',t('思考/不透明','Thinking / opaque'),'opaque'],['unknown',t('未知块','Unknown blocks'),'unknown']
    ];
    var missing=t('未记录','Not recorded');
    function metric(value,zh,en){var n=number(value);return n===null?missing:n+t(zh,en);}
    var rows=definitions.map(function(def){
      var part=parts[def[0]];
      if(!part || typeof part!=='object' || Array.isArray(part)) return '';
      if(part.count===0 && !(part.utf8Bytes>0) && !(part.encodedCharacters>0) && !(part.unmeasuredCount>0)) return '';
      var count=metric(part.count,' 项',' items'), volume;
      if(def[2]==='image'){
        volume=metric(part.encodedCharacters,' 编码字符',' encoded characters')+' · '+metric(part.unmeasuredCount,' 项未测量',' unmeasured');
      }else{
        volume=metric(part.utf8Bytes,' 字节',' bytes');
        if(def[2]==='opaque') volume+=' · '+metric(part.encodedCharacters,' 编码字符',' encoded characters');
        if(def[2]==='opaque' || def[2]==='unknown') volume+=' · '+metric(part.unmeasuredCount,' 项未测量',' unmeasured');
      }
      return '<tr><th scope="row">'+esc(def[1])+'</th><td>'+esc(count)+'</td><td>'+esc(volume)+'</td></tr>';
    }).join('');
    if(rows){
      result+='<table class="context-profile__table"><thead><tr><th scope="col">'+esc(t('类型','Type'))+'</th><th scope="col">'+esc(t('数量','Count'))+'</th><th scope="col">'+esc(t('体量','Size'))+'</th></tr></thead><tbody>'+rows+'</tbody></table>';
      result+=paragraph(t('角色数量为指令或消息条数；工具和其他类型为项数。编码字符不代表图片像素、图片 token 或密文原文大小。','Role counts are instructions or messages; tool and other counts are items. Encoded characters are not image pixels, image tokens, or decrypted content size.'));
    }else{
      result+=paragraph(t('未展示非零构成项；部分字段可能未记录。','No nonzero composition items are shown; some fields may not have been recorded.'));
    }
    var estimate=profile.estimate && typeof profile.estimate==='object'?profile.estimate:{};
    if(estimate.method==='utf8_value_bytes_div_4' && estimate.estimated===true){
      var tokens=number(estimate.tokens);
      result+=paragraph((tokens===null?t('Token 估算未记录','Token estimate not recorded'):t('约 ','About ')+tokens+t(' Token（估算）',' tokens (estimated)'))+t(' · UTF-8 字节 ÷ 4，向上取整。',' · UTF-8 bytes ÷ 4, rounded up.'),'context-profile__estimate');
      result+=paragraph(t('仅对可测值做局部粗估，非模型 tokenizer；不包含 JSON 结构、图片、不透明内容、未知块、未识别字段及服务端历史。估算不等于上游计费或缓存，不能表示完整上下文利用率或预算。','A rough estimate of measurable values only, not a model tokenizer; it excludes JSON structure, images, opaque content, unknown blocks, unrecognized fields, and server history. It is not upstream billing or cache, or a measure of full context utilization or budget.'));
    }else{
      result+=paragraph(t('估算方法未知或估算标记未记录，未展示 Token 估算；不能据此推断上游计费或缓存。','Estimate method is unknown or its estimate marker was not recorded; no token estimate is shown, and upstream billing or cache cannot be inferred.'));
    }
    return result+'</details>';
  }
`;
