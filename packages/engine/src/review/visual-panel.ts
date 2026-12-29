import { imageLabelScript, familyStyle, familyScript, coordinateScript } from "./family.ts";
// Served locally by the visual session. No external assets, OCR strings,
// persistent browser storage or automatic page confirmations.
export const VISUAL_PANEL_HTML=String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>逐页视觉复核</title>
<style>
*{box-sizing:border-box}
:root{font:15px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#203345;background:#f3f6f7;--accent:#116759;--line:#d6dfe2}
body{margin:0;display:flex;flex-direction:column;height:100dvh;min-height:500px}
[hidden]{display:none!important}
header,nav,.group,.title,footer,.box,.blockrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
dialog{width:min(410px,94vw);padding:24px;border:1px solid var(--line);border-radius:14px;color:inherit}
dialog::backdrop{background:#0b223967}dialog .group{justify-content:flex-end;margin-top:18px}
header,nav,footer{padding:10px 18px;justify-content:space-between;gap:10px 16px;background:white;border-bottom:1px solid var(--line)}
h1,h2,p{margin:0}
h1{font-size:19px;letter-spacing:.03em}h2{font-size:15px;font-weight:600}
small,#progress{color:#536777;font-size:13px}
button,input,select{font:inherit;font-size:14px;color:inherit;border:1px solid #bccbd1;background:white;min-height:34px;border-radius:7px;padding:5px 11px}
button,select{cursor:pointer}
button:hover:enabled{border-color:var(--accent);background:#e9f5f1;color:var(--accent)}
button:disabled{opacity:.48;cursor:default}
button.primary{color:white;background:var(--accent);border-color:var(--accent)}
button.primary:hover:enabled{background:#0a4f45;color:white}
:focus-visible{outline:3px solid #31988c;outline-offset:2px}
#jump{width:66px;padding-inline:6px}
#page{font-size:14px;color:#536777}#page.confirmed{color:var(--accent)}
#blacken{color:#903512}
#pageState{color:#794508;background:#fff3dd;border-radius:6px;font-size:13px;padding:3px 7px}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(208px,18vw);gap:12px;flex:1;min-height:0;margin:12px 16px}
section,aside{display:flex;flex-direction:column;min-width:0;min-height:0;border-radius:10px;overflow:hidden;background:white;border:1px solid var(--line)}
.title{padding:10px 12px;border-bottom:1px solid var(--line);justify-content:space-between;min-height:44px}
section .title{min-height:48px}
.viewport{flex:1;overflow:auto;overscroll-behavior:contain;background:#e3e9ec;scrollbar-gutter:stable}
canvas,img{width:var(--scale,100%);height:auto;display:block;background:white}
canvas{touch-action:auto;cursor:crosshair}canvas.draw{touch-action:none}
#touch{display:none}@media(any-pointer:coarse){#touch{display:inline-block}}
.title button{font-size:13px;min-height:25px;padding:2px 7px}
.title button[aria-pressed=true]{background:#ddf1ec;color:var(--accent)}
.loading .viewport>*{visibility:hidden}
#boxes{flex:1;overflow:auto;min-height:0}
.box{display:flex;flex-wrap:nowrap;padding:8px 10px;justify-content:space-between;border-bottom:1px solid #e7ecef;color:#344a59}
.box.selected{background:#edf8f6;box-shadow:inset 3px 0 var(--accent)}
.box button{font-size:13px;padding:4px 9px;min-height:32px;flex-shrink:0}
.box button.locate{flex:1;min-width:0;overflow-wrap:anywhere;text-align:left;font-size:14px;padding:3px;border-color:transparent;background:none}
#count{background:#eef2f4;padding:1px 8px;border-radius:12px;font-size:13px}
#hint{padding:9px 12px;border-top:1px solid var(--line)}
.keep{color:#116759}.mask{color:#a5440c}
footer{border-top:1px solid var(--line);border-bottom:none;flex-wrap:nowrap}
.feedback{flex:1;font-size:14px;overflow-wrap:anywhere;max-height:80px;overflow:auto}
#status.error{color:#a13321}
#blockdetail{border-top:1px solid #c45d47;background:#fff5ed;padding:5px 16px;overflow:auto;max-height:110px}
.blockrow{margin:6px 0;font-size:14px}
#switch{display:none}
@media(max-width:1030px){
 main{margin:8px;gap:8px;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 192px}
 .title{padding:7px}.title small{display:none}
 header,nav,footer{padding:8px 10px;gap:7px}
 .group{gap:5px}.box{padding:6px}button{padding:4px 8px}
}
@media(max-width:780px){
 body{min-height:650px}
 main{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(190px,1fr) 145px}
 #switch{display:inline-block}
 section:not(.active){display:none}
 aside .title{min-height:32px;padding:4px 10px}
 #hint{display:none}.box{padding:4px 10px}
 h1{font-size:17px}#progress{font-size:12px}
 .feedback{max-height:64px}
}
${familyStyle}
:root{--line:var(--edge);--accent:var(--ink);font:14px/1.625 var(--face);color:var(--ink);background:var(--soft)}
header,nav,footer,section,aside,button,input,select,dialog{background:var(--paper);border-color:var(--line);color:var(--ink)}
button.primary,button.primary:hover:enabled{background:var(--ink);color:var(--paper)}
button:hover:enabled,.title button[aria-pressed=true],.box.selected{background:var(--fill);color:var(--ink)}
.viewport{background:var(--fill)}.box{color:var(--ink);border-color:var(--line)}
small,#page,#progress,#count{color:var(--weak)}#count{background:var(--soft)}
.keep{color:var(--good)}.mask,#blacken{color:var(--warn)}#status.error,#draft.error{color:var(--bad)}
#blockdetail{color:#58291e}#pageState{color:#6c4300}
header h1{font-size:18px}
@media(max-width:780px){body{min-height:740px}header,nav{gap:5px}.group{flex-wrap:wrap}}

</style></head>
<body>
<header>
 <div class="group"><h1>逐页复核</h1><span id="progress">正在载入文档…</span></div>
 <div class="group" data-family-tools><button id="cancel" disabled>取消复核</button><button id="apply" class="primary" disabled>签署并保存</button><button id="close" hidden>关闭复核</button></div>
</header>
<nav aria-label="页面和缩放" hidden>
 <div class="group"><button id="prev" title="上一页（←）">上一页</button>
 <input id="jump" type="number" min="1" value="1" aria-label="前往第几页，按回车跳转">
 <span id="page"></span><button id="next" title="下一页（→）">下一页</button><button id="pending">下一待核页</button></div>
 <div class="group"><button id="smaller" aria-label="缩小">−</button><button id="zoom" title="适应宽度">100%</button><button id="larger" aria-label="放大">＋</button><button id="switch">看结果</button><button id="undo" title="撤销本页上一步（Ctrl + Z）">撤销</button><button id="redo" title="重做（Ctrl + Shift + Z）">重做</button><button id="coordinates">按坐标补框</button><button id="blacken" hidden>整页涂黑</button></div>
</nav>
<main class="loading" id="workspace">
 <section id="originalPane" class="active">
  <div class="title"><h2>原图</h2><button id="touch" aria-pressed="false">触摸补框</button><button id="hideBoxes" aria-pressed="false">隐藏框线</button><span id="pageState" hidden></span></div>
  <div id="left" class="viewport" tabindex="0" aria-label="原图与遮盖框"><canvas id="original"></canvas></div>
 </section>
 <section id="resultPane">
  <div class="title"><h2>遮盖结果</h2><small>与原图同步滚动</small></div>
  <div id="right" class="viewport" tabindex="0" aria-label="实际遮盖预览"><img id="candidate" alt="当前页实际遮盖后的图像"></div>
 </section>
 <aside><div class="title"><h2>本页区域 <span id="count"></span></h2>
 <select id="filter" aria-label="筛选区域" disabled><option value="all">全部</option><option value="mask">遮盖</option><option value="keep">保留</option></select></div>
 <div id="boxes"></div>
 <small id="hint"><span class="mask">橙框遮盖</span> · <span class="keep">绿框保留</span><br>同一区域有重叠时，以实际结果为准。</small></aside>
</main>
<div id="blockdetail" role="region" aria-label="复查疑点" hidden></div>
<footer><div class="feedback"><p id="draft" role="status" hidden></p><p id="status" role="status">正在获取预览…</p></div><button id="retry" hidden>重新载入</button><button id="continue" class="primary" title="确认本页后查看下一待核页（Ctrl + Shift + Enter）" hidden disabled>确认并继续</button><button id="confirm" class="primary" title="确认本页（Ctrl + Enter）" disabled>确认本页</button></footer>
<dialog id="question" aria-labelledby="askText">
 <p id="askText"></p>
 <div class="group"><button id="dismiss" autofocus>返回</button><button class="primary" id="accept">确认</button></div>
</dialog>
<script>
'use strict';
const $=id=>document.getElementById(id),base=location.pathname.replace(/\/$/,''),canvas=$('original'),ctx=canvas.getContext('2d');
const studioToken=new URLSearchParams(location.hash.slice(1)).get('studio'), mobile=matchMedia('(max-width:780px)');
const STATE_LABEL={blank:'可能空白',unsolved:'未识别',abnormal:'范围异常',overmask:'遮盖过多'},BLOCKING=['unsolved','abnormal','overmask'];
${imageLabelScript}
const MESSAGES={
 visual_unresolved_page_requires_disposition:'本页需先手动补框或整页涂黑，再复核结果。',
 visual_delivery_gate_failed:'交付检查未通过，请重新核对本页。',
 visual_perception_residual_requires_review:'复查发现可能遗漏的区域，请逐项核对后重新保存。',
 visual_ocr_legal_facts_changed:'复查发现金额或日期有差异。请检查重叠框，避免遮住这些内容。',
 visual_page_not_ready:'本页还在识别，可先复核其他页。',
 visual_session_busy_or_closed:'正在处理或复核已结束，请稍候再试。',
 visual_revision_stale:'这一页已变更，请重新载入后核对。',
 visual_preview_stale:'预览已失效，请重新载入当前页。',
 visual_undo_empty:'本页没有可撤销的操作。',
 visual_box_invalid:'框选范围无效，请在原图上重新拖框。',
 visual_origin_rejected:'此复核链接已失效，请从工作台重新进入。',
 visual_actual_preview_required:'请重新查看本页的遮盖结果，再确认。',
 visual_save_failed:'保存失败，请检查目标位置可写且没有同名文件，再重试。'
};
const category=b=>KIND_LABEL[b.category]||(b.category&&b.category.startsWith('org_')?'机构':KIND_LABEL[b.kind]||'待核区域');
let state,page=0,busy=false,drag=null,scale=100,previewLoaded=false,seen=false,selected=null,image=null,imagePage=-1;
let finding=null;
const current=()=>state.pages[page];
const reviewing=()=>state&&['reviewing','detecting'].includes(state.phase);
const blocking=p=>p.assessment&&BLOCKING.includes(p.assessment.state);
const needsAction=p=>!!p.uncoveredIds?.length||(blocking(p)&&!p.boxes.some(b=>b.kind==='manual'&&b.decision==='mask'));
const editable=()=>reviewing()&&previewLoaded&&current().assessment;
const say=(text,error=false)=>{$('status').textContent=text;$('status').className=error?'error':'';};
async function api(path,body,asImage=false){
 const headers=studioToken?{'x-lca-token':studioToken}:{};
 const init={headers,cache:'no-store'};
 if(body!==undefined)Object.assign(init,{method:'POST',body:JSON.stringify(body),headers:{...headers,'content-type':'application/json','x-lca-review':'1'}});
 const response=await fetch(base+'/api/'+path,init);
 if(response.ok&&asImage){
  const url=URL.createObjectURL(await response.blob()),img=new Image();
  try{img.src=url;await img.decode();return img;}finally{URL.revokeObjectURL(url);}
 }
 const value=await response.json();
 if(!response.ok){const error=Error(value.error);error.pages=value.pages;throw error;}
 return value;
}
function controls(){
 if(!state)return;
 const draft=state.manualDraft;
 if(draft){
  const messages=[];
  if(draft.writeFailed)messages.push('补框未保存。请勿退出，检查本机存储后再次编辑，或在本次完成核对。');
  if(draft.invalid)messages.push('上次补框无法核验，未恢复。请逐页检查漏遮并重新补框。');
  if(draft.skipped.length)messages.push('第 '+draft.skipped.join('、')+' 页画面有变，未恢复这些页的补框。请重新检查漏遮。');
  if(draft.restored)messages.push('已恢复 '+draft.restored+' 处补框。上次的保留和确认未沿用，请重新核对。');
  if(draft.saved&&!draft.writeFailed)messages.push('补框变更已保存到本机。');
  if(!messages.length)messages.push('手工补框会保存在本机，重新打开后需逐页确认。');
  const note=$('draft'),text=messages.join(' ');
  note.hidden=state.phase==='applied';
  note.className=draft.writeFailed||draft.invalid||draft.skipped.length?'error':'';
  if(note.textContent!==text)note.textContent=text;
 }
 const p=current(),n=state.pages.length,confirmed=state.pages.filter(p=>p.confirmed).length,ready=state.pages.filter(p=>p.assessment).length;
 $('progress').textContent='已确认 '+confirmed+' / '+n+' 页'+(state.phase==='detecting'?' · 已识别 '+ready+' 页':'');
 if(document.activeElement!==$('jump'))$('jump').value=page+1;
 $('jump').max=n;$('jump').disabled=busy;
 $('page').textContent='/ '+n+' 页 · '+(p.confirmed?'已确认':p.assessment?'待确认':'识别中');
 $('page').className=p.confirmed?'confirmed':'';
 $('pageState').hidden=!p.assessment||!STATE_LABEL[p.assessment.state];
 if(!$('pageState').hidden)$('pageState').textContent=STATE_LABEL[p.assessment.state];
 $('prev').disabled=busy||!page;$('next').disabled=busy||page===n-1;
 const pending=state.pages.some((p,i)=>i!==page&&p.assessment&&!p.confirmed);
 $('pending').disabled=busy||!pending;
 $('pending').hidden=n===1;
 $('blacken').hidden=!blocking(p)||!editable();$('blacken').disabled=busy;
 $('coordinates').disabled=busy||!editable();$('redo').disabled=busy||!editable()||!p.canRedo;
 $('undo').disabled=busy||!editable()||!p.canUndo;
 $('confirm').disabled=busy||!editable()||!seen||p.confirmed||needsAction(p);
 $('continue').hidden=!reviewing()||p.confirmed||!pending;
 $('continue').disabled=$('continue').hidden||$('confirm').disabled;
 $('confirm').classList.toggle('primary',$('continue').hidden);
 $('confirm').textContent=p.confirmed?'本页已确认':'确认本页';
 $('apply').disabled=busy||!state.perceptionReady||confirmed!==n||state.phase!=='reviewing';
 $('cancel').disabled=busy||!reviewing();$('close').hidden=!!studioToken||state.phase!=='applied';
 $('close').disabled=busy;
 $('cancel').hidden=$('apply').hidden=!reviewing()&&state.phase!=='applying';
 $('filter').disabled=busy;
 document.querySelectorAll('#boxes button[data-edit]').forEach(b=>b.disabled=busy||!editable());
}
function paint(){
 if(!image||imagePage!==page)return;
 if(canvas.width!==image.naturalWidth||canvas.height!==image.naturalHeight){canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;}
 ctx.drawImage(image,0,0);
 if($('hideBoxes').ariaPressed==='true')return;
 const unit=canvas.width/Math.max(1,canvas.getBoundingClientRect().width||$('right').clientWidth);
 ctx.lineWidth=Math.max(2,1.8*unit);
 for(const b of current().boxes){
  const active=b.id===selected;
  ctx.strokeStyle=active?'#205fc0':b.decision==='mask'?'#c45212':'#117958';
  ctx.fillStyle=active?'#205fc026':b.decision==='mask'?'#e5660910':'#00865711';
  ctx.fillRect(b.x,b.y,b.width,b.height);ctx.strokeRect(b.x,b.y,b.width,b.height);
  const size=Math.max(12,12*unit);ctx.font='bold '+size+'px system-ui';
  const text='#'+b.id,tw=ctx.measureText(text).width+size*.35;
  const x=Math.max(0,Math.min(canvas.width-tw,b.x));
  const y=Math.min(canvas.height-size*1.35,Math.max(0,b.y>size*1.35?b.y-size*1.35:b.y+b.height));
  ctx.fillStyle=ctx.strokeStyle;ctx.fillRect(x,y,tw,size*1.35);ctx.fillStyle='white';ctx.fillText(text,x+size*.14,y+size);
 }
 if(finding){
  const {x,y,width,height}=finding;
  ctx.save();ctx.strokeStyle='#004dad';ctx.setLineDash([6*unit,3*unit]);
  ctx.strokeRect(x-2*unit,y-2*unit,width+4*unit,height+4*unit);ctx.restore();
 }
 if(drag){ctx.strokeStyle='#205fc0';ctx.strokeRect(drag.x,drag.y,drag.ex-drag.x,drag.ey-drag.y);}
}
function locate(b,fromCanvas=false){
 finding=b.id===null?b:null;
 $('hideBoxes').ariaPressed='false';$('hideBoxes').textContent='隐藏框线';selected=b.id;
 if(fromCanvas&&$('filter').value!=='all'&&$('filter').value!==b.decision){$('filter').value='all';list();}
 for(const row of $('boxes').children)row.classList.toggle('selected',Number(row.dataset.id)===selected);
 if(fromCanvas){$('boxes').querySelector('[data-id="'+b.id+'"]')?.scrollIntoView({block:'nearest'});}
 else{
  switchPane(false);
  const left=$('left'),factor=canvas.getBoundingClientRect().width/canvas.width;
  left.scrollTo((b.x+b.width/2)*factor-left.clientWidth/2,(b.y+b.height/2)*factor-left.clientHeight/2);
  sync(left,$('right'));
 }
 paint();
}
function button(label,fn){
 const b=document.createElement('button');b.textContent=label;b.onclick=fn;return b;
}
// Workbench panels may be embedded on a second loopback port. Browsers
// suppress window.confirm in such frames, so keep decisions in this page.
function ask(text,label,action){
 const dialog=$('question');
 $('askText').textContent=text;$('accept').textContent=label;
 $('dismiss').onclick=()=>dialog.close();
 $('accept').onclick=()=>{dialog.close();run(action);};
 dialog.showModal();
}
function list(){
 const area=$('boxes'),p=current(),filter=$('filter').value;
 const top=area.scrollTop;area.replaceChildren();
 $('count').textContent=p.boxes.length;
 const groups=new Map(),required=new Set(p.requiredIds);
 for(const b of p.boxes){
  if(filter!=='all'&&b.decision!==filter)continue;
  const row=document.createElement('div');row.className='box'+(b.id===selected?' selected':'');row.dataset.id=b.id;
  const jump=button('#'+b.id+' '+(required.has(b.id)?'指定必遮':category(b)),()=>locate(b));jump.className='locate '+b.decision;jump.title='定位到原图';
  const toggle=button(b.decision==='mask'?'保留':'恢复遮盖',()=>run(()=>change({op:b.decision==='mask'?'remove':'restore',id:b.id})));
  toggle.dataset.edit='1';toggle.setAttribute('aria-label',toggle.textContent+'第 '+b.id+' 框');
  row.append(jump,toggle);area.append(row);
  if(b.decision==='mask'&&b.kind!=='manual'){
   const key=b.category||b.kind;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(b);
  }
 }
 if(!area.childElementCount){
  const text=document.createElement('p');text.className='box';text.textContent=filter!=='all'?'没有符合条件的区域':p.assessment?'未发现候选框，请核对原图并按需补框。':'正在识别…';area.append(text);
 }
 for(const [key,items] of groups){
  if(items.length<2||items.some(b=>required.has(b.id)))continue;
  const label='本页全部 '+items.length+' 处'+category(items[0]);
  const keep=button('保留'+label,()=>ask('将不遮盖'+label+'，请确认均可保留。','确认保留',()=>change({op:'keep_category',category:key})));
  keep.dataset.keepCategory=key;keep.dataset.edit='1';
  const row=document.createElement('div');row.className='box';keep.style.flexShrink='1';row.append(keep);area.append(row);
 }
 area.scrollTop=top;controls();
}
function showBlocks(pages){
 if(finding){finding=null;paint();}
 const area=$('blockdetail');area.replaceChildren();area.hidden=!pages?.length;
 for(const item of pages||[]){
  const row=document.createElement('div');row.className='blockrow';
  const parts=['第 '+item.page+' 页 · '+(KIND_LABEL[item.kind]||'待核区域')+' · 残留 '+item.residuals+' 处'];
  if(item.money)parts.push('金额差异 '+item.money+' 处');
  if(item.dates)parts.push('日期差异 '+item.dates+' 处');
  row.append(parts.join('，'),button('转到该页',()=>run(()=>go(item.page-1))));
  let index=0;
  for(const {x,y,width,height} of item.boxes||[]){
   const n=++index;
   const jump=button('定位第 '+n+' 处',()=>run(async()=>{
    if(page!==item.page-1)await go(item.page-1);
    locate({x,y,width,height,id:null});
    say('蓝色虚线是复查疑点，尚未补遮。请对照原图确认范围。');
   }));
   const fix=button('加框遮盖('+x+','+y+' '+width+'×'+height+')',()=>run(async()=>{
    if(page!==item.page-1)await go(item.page-1);
    await change({op:'add',box:{x,y,width,height,shape:'rect'}});
   }));
   fix.className='blockfix';row.append(jump,fix);
  }
  area.append(row);
 }
}
function hint(){
 const p=current();
 if(state.phase==='applied')say(studioToken?'已签署，请回工作台下载。':'已签署并保存，请关闭复核。');
 else if(state.phase==='closed')say('复核已结束。');
 else if(!p.assessment)say('正在识别本页。可先查看其他已识别页面，全部完成后才能签署。');
 else if(p.uncoveredIds?.length)say('第 '+p.uncoveredIds[0]+' 框含指定必遮内容，请恢复遮盖或在原图补框。',true);
 else if(needsAction(p))say('本页识别不可靠，请在原图拖框补遮或整页涂黑，再确认。',true);
 else if(!seen)say('请点击“看结果”核对遮盖范围，再确认本页。');
 else if(p.confirmed)say(state.pages.every(p=>p.confirmed)?'全部页面已确认，可以签署并保存。':'已确认本页，请继续核对下一页。');
 else say('拖框补遮，点击框号定位。请核对金额和日期，像素遮盖不可还原。');
}
function sync(a,b){if(a.clientWidth&&b.clientWidth){b.scrollLeft=a.scrollLeft;b.scrollTop=a.scrollTop;}}
for(const [a,b] of [[$('left'),$('right')],[$('right'),$('left')]])a.onscroll=()=>sync(a,b);
function switchPane(result){
 const from=$(result?'left':'right'),to=$(result?'right':'left');
 const {scrollTop,scrollLeft}=from;
 const wasVisible=from.clientWidth>0;
 $('originalPane').classList.toggle('active',!result);$('resultPane').classList.toggle('active',result);
 $('switch').textContent=result?'看原图':'看结果';
 if(mobile.matches&&wasVisible){to.scrollLeft=scrollLeft;to.scrollTop=scrollTop;}
 if(previewLoaded){seen=seen||result||!mobile.matches;paint();controls();hint();}
}
function zoom(value){
 const view=mobile.matches&&$('resultPane').classList.contains('active')?$('right'):$('left');
 const x=(view.scrollLeft+view.clientWidth/2)/scale,y=(view.scrollTop+view.clientHeight/2)/scale;
 scale=Math.max(50,Math.min(value,400));
 $('workspace').style.setProperty('--scale',scale+'%');$('zoom').textContent=scale+'%';
 view.scrollTo(x*scale-view.clientWidth/2,y*scale-view.clientHeight/2);
 sync(view,view===$('left')?$('right'):$('left'));paint();
}
async function refresh(snapshot){
 previewLoaded=false;controls();$('workspace').classList.add('loading');say('正在生成预览…');
 state=snapshot||await api('state');const p=current();
 document.querySelector('nav').hidden=false;controls();list();
 if(!p.assessment){hint();return;}
 const query='page?page='+page+'&revision='+p.revision;
 const [original,candidate]=await Promise.all([imagePage===page?image:api(query+'&view=original',undefined,true),api(query+'&view=candidate',undefined,true)]);
 image=original;imagePage=page;paint();candidate.id='candidate';candidate.alt='实际遮盖后的页面';
 $('candidate').replaceWith(candidate);
 $('workspace').classList.remove('loading');$('retry').hidden=true;
 previewLoaded=true;seen=!mobile.matches||$('resultPane').classList.contains('active');controls();hint();
}
async function go(index,snapshot){
 if(!Number.isInteger(index)||index<0||index>=state.pages.length)throw Error('visual_page_not_ready');
 $('hideBoxes').ariaPressed='false';$('hideBoxes').textContent='隐藏框线';page=index;selected=null;finding=null;previewLoaded=false;$('filter').value='all';
 switchPane(false);$('left').scrollTo(0,0);$('right').scrollTo(0,0);$('boxes').scrollTop=0;
 await refresh(snapshot);
}
async function change(value){
 $('hideBoxes').ariaPressed='false';$('hideBoxes').textContent='隐藏框线';
 const snapshot=await api('decision',{...value,page,revision:current().revision});
 if(value.op==='confirm'){state=snapshot;paint();hint();controls();return;}
 showBlocks([]);if(value.op==='add')selected=snapshot.pages[page].boxes.at(-1).id;
 if(value.op==='undo'||value.op==='redo')selected=null;
 await refresh(snapshot);
}
async function poll(){
 if(busy||drag||$('question').open||!state||state.phase!=='detecting')return;
 const before=state;
 try{
  const next=await api('state');
  if(busy||drag||$('question').open||before!==state)return;
  if(current().revision!==next.pages[page].revision)return run(()=>refresh(next));
  state=next;controls();
  if(state.phase==='reviewing'){list();hint();}
  if(state.phase==='closed')say('后续页面识别失败，请返回并重新处理。',true);
 }catch{if(!busy){say('连接中断，请重新载入。',true);$('retry').hidden=false;}}
}
async function run(work){
 if(busy||drag)return;busy=true;controls();
 try{await work();}
 catch(error){
  if(error.pages)showBlocks(error.pages);
  else $('retry').hidden=false;
  say(MESSAGES[error.message]||'处理未完成，请重新载入。若连接已断开，请从工作台重新进入。',true);
 }finally{busy=false;controls();}
}
function point(e){
 const rect=canvas.getBoundingClientRect();
 return {x:Math.max(0,Math.min(canvas.width,(e.clientX-rect.left)*canvas.width/rect.width)),y:Math.max(0,Math.min(canvas.height,(e.clientY-rect.top)*canvas.height/rect.height))};
}
canvas.onpointerdown=e=>{
 if(busy||!editable()||drag||e.button!==0||$('hideBoxes').ariaPressed==='true')return;
 if(e.pointerType==='touch'&&!canvas.classList.contains('draw'))return;
 const p=point(e);drag={...p,ex:p.x,ey:p.y,id:e.pointerId};canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove=e=>{
 if(!drag||e.pointerId!==drag.id)return;
 const p=point(e);drag.ex=p.x;drag.ey=p.y;paint();
};
canvas.onpointerup=e=>{
 if(!drag||e.pointerId!==drag.id)return;
 const p=point(e),start=drag;drag=null;
 const x=Math.floor(Math.min(start.x,p.x)),y=Math.floor(Math.min(start.y,p.y));
 const width=Math.ceil(Math.max(start.x,p.x))-x,height=Math.ceil(Math.max(start.y,p.y))-y;
 if(Math.max(Math.abs(start.x-p.x),Math.abs(start.y-p.y))*canvas.getBoundingClientRect().width/canvas.width<3){
  const b=current().boxes.find(b=>x>=b.x&&x<=b.x+b.width&&y>=b.y&&y<=b.y+b.height);
  if(b)locate(b,true);else{selected=null;paint();list();}
 }else if(width>0&&height>0)run(()=>change({op:'add',box:{x,y,width,height,shape:'rect'}}));
 else paint();
};
canvas.onpointercancel=()=>{drag=null;paint();};
$('touch').onclick=()=>{$('touch').ariaPressed=String(canvas.classList.toggle('draw'));};
$('hideBoxes').onclick=()=>{
 const hidden=$('hideBoxes').ariaPressed!=='true';
 $('hideBoxes').ariaPressed=String(hidden);
 $('hideBoxes').textContent=hidden?'显示框线':'隐藏框线';
 if(previewLoaded)paint();
};
$('filter').onchange=list;
$('switch').onclick=()=>switchPane($('originalPane').classList.contains('active'));
$('prev').onclick=()=>run(()=>go(page-1));$('next').onclick=()=>run(()=>go(page+1));
$('continue').onclick=()=>run(async()=>{
 await change({op:'confirm'});
 await nextPending(state.phase==='reviewing'?state:undefined);
});
$('pending').onclick=()=>run(nextPending);
function nextPending(snapshot){
 const pages=state.pages;
 for(let i=1;i<pages.length;i++){const index=(page+i)%pages.length;if(!pages[index].confirmed&&pages[index].assessment)return go(index,snapshot);}
}
$('jump').onkeydown=e=>{if(e.key==='Enter'){const i=e.target.valueAsNumber;e.target.blur();run(()=>go(i-1));}};
$('jump').onblur=()=>setTimeout(controls,0);
$('smaller').onclick=()=>zoom(scale-25);$('larger').onclick=()=>zoom(scale+25);$('zoom').onclick=()=>zoom(100);
$('undo').onclick=()=>run(()=>change({op:'undo'}));
$('coordinates').onclick=()=>enterRectangle(current().width,current().height,box=>run(()=>change({op:'add',box})));
$('redo').onclick=()=>run(()=>change({op:'redo'}));
$('blacken').onclick=()=>ask('整页遮盖将使本页内容无法阅读，确认继续？','遮盖本页',()=>{const p=current();return change({op:'add',box:{x:0,y:0,width:p.width,height:p.height,shape:'rect'}});});
$('confirm').onclick=()=>run(()=>change({op:'confirm'}));
$('retry').onclick=()=>run(()=>refresh());
$('apply').onclick=()=>ask('确认全部 '+state.pages.length+' 页已核对？副本会移除原文字层，遮盖的像素不可还原。请保管原件，已下载的副本无法撤回。','确认签署并保存',async()=>{
 showBlocks([]);say('正在重新扫描并校验文件，请保持窗口打开…');
 const count=state.pages.length,steps=state.format==='pdf'?2*count:count;
 const timer=setInterval(async()=>{
  try{const s=await api('state');if(s.phase==='applying'&&busy&&state.phase==='reviewing')say('重新扫描与核验 · 已完成 '+s.verifiedPages+' / '+steps+' 页次，请保持窗口打开。');}catch{}
 },1800);
 try{await api('apply',{});state.phase='applied';hint();}finally{clearInterval(timer);}
});
function end(text){
 clearInterval(detectTimer);state.phase='closed';$('workspace').hidden=true;
 $('blockdetail').hidden=true;$('retry').hidden=true;document.querySelector('nav').hidden=true;
 $('continue').hidden=$('confirm').hidden=$('cancel').hidden=$('apply').hidden=true;say(text);
}
$('cancel').onclick=()=>ask('取消本次复核？未签署的结果不会导出。','确认取消',async()=>{await api('cancel',{});end('已取消，没有导出文件。');});
$('close').onclick=()=>run(async()=>{await api('shutdown',{});end('已关闭复核，交付文件已保存。');});
document.onkeydown=e=>{
 if(e.isComposing||e.target.closest('dialog')||e.target.matches('input,select')||busy||$('question').open)return;
 const id=(e.ctrlKey||e.metaKey)?(e.key.toLowerCase()==='z'?(e.shiftKey?'redo':'undo'):e.key==='Enter'?(e.shiftKey?'continue':'confirm'):''):e.key==='ArrowLeft'?'prev':e.key==='ArrowRight'?'next':'';
 if(id){e.preventDefault();if(!e.repeat||!['confirm','continue'].includes(id))$(id).click();}
 if(e.key==='Escape'&&drag){drag=null;paint();}
};
window.onresize=()=>{if(previewLoaded){if(!mobile.matches)seen=true;paint();controls();}};
const detectTimer=setInterval(poll,1500);run(()=>refresh());
${familyScript}
${coordinateScript}
</script></body></html>`;
