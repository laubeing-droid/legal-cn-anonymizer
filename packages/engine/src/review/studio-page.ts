import { familyScript, familyStyle } from "./family.ts";

// No remote resources, browser storage or service worker.
export const STUDIO_HTML=String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>文书脱敏 · 本机工作台</title>
<style>
*{box-sizing:border-box}
html{font:14px/1.625 var(--face);color:var(--ink);background:var(--soft)}
body,h1,h2,p,fieldset{margin:0} [hidden]{display:none!important}
button,input,select,textarea,summary{font:inherit;color:inherit}
header,.bar,.row,.title,.actions,.brand,.tools,.choice{display:flex;align-items:center;gap:12px}
header{min-height:64px;padding:12px max(4vw,20px);background:var(--paper);border-bottom:1px solid var(--edge);flex-wrap:wrap}
.brand{font-size:16px;font-weight:600;gap:9px}
.brand svg{padding:5px;color:var(--paper);background:var(--ink);border-radius:8px}
small,.muted,.local{color:var(--weak);font-size:13px}
.tools{margin-left:auto;gap:8px}
button,summary{cursor:pointer;background:var(--paper);border:1px solid var(--edge);padding:7px 14px;border-radius:8px;font-weight:500;line-height:1.5}
button:hover,summary:hover{background:var(--fill)}
button:disabled{cursor:wait;opacity:.65}
button.primary{background:var(--ink);color:var(--paper);border-color:var(--ink)}
button.primary:hover{opacity:.85}
.link{border-color:transparent;color:var(--weak);background:transparent}
main{max-width:1120px;margin:0 auto;padding:40px 32px}
h1{font-size:24px;font-weight:650;margin-bottom:4px;line-height:1.4}
h2{font-size:18px;font-weight:600}
.intro{color:var(--weak);margin-bottom:20px}
#portableWarning{border-left:3px solid var(--warn);background:var(--paper);padding:10px 14px;margin-bottom:20px}
.start{display:grid;grid-template-columns:1.75fr 1fr;gap:18px}
#drop,#preferences,#jobs{background:var(--paper);border:1px solid var(--edge);border-radius:14px}
#drop{text-align:center;padding:26px 24px;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px dashed color-mix(in srgb,var(--ink) 32%,var(--paper))}
#drop.over{border-color:var(--focus);box-shadow:inset 0 0 0 2px var(--focus)}
#drop svg{margin-bottom:14px}
#drop .actions{margin:18px 0 14px;justify-content:center}
#drop button{padding:10px 22px;font-size:15px}
#preferences{padding:22px;display:flex;flex-direction:column;justify-content:center}
details{margin-top:12px}details summary{padding:4px;border:none}details label{display:block;margin:6px 0}
#projectLine{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:15px}
#projectLine select{flex:1;min-width:140px}
#projectHelp{display:block;margin:-6px 0 14px}
#packList{max-height:38vh;overflow:auto;margin:12px 0}
#packList label{padding:8px;background:var(--fill);border-radius:6px;overflow-wrap:anywhere}
#packList input{margin-right:10px}
#backupItems{max-height:22vh;overflow:auto;overflow-wrap:anywhere;margin:12px 0;padding-left:24px}
#backupItems li{padding:3px 0}
fieldset{padding:0;border:none;min-width:0}
legend,.caption{font-weight:600;padding:0}
.choice{gap:4px;padding:4px;background:var(--fill);border-radius:9px;margin:8px 0 18px}
.choice label{flex:1;position:relative;text-align:center;cursor:pointer}
.choice input{position:absolute;left:50%;opacity:0}
.choice input:focus-visible+span{outline:2px solid var(--focus);outline-offset:1px}
.choice span{display:block;padding:5px;border-radius:6px;color:var(--weak)}
.choice input:checked+span{color:var(--ink);background:var(--paper);font-weight:600;box-shadow:0 1px 3px #0001}
textarea,input:not([type=checkbox],[type=radio]),select{padding:8px 12px;border:1px solid var(--edge);border-radius:8px;max-width:100%;min-width:0;background:var(--paper)}
textarea{display:block;width:100%;resize:vertical;margin:8px 0}
#text{min-height:24vh;margin:16px 0}
#privacy{font-size:13px;color:var(--weak);margin:14px 0 32px}
.title{margin:0 0 14px;flex-wrap:wrap}
#summary{margin-right:auto;color:var(--weak);font-size:13px}
#summary progress{vertical-align:middle;accent-color:var(--ink);width:85px;margin-right:8px}
.empty{padding:32px;text-align:center;color:var(--weak)}
.row{padding:16px 18px;flex-wrap:wrap;gap:12px}
.row+.row{border-top:1px solid var(--edge)}
.ext{font:600 12px system-ui;background:var(--fill);border-radius:6px;padding:11px 0;min-width:52px;text-align:center}
.desc{flex:1;min-width:165px;overflow-wrap:anywhere}
.desc strong{display:block;font-weight:600}
.actions{flex-wrap:wrap;gap:8px}
.row button,.row summary{padding:6px 10px}
.pill{background:var(--soft);font-size:13px;padding:4px 8px;border-radius:6px}
.processing::before,.checking::before{display:inline-block;content:"";width:9px;height:9px;border-radius:50%;border:2px solid var(--weak);border-right-color:transparent;vertical-align:-2px;margin-right:6px;animation:turn 1s linear infinite}
@keyframes turn{to{transform:rotate(360deg)}}
.done{color:var(--good)}.failed,.invalid,.danger,[role=alert]{color:var(--bad)}
.review,.processing,.retired{color:var(--warn)}
#workspace{position:fixed;inset:0;display:flex;flex-direction:column;background:var(--soft);z-index:1}
.bar{padding:8px 16px;border-bottom:1px solid var(--edge);background:var(--paper)}
#label{flex:1;overflow-wrap:anywhere;max-height:20vh;overflow:auto}
iframe{border:0;flex:1;width:100%}
dialog{width:min(92vw,600px);max-height:90dvh;overflow:auto;border:1px solid var(--edge);color:inherit;background:var(--paper);padding:24px;border-radius:14px;overflow-wrap:anywhere}
dialog::backdrop{background:#0006}
dialog .actions{justify-content:end;margin-top:16px}
dialog p{margin:8px 0}
dialog input:not([type=checkbox]),dialog select,dialog label{display:block;width:100%;margin:8px 0}
#picks label{padding:10px;border:1px solid var(--edge);border-radius:8px;white-space:pre-wrap}
#management .actions{justify-content:start}
#notice{position:fixed;pointer-events:none;width:max-content;bottom:24px;left:50%;transform:translateX(-50%);background:var(--ink);color:var(--paper);padding:12px 18px;border-radius:8px;z-index:3;max-width:90vw;overflow-wrap:anywhere}
@media(max-width:760px){
 main{padding:24px 16px}header{padding:10px 14px;gap:6px 10px}
 .brand{font-size:15px}.local{margin-left:auto;font-size:12px}
 .tools{width:100%;margin:0;justify-content:space-between}
 .tools button{padding:5px 8px;font-size:13px}
 .row{gap:8px;padding:14px}.row .actions{width:100%}.row .ext{display:none}
 .bar{padding:6px;gap:8px}.bar button{padding:5px 8px}
 .title{gap:8px}.title input{flex:1 0 min(100%,192px)}.title h2{font-size:16px}
 .start{grid-template-columns:1fr;gap:12px}#drop{padding:20px 12px}
 #drop svg{width:38px;height:38px;margin-bottom:8px}
 #drop button{padding:8px 16px}#drop .actions{margin:12px 0}
 #preferences{padding:16px}.choice{margin:6px 0 12px}
 h1{font-size:21px}#progress{display:none}#privacy{margin:12px 0 22px}
}
${familyStyle}
</style></head>
<body>
<header>
<div class="brand"><svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 2h10l4 4v16H5zM8 8h5M8 17h6"/><path stroke-width="4" d="M8 12.5h13"/></svg>文书脱敏</div>
<span class="local">本机处理 · 原件不上传</span>
<div class="tools" data-family-tools><button id="recover" data-command="从个人备份恢复">从备份恢复</button><button class="link" id="exit" data-command="退出工作台">退出</button></div>
</header>
<main>
<h1>处理新材料</h1><p class="intro">导入后自动查找敏感信息。逐份核对，签署后下载副本。</p>
<p id="portableWarning" role="status" hidden><strong>程序目录里有私有资料库。</strong>直接复制给别人可能带出原件、代号表和签署密钥。分享软件请用最初下载的安装包。</p>
<div class="start">
<section id="drop" aria-label="导入材料">
<svg width="54" height="48" viewBox="0 0 58 52" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M7 38V9q0-4 4-4h12l5 6h19q4 0 4 4v23" fill="var(--fill)"/><path d="M4 21q0-3 3-3h44q3 0 3 3l-4 23H8Z" fill="var(--paper)"/><path d="M29 37V24m-6 6 6-6 6 6"/></svg>
<h2>拖入文件或直接粘贴截图</h2>
<div class="actions"><button class="primary" id="choose">选择文件</button><button id="paste">粘贴文字</button></div>
<small>可多选 Word、Excel、PDF、PNG、JPG、TXT 和 Markdown<br>每份最多 128 MB</small>
<input type="file" hidden multiple id="picker" accept=".doc,.docx,.xls,.xlsx,.pdf,.png,.jpg,.jpeg,.txt,.text,.md,.markdown">
</section>
<section id="preferences" aria-label="副本设置">
<div id="projectLine"><label for="project" class="caption">项目</label>
<select id="project" data-command="选择项目"><option value="">各份独立处理</option><option value="new">＋ 新建项目</option></select>
<input id="projectName" type="text" aria-label="新项目名称" placeholder="仅本机可见的项目名" maxlength="72" hidden></div>
<small id="projectHelp" hidden>同项目给同一接收方时，同写法、同角色共用自动代号。同名不同人请另分项目。人工改名只对当前副本生效。</small>
<fieldset><legend>这份副本给谁？</legend>
<div class="choice"><label><input type="radio" name="recipient" value="AI" checked><span>AI</span></label><label><input type="radio" name="recipient" value="同事"><span>同事</span></label><label><input type="radio" name="recipient" value="对方"><span>对方</span></label></div>
</fieldset>
<label for="terms" class="caption">指定必遮内容 <small>（可选）</small></label>
<textarea id="terms" rows="2" placeholder="姓名、公司名或其他写法，每行一项" data-command="指定必遮内容" spellcheck="false" autocomplete="off"></textarea>
<small>不会自动发送。请核对图片和不同写法。</small>
<details><summary>本次识别选项</summary>
<label><input type="checkbox" id="maskCounsel"> 一并遮盖已识别的律师和律所</label>
<label><input type="checkbox" id="extraOcr"> PDF 文字页也用图像识别复查</label>
<small>扫描页自动识别。额外复查会更慢。法院人员、金额和法律日期默认保留。</small></details>
</section>
</div>
<p id="privacy">本机离线识别，不收取调用费。原件不改写，快照和代号表保存在本机私有库。对外请只发下载的脱敏副本。</p>
<div class="title"><h2>处理记录</h2><span id="summary" role="status"></span>
<button id="nextReview" class="primary" hidden data-command="核对下一份">核对下一份</button>
<button id="pack" hidden data-command="打包签署副本">打包副本</button>
<select id="scope" aria-label="筛选记录" data-command="筛选处理记录"><option value="active">全部记录</option><option value="AI">给 AI</option><option value="同事">给同事</option><option value="对方">给对方</option><option value="history">已停用与历史</option><option value="hidden">已移除</option></select>
<input type="search" id="filter" placeholder="按文件名或编号查找" aria-label="按文件名或编号查找" autocomplete="off"></div>
<div id="jobs"></div>
</main>
<dialog id="packageDialog" aria-labelledby="packTitle">
<h2 id="packTitle">打包已签署的副本</h2>
<label>接收方<select id="packRecipient"><option>AI</option><option>同事</option><option>对方</option></select></label>
<label>项目<select id="packProject"></select></label>
<p class="muted">请核对文件和版本。同一原件只能选一份。压缩包内按下列顺序编号，不包含原件、代号表或备份。</p>
<div id="packList"></div><p id="packStatus" role="status"></p>
<div class="actions"><button data-close>取消</button><button class="primary" id="savePack">保存压缩包</button></div></dialog>
<div id="workspace" hidden><div class="bar"><button id="back">‹ 返回列表</button><strong id="label"></strong><span id="progress"></span></div><iframe title="文书复核" allow="clipboard-write"></iframe></div>
<dialog id="editor" aria-labelledby="heading"><h2 id="heading">粘贴文字</h2><p id="hint"></p><textarea id="text" aria-label="文书内容" spellcheck="false" autocomplete="off"></textarea><div id="picks"></div><p id="count" role="status"></p><div class="actions"><button id="dismiss">取消</button><button id="submit" class="primary">开始识别</button></div></dialog>
<dialog id="edition" aria-labelledby="editionTitle"><h2 id="editionTitle"></h2><p id="basis"></p>
<label id="replacementLabel">修正后的原件<input id="replacement" type="file" accept=".doc,.docx,.xls,.xlsx,.pdf,.png,.jpg,.jpeg,.txt,.text,.md,.markdown"></label>
<label>接收方<select id="who"><option>AI</option><option>同事</option><option>对方</option></select></label>
<label>指定必遮内容（每行一项）<textarea id="required" rows="3" spellcheck="false" autocomplete="off"></textarea></label>
<label><input id="editCounsel" type="checkbox"> 一并遮盖已识别的律师和律所</label>
<label id="editOcrLabel"><input id="editOcr" type="checkbox"> PDF 文字页也用图像识别复查</label>
<label id="reuseLabel"><input type="checkbox" id="reuse" checked> 沿用上次的全遮、擦除和补标建议</label>
<label id="confirmPriorLabel"><input type="checkbox" id="confirmPrior"> 我确认沿用上次签署中完全相同的明确遮盖与代号。保留和有疑义的位置仍需核对。</label>
<p id="revisionHint" class="muted"></p><p id="editionError" role="alert"></p>
<div class="actions"><button data-close>取消</button><button id="newEdition" class="primary">开始识别</button></div>
</dialog>
<dialog id="management" aria-labelledby="managementTitle"><h2 id="managementTitle">管理这份材料</h2><p id="selection"></p><div id="options" class="actions"></div><div class="actions"><button data-close>返回</button></div></dialog>
<dialog id="transfer" aria-labelledby="transferTitle"><h2 id="transferTitle"></h2>
<p id="transferHint"></p>
<ol id="backupItems" aria-label="将备份的签署记录" hidden tabindex="0"></ol>
<label id="backupLabel">个人备份文件<input type="file" id="backup" accept=".lcab"></label>
<label>备份密码<input id="password" type="password" autocomplete="off" placeholder="至少 10 个字符" maxlength="128"></label>
<label id="passwordLabel">再输入一次<input id="repeat" type="password" autocomplete="off" maxlength="128"></label>
<p id="transferStatus" role="status"></p>
<div class="actions"><button data-close>取消</button><button id="transferGo" class="primary"></button></div>
</dialog>
<div id="notice" role="status" hidden></div>
<script>
const $=id=>document.getElementById(id), key=location.hash.slice(1);
let frame=document.querySelector("iframe");
let jobs=[],current="",follow="",timer,last="",restoreId="",closed=false,refreshing,queued=false;
const destination=j=>j.legacy?"旧版 · 未指定":"给 "+j.recipient;
const caption=j=>(j.projectName?j.projectName+" · ":"")+destination(j)+" · 原件第 "+j.revision+" 版 · "+j.id.slice(0,8);
function toast(message){if(closed)return;$("notice").textContent=message;$("notice").hidden=false;clearTimeout(timer);timer=setTimeout(()=>$("notice").hidden=true,4500)}
async function api(path,body="",headers={}){
 const res=await fetch("/"+path,{method:"POST",headers:{"x-lca-token":key,...headers},body});
 if(!res.ok){
  const detail=await res.json().catch(()=>({}));
  if(detail.reason==="wrong_copy")throw Error("这段文字与另一条记录完全相同，请在正确的记录中使用原副本还原。");
  if(detail.reason==="backup")throw Error("密码不正确或备份资料不完整。请检查密码和所选文件。");
  if(detail.reason==="large_backup")throw Error("项目超过 250 份或备份内容超过 384 MiB。请从各份材料的“更多”逐份备份。");
  if(detail.reason==="project_changed")throw Error("项目记录已变化，请关闭后重新选择要备份的项目。");
  if(detail.reason==="large_bundle")throw Error("副本合计超过 128 MB，请分两次打包，或逐个下载。");
  throw Error(({403:"此页面已过期，请从本机重新打开工作台。",415:"格式不支持，请转换为上列文件类型。",413:"请选择非空文件，每份最多 128 MB。",409:"文件正在处理、已停用或签名不匹配。请检查当前状态。",412:"代号表缺失或与签署时不一致。请核对备份，未还原文字。",422:"无法读取。请检查文件、文字编码或指定的词条。纯文本需使用 UTF-8。"})[res.status]||"操作未完成，请重新打开工作台。");
 }
 return res;
}
const states={checking:"核验中",queued:"等待中",processing:"正在识别",review:"待核对",done:"已签署",invalid:"校验失败",failed:"未完成",paused:"已暂停"};
const hints={model:"本机识别模型缺失或损坏。请重新安装或完整解压程序后，再点「重新识别」。",busy:"另一窗口正在处理，请关闭后重试",format:"请检查文件格式、加密或嵌入内容，必要时另存为 PDF",start:"无法启动识别，请重启工作台"};
function node(tag,cls,text){const el=document.createElement(tag);el.className=cls;el.textContent=text;return el}
function show(job){
 clearTimeout(timer);$("notice").hidden=true;
 current=job.id;follow="";$("label").textContent=job.name+" · "+caption(job);
 $("workspace").hidden=false;document.body.style.overflow="hidden";
 document.querySelector("main").inert=true;document.querySelector("header").inert=true;
 frame.src=job.panel;$("back").focus();
}
function back(){
 const old=current;
 current=follow="";
 // A pending about:blank navigation can win a quick reopen of the same
 // fragment URL. Discard the old frame and its credential in one step.
 const empty=frame.cloneNode(false);
 empty.removeAttribute("src");
 frame.replaceWith(empty);
 frame=empty;
 $("workspace").hidden=true;document.body.style.overflow="";
 document.querySelector("main").inert=false;document.querySelector("header").inert=false;
 ($(old)?.querySelector("button")||$("filter")).focus();
}
$("back").onclick=back;
function button(container,j,label,cb,cls=""){
 const b=node("button",cls,label);b.setAttribute("aria-label",label+" · "+caption(j));b.dataset.op=label;
 b.onclick=async()=>{b.disabled=true;try{await cb()}catch(e){toast(e.message);await refresh()}finally{b.disabled=false}};
 container.append(b);
}
async function manage(j){
 $("selection").textContent=j.name+" · "+caption(j);
 const host=$("options");host.replaceChildren();
 function option(label,cb,cls=""){
  button(host,j,label,async()=>{$("management").close();await cb()},cls);
 }
 if(j.state==="done"){
  if(!j.retired)option("更换原件",()=>newEdition(j,true));
  option("个人加密备份",()=>transfer(j));
  if(j.projectRef&&!j.archivedId)option("备份项目签署记录",()=>transfer(j,true));
  if(!j.retired)option("停用此副本",async()=>{
   if(!confirm("停用后只保留历史查看和个人取回，不再作为当前副本领取。已发出的文件无法收回。确定停用？"))return;
   await api("retire/"+j.id);await refresh();toast("已停用，可在“已停用与历史”中查找。");
  });
 }
 option("移除记录",async()=>{
  if(!confirm("移到“已移除”？记录、快照、代号表仍在本机，可以恢复或另行清理。已下载文件不受影响。"))return;
  await api("forget/"+j.id);await refresh();toast("已移除，可从“已移除”恢复。");
 },"danger");
 $("management").showModal();
}
function projectChoices(el,desired){
 const projects=new Map(jobs.filter(j=>j.projectRef&&!j.retired&&!j.hidden&&!j.archivedId&&j.state!=="invalid").map(j=>[j.projectRef,j.projectName]));
 const old=el.value;
 el.replaceChildren(new Option(el.id==="project"?"各份独立处理":"未分项目",""));
 if(el.id==="project")el.add(new Option("＋ 新建项目","new"));
 for(const [ref,name] of projects)el.add(new Option(name+" · "+ref.slice(0,6),ref));
 el.value=desired||old;
 if(el.selectedIndex<0)el.selectedIndex=0;
}
function projectHint(){
 $("projectName").hidden=$("project").value!=="new";
 $("projectHelp").hidden=!$("project").value;
}
$("project").onchange=()=>{projectHint();if(!$("projectName").hidden)$("projectName").focus()};
const canPack=j=>j.state==="done"&&!j.legacy&&!j.hidden&&!j.retired&&!j.archivedId;
function showPack(){
 const list=$("packList");
 list.replaceChildren();
 const ready=jobs.filter(j=>canPack(j)&&j.recipient===$("packRecipient").value&&(j.projectRef||"")===$("packProject").value);
 for(const j of ready){
  const label=node("label","",""),check=node("input","","");
  check.type="checkbox";check.value=j.id;
  check.checked=!!j.projectRef&&ready.filter(x=>x.sourceId===j.sourceId).length===1;
  label.append(check,j.name,node("small","","　"+caption(j)));list.append(label);
 }
 updatePack();
}
function updatePack(){
 const selected=[...$("packList").querySelectorAll("input:checked")].map(el=>jobs.find(j=>j.id===el.value));
 const distinct=new Set(selected.map(j=>j?.sourceId)).size===selected.length;
 $("packStatus").textContent=!$("packList").childElementCount?"暂无可领取的签署副本，请检查接收方和项目。":!distinct?"同一原件有多份副本，请只选一个版本。":"已选 "+selected.length+" 份";
 $("savePack").disabled=!distinct||!selected.length;
}
$("packList").onchange=updatePack;
$("packProject").onchange=$("packRecipient").onchange=showPack;
$("pack").onclick=()=>{
 projectChoices($("packProject"),$("project").value);
 $("packRecipient").value=document.querySelector('input[name="recipient"]:checked').value;
 showPack();$("packageDialog").showModal();
};
$("savePack").onclick=async()=>{
 const recipient=$("packRecipient").value,ids=[...$("packList").querySelectorAll("input:checked")].map(el=>el.value);
 const dialog=$("packageDialog");
 dialog.querySelectorAll("input,button,select").forEach(el=>el.disabled=true);
 $("packStatus").textContent="正在逐份核验签署和版本…";
 try{
  const blob=await (await api("bundle",JSON.stringify({recipient,ids}))).blob();
  if(dialog.open){dialog.close();fileSave(blob,"已脱敏-"+recipient+"-"+ids.length+"份.zip")}
 }catch(e){$("packStatus").textContent=e.message}
 finally{dialog.querySelectorAll("input,button,select").forEach(el=>el.disabled=false)}
};
function render(){
 if(document.activeElement!==$("project")){projectChoices($("project"));projectHint()}
 const visible=jobs.filter(j=>!j.hidden),pending=visible.filter(j=>["queued","processing","review"].includes(j.state)).length;
 const summary=$("summary"),scope=$("scope").value,filter=$("filter").value.trim().toLowerCase();
 const count=visible.filter(j=>j.state==="done").length;
 $("pack").hidden=!visible.some(canPack);
 let next;
 summary.replaceChildren();
 if(visible.length){
  if(pending){
   const bar=node("progress","","");bar.max=visible.length;bar.value=count;bar.setAttribute("aria-label","已签署份数");summary.append(bar);
  }
  summary.append("共 "+visible.length+" 份 · 待处理 "+pending+" 份");
 }
 $("progress").textContent="剩余 "+pending+" 份";
 const host=$("jobs"),focus=document.activeElement,focusRow=focus?.closest(".row")?.id;
 host.replaceChildren();
 for(const j of jobs){
  if(scope==="hidden"?!j.hidden:j.hidden)continue;
  if(scope==="history"&&!j.retired)continue;
  if(["AI","同事","对方"].includes(scope)&&(j.legacy||j.retired||j.recipient!==scope))continue;
  if(scope==="restored"&&!restoredIds.has(j.id))continue;
  if(![j.name,j.id,j.sourceId,j.projectName||""].some(v=>v.toLowerCase().includes(filter)))continue;
  if(j.state==="review"&&!j.hidden&&!j.retired)next=j;
  const row=node("article","row",""),desc=node("div","desc",""),actions=node("div","actions","");
  row.id=j.id;row.setAttribute("aria-label",j.name+" · "+caption(j));
  desc.append(node("strong","",j.name),node("div","",caption(j)+(j.mustHide?" · 指定 "+j.mustHide+" 项":"")),node("small","",new Date(j.created).toLocaleString("zh-CN",{hour12:false})+" · "+(j.size<1024?j.size+" B":Math.ceil(j.size/1024)+" KB")));
  if(j.state==="failed"||j.state==="invalid")desc.append(node("p","muted",hints[j.error]||"未通过完整性检查，请重新导入原件。"));
  const inactive=j.retired&&j.state!=="invalid";
  row.append(node("span","ext",j.ext.slice(1).toUpperCase()),desc,node("span","pill "+(inactive?"retired":j.state),j.hidden?"已移除":inactive?(j.archivedId?"换机历史":"已停用"):states[j.state]),actions);
  const btn=(...args)=>button(actions,j,...args);
  if(j.hidden){
   btn("恢复记录",async()=>{await api("unhide/"+j.id);$("scope").value="active";await refresh();toast("已恢复记录，原有停用状态不变。")});
   btn("彻底清理",async()=>{
    if(!confirm("永久清理本机这份记录、快照、副本、代号表和对应签署信息？无法撤销。外部原件、其他版本、备份和已下载的文件仍在。"))return;
    await api("purge/"+j.id,"",{"x-confirm-removal":j.id});await refresh();toast("已清理本机这份记录。请另行保管或清理下载与备份。");
   },"danger");
  }else{
   if(j.state==="review")btn("开始核对",()=>show(j),"primary");
   if(j.state==="done"){
    if(j.retired)btn("取回历史副本",()=>save(j,"history"));
    else {
     btn("下载副本",()=>save(j,"download"),"primary");
     btn("另做一份",()=>newEdition(j,false));
    }
    if(j.codes)btn("还原代号",()=>edit(j));
    btn("取回原件",()=>save(j,"original"));
   }
   if(["queued","processing","review"].includes(j.state))btn("暂停",async()=>{
    if(j.state==="review"&&!confirm("暂停后会尝试恢复已暂存的补遮，需重新识别和核对。继续吗？"))return;
    await api("pause/"+j.id);await refresh();
   },"link");
   else if(j.state!=="checking"){
    if(!j.retired&&["failed","paused"].includes(j.state))btn(j.hasDraft?"恢复补遮并核对":"重新识别",async()=>{await api("retry/"+j.id);follow=j.id;await refresh()});
    btn("更多",()=>manage(j),"link");
   }
  }
  host.append(row);
 }
 $("nextReview").hidden=!next;$("nextReview").onclick=()=>{if(next)show(next)};
 if(!host.children.length)host.append(node("p","empty",jobs.length?"未找到匹配的文件":"导入材料后，可在这里查看进度、下载副本或取回原件。"));
 if(focusRow){
  const controls=[...($(focusRow)?.querySelectorAll("button")||[])];
  (controls.find(b=>b.dataset.op===focus.dataset.op)||controls[0]||$("filter")).focus({preventScroll:true});
 }
}
async function refresh(){
 if(closed)return;
 if(refreshing){queued=true;return refreshing}
 refreshing=(async()=>{
  try{
   const response=await api("list");if(closed)return;
   $("portableWarning").hidden=!response.headers.has("x-lca-private-folder");
   const data=await response.text();if(closed)return;
   if(data!==last){jobs=JSON.parse(data);last=data;render()}
   const j=jobs.find(j=>j.id===(current||follow));
   if(current&&j?.state!=="review"){back();toast(j?.state==="done"?"签署已核验，确认接收方后下载副本。":"复核已停止，请查看列表。")}
   else if(follow&&j?.state==="review"&&!document.querySelector("dialog[open]"))show(j);
   else if(follow&&["paused","invalid","failed"].includes(j?.state))follow="";
  }catch{toast("工作台连接已断开，请重新启动。")}finally{refreshing=null;if(queued){queued=false;void refresh()}}
 })();
 return refreshing;
}
function fileSave(blob,name){
 const a=node("a","","");a.href=URL.createObjectURL(blob);a.download=name;
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
 toast("已请求保存 "+name+"，请在保存位置确认文件。");
}
async function save(j,mode){
 const original=mode==="original",history=mode==="history";
 if(original&&!confirm("取回的原件包含未经脱敏的信息。请仅保存在可信位置。"))return;
 if(history&&!confirm("这是已停用或备份中的历史版本。仅供本人核对，不能视为当前可发副本。继续吗？"))return;
 const blob=await (await api(mode+"/"+j.id,"",history?{"x-view-history":j.id}:{})).blob();
 const name=(original?"原件-":history?"历史勿外发-":"已脱敏-")+(j.legacy?"旧版":j.recipient)+"-V"+j.revision+"-"+j.id.slice(0,8);
 fileSave(blob,name+(original?j.ext:j.outputExt));
}
function lines(id){
 const terms=[...new Set($(id).value.split(/\r?\n/).map(t=>t.trim()).filter(Boolean))];
 if(terms.length>100||terms.some(t=>t.length>200))throw Error("请每行填写一项，每项最多 200 字，本次最多 100 项。");
 return terms;
}
async function upload(file,options,action="import"){
 return (await api(action,new Blob([JSON.stringify({...options,name:file.name})+"\n",file]),{"x-lca-described":"1"})).json();
}
let importing=false;
async function add(files){
 if(!files.length||importing)return;
 let terms;
 try{terms=lines("terms")}catch(e){toast(e.message);return}
 const recipient=document.querySelector('input[name="recipient"]:checked').value;
 const maskCounsel=$("maskCounsel").checked,extraOcr=$("extraOcr").checked;
 let projectRef=$("project").value,newProject;
 if(projectRef==="new"){
  newProject=$("projectName").value.trim();
  if(!newProject){toast("请先填写项目名称。");$("projectName").focus();return}
  projectRef="";
 }
 $("project").disabled=$("projectName").disabled=true;
 importing=true;$("choose").disabled=$("paste").disabled=true;
 follow="";$("scope").value="active";$("filter").value="";
 let first="",n=0,failed=0;
 for(const file of files){
  try{
   toast("正在导入 "+(++n)+" / "+files.length);
   const {id,projectRef:ref}=await upload(file,{recipient,terms,projectRef,newProject,maskCounsel,extraOcr:extraOcr&&/\.pdf$/i.test(file.name)});
   if(ref){projectRef=ref;newProject=undefined}
   if(!first&&!current)first=id;
  }catch(e){failed++;toast(e.message)}
  await refresh();
 }
 importing=false;$("choose").disabled=$("paste").disabled=false;
 $("project").disabled=$("projectName").disabled=false;
 if(projectRef){projectChoices($("project"),projectRef);projectHint();$("projectName").value=""}
 if(first){
  follow=first;
  if(!failed){$("terms").value="";$("maskCounsel").checked=$("extraOcr").checked=false}
  if(failed)toast("已导入 "+(files.length-failed)+" 份，另有 "+failed+" 份未能读取。");
  else toast("已导入 "+files.length+" 份，正在识别。");
  await refresh();
 }
}
let target,changing,own;
async function newEdition(j,change){
 const prior=await (await api("preferences/"+j.id)).json();
 target=j;changing=change;$("editionTitle").textContent=change?"更换原件":"从原件另做一份";
 $("basis").textContent=j.name+" · "+caption(j);
 $("editCounsel").checked=!!prior.maskCounsel;$("editOcr").checked=!!prior.extraOcr;$("editOcrLabel").hidden=j.ext!==".pdf"&&!change;
 $("who").value=prior.recipient;$("required").value=prior.terms.join("\n");$("replacement").value="";
 $("reuseLabel").hidden=change||!j.codes;$("reuse").checked=!change&&j.codes;
 $("confirmPriorLabel").hidden=change||!j.codes||!!j.legacy;$("confirmPrior").checked=false;
 const protectChanged=()=>{$("confirmPrior").checked=false;$("confirmPrior").disabled=!$("reuse").checked||$("editCounsel").checked!==!!prior.maskCounsel||JSON.stringify(lines("required"))!==JSON.stringify(prior.terms)};
 $("required").oninput=()=>{try{protectChanged()}catch{$("confirmPrior").disabled=true}};$("editCounsel").onchange=$("reuse").onchange=protectChanged;protectChanged();
 $("replacementLabel").hidden=!change;
 $("revisionHint").textContent=change?"完成导入后，此原件旧版的各接收方副本均停用。保留快照供本人取回。":"原副本保留，需重新签署。更改必遮内容后需逐项核对。";
 $("editionError").textContent="";$("edition").showModal();
}
$("newEdition").onclick=async()=>{
 const b=$("newEdition");b.disabled=true;
 try{
  const data={recipient:$("who").value,maskCounsel:$("editCounsel").checked,extraOcr:$("editOcr").checked,terms:lines("required"),reuse:$("reuse").checked,confirmPrior:$("confirmPrior").checked};
  if(changing&&!$("replacement").files.length)throw Error("请选择修正后的原件。");
  if(changing&&!confirm("旧版本将全部停用并保留为历史。确认更换？"))return;
  $("editionError").textContent="正在准备新版本…";
  const fresh=changing?await upload($("replacement").files[0],data,"revise/"+target.id):await (await api("edition/"+target.id,JSON.stringify(data))).json();
  follow=fresh.id;$("scope").value="active";$("filter").value="";$("edition").close();await refresh();
 }catch(e){$("editionError").textContent=e.message}finally{b.disabled=false}
};
$("edition").onclose=()=>{$("required").value="";$("replacement").value=""};
let projectBackupIds;
const restoredIds=new Set();
function transfer(j,project=false){
 target=j;
 projectBackupIds=null;
 const list=$("backupItems");list.replaceChildren();list.hidden=!project;
 $("transferTitle").textContent=j?"个人加密备份":"从个人备份恢复";
 $("transferHint").textContent=j?j.name+" · "+caption(j)+"。包含原件、签署副本、必要代号表和验证资料，不含签署私钥。只给自己保存。请把密码分开保管，遗失后无法找回。":"仅打开您本人的 .lcab 备份。资料只在本机作为历史记录打开，不覆盖现有文件，不会重新启用旧资料。";
 if(project){
  const records=jobs.filter(x=>x.projectRef===j.projectRef&&!x.archivedId&&!x.hidden);
  const signed=records.filter(x=>x.state==="done");
  projectBackupIds=signed.map(x=>x.id);
  $("transferTitle").textContent="备份项目签署记录";
  $("transferHint").textContent=j.projectName+" · "+signed.length+" 份，包含各接收方、已停用版本、原件及代号表。仅供本人保管，切勿外发。"+(records.length>signed.length?"另有 "+(records.length-signed.length)+" 份未签署或未通过核验，未包含。":"")+"不含已移除、换机历史或签署私钥。密码遗失后无法找回。";
  for(const x of signed)list.append(node("li","",x.name+" · "+destination(x)+" · 第 "+x.revision+" 版 · "+x.id.slice(0,8)+(x.retired?" · 已停用":"")));
 }
 $("backupLabel").hidden=!!j;$("passwordLabel").hidden=!j;
 $("transferGo").textContent=j?"加密并下载":"恢复到本机";
 $("transferStatus").textContent="";$("transfer").showModal();
}
$("transfer").onclose=()=>{$("backup").value=$("password").value=$("repeat").value=""};
$("transferGo").onclick=async()=>{
 const b=$("transferGo"),pwd=$("password").value;
 try{
  if(pwd.trim().length<10)throw Error("请使用至少 10 个字符的长密码。");
  if(target&&pwd!==$("repeat").value)throw Error("两次密码不一致，请重新输入。");
  if(!target&&!$("backup").files.length)throw Error("请选择自己的 .lcab 备份。");
  b.disabled=true;$("transferStatus").textContent=target?"正在本机加密…":"正在解密并核验签署资料…";
  if(target){
   const j=target,ids=projectBackupIds;
   const blob=await (ids?await api("project-backup/"+j.id,JSON.stringify({ids,password:pwd})):await api("backup/"+j.id,pwd)).blob();
   if(!$("transfer").open)return;
   fileSave(blob,(ids?"本人私密项目备份-"+ids.length+"份-":"本人私密备份-")+j.id.slice(0,8)+".lcab");
  }else{
   const recovered=await (await api("recover",new Blob([pwd+"\n",$("backup").files[0]]))).json();
   restoredIds.clear();
   for(const id of recovered.ids)restoredIds.add(id);
   const scope=$("scope");
   if(!scope.querySelector('option[value="restored"]'))scope.add(new Option("刚刚恢复","restored"));
   scope.value="restored";$("filter").value="";await refresh();render();
   toast("已恢复至历史记录，共 "+recovered.count+" 份。请取回原件并核对，不会自动启用旧副本。");
  }
  $("transfer").close();
  if(!target)$("scope").focus();
 }catch(e){$("transferStatus").textContent=e.message}finally{b.disabled=false}
};
$("recover").onclick=()=>transfer(null);
async function edit(j){
 const data=j?await (await api("prepare/"+j.id)).json():null;
 restoreId=j?.id||"";own=!!j;
 $("heading").textContent=j?"还原代号":"粘贴文字";
 $("hint").textContent=j?j.name+" · "+caption(j)+"。已填入这份签署副本。粘贴改写稿时，请逐处选择要还原的代号。星号和擦除内容无法还原。":"文字会作为独立的 TXT 文书处理。";
 $("count").textContent="";$("text").value=data?.text||"";$("text").readOnly=false;
 $("submit").textContent=j?"还原这份副本":"开始识别";$("submit").hidden=false;
 $("editor").showModal();$("text").focus();$("text").select();
}
$("editor").onclose=()=>{$("text").value="";$("count").textContent="";$("picks").replaceChildren()};
$("text").oninput=()=>{
 own=false;$("picks").replaceChildren();$("count").textContent="";
 if(restoreId)$("submit").textContent="核对并还原";
};
$("submit").onclick=async()=>{
 const text=$("text").value,b=$("submit");
 if(!text.trim()){$("count").textContent="请先输入文字。";return}
 b.disabled=true;
 try{
  if(!restoreId){$("editor").close();await add([new File([text],"粘贴文书.txt")]);return}
  const box=$("picks"),selected=box.childElementCount?[...box.querySelectorAll("input:checked")].map(input=>Number(input.value)):undefined;
  if(selected&&!selected.length)throw Error("请勾选确认属于本份材料的代号。");
  const data=await (await api("restore/"+restoreId,JSON.stringify(own?{own:true}:{text,selected}))).json();
  if(data.choices){
   box.replaceChildren();
   for(const [index,c] of data.choices.entries()){
    const label=node("label","",""),input=node("input","","");input.type="checkbox";input.value=String(index);
    label.append(input," 第 "+(index+1)+" 处　"+c.alias+" → "+c.value+"\n",node("small","",text.slice(Math.max(0,c.start-18),c.end+18)));
    box.append(label);
   }
   $("count").textContent=data.choices.length?"改写稿不能自动判断归属。只勾选您确认的对应位置，其他内容保持不变。":"没有可核对的完整代号。请检查是否选对了副本，或改为取回原件。";
   if(data.choices.length){b.textContent="只还原勾选处";box.querySelector("input").focus()}
   return;
  }
  box.replaceChildren();$("text").value=data.text;$("text").readOnly=true;
  $("count").textContent="已还原 "+data.count+" 处，其余保持不变。含原信息，请勿外发。";b.hidden=true;$("text").focus();
 }catch(e){$("count").textContent=e.message}finally{b.disabled=false}
};
$("dismiss").onclick=()=>$("editor").close();
for(const b of document.querySelectorAll("[data-close]"))b.onclick=()=>b.closest("dialog").close();
$("filter").oninput=render;$("scope").onchange=render;
$("paste").onclick=()=>edit(null);
$("choose").onclick=()=>$("picker").click();
$("picker").onchange=e=>{add([...e.target.files]);e.target.value=""};
document.addEventListener("paste",e=>{
 if(current||document.querySelector("dialog[open]")||e.target.closest("input,textarea,[contenteditable]"))return;
 const files=[...e.clipboardData.files].filter(f=>/^image\/(png|jpeg)$/.test(f.type));
 if(files.length){
  e.preventDefault();
  add(files.map((file,i)=>new File([file],"粘贴截图"+(i+1)+(file.type==="image/png"?".png":".jpg"),{type:file.type})));
 }else{
  const text=e.clipboardData.getData("text/plain");
  if(text){e.preventDefault();void edit(null);$("text").value=text}
 }
});
document.ondragover=e=>{e.preventDefault();if(!current)$("drop").classList.add("over")};
document.ondragleave=()=>$("drop").classList.remove("over");
document.ondrop=e=>{e.preventDefault();$("drop").classList.remove("over");if(!current&&!document.querySelector("dialog[open]"))add([...e.dataTransfer.files])};
$("exit").onclick=async()=>{if(confirm("退出后未签署的材料需重新核对。确认退出吗？")){await api("exit");closed=true;clearTimeout(timer);document.body.textContent="工作台已退出，现在可以关闭页面。"}};
refresh();setInterval(()=>{if(jobs.some(j=>["checking","queued","processing","review"].includes(j.state))||follow||current)refresh()},800);
${familyScript}
</script></body></html>`;
