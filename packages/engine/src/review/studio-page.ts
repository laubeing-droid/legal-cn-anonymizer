// No remote resources, browser storage or service worker.
export const STUDIO_HTML=String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>文书脱敏 · 本机工作台</title>
<style>
*{box-sizing:border-box}
:root{font:15px/1.65 "Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",sans-serif;color:#182e38;background:#f5f7f8;--green:#116759;--muted:#556971;--line:#dce4e5}
body,h1,h2,p{margin:0} [hidden]{display:none!important} button,input,textarea{font:inherit}
header,.bar,.row,.title,.actions{display:flex;align-items:center;gap:12px}
header{height:72px;padding:0 max(5vw,20px);background:white;border-bottom:1px solid var(--line);font-size:19px}
header svg{color:#fff;padding:7px;background:var(--green);border-radius:9px}
small,.muted{color:var(--muted);font-size:13px}.local{margin-left:auto;color:var(--green);font-size:14px}
button{cursor:pointer;background:white;border:1px solid #cad7d8;color:#243e47;padding:7px 15px;border-radius:7px;font-weight:500;white-space:nowrap;font-size:14px}
button:hover{border-color:var(--green);background:#ebf5f2;color:var(--green)}
:focus-visible{outline:3px solid #1c9987;outline-offset:3px}
button.primary{background:var(--green);color:white;border-color:var(--green)}
button.primary:hover{background:#084c43}.link{border:0;color:var(--muted);background:transparent}
main{max-width:1088px;margin:0 auto;padding:44px 32px}
h1{font-size:29px;letter-spacing:.5px;margin-bottom:4px}h2{font-size:19px}
.intro{color:var(--muted);margin-bottom:26px}
#drop{text-align:center;padding:32px 16px;background:#fff;border:1.5px dashed #8baea7;border-radius:14px}
#drop.over{background:#e3f5ee;border-color:var(--green)}
#drop svg{margin-bottom:10px;color:var(--green)}
#drop .actions{margin:18px 0 12px;justify-content:center}#drop button{padding:10px 24px;font-size:16px}
#privacy{font-size:13px;color:#506570;margin:14px 0 36px}
.title{margin:0 0 14px;flex-wrap:wrap}
#summary{margin-right:auto;color:var(--muted);font-size:14px}
input{border:1px solid var(--line);border-radius:7px;padding:6px 12px;max-width:100%}
#jobs{border:1px solid var(--line);background:white;border-radius:12px;overflow:hidden}
.empty{padding:28px;text-align:center;color:var(--muted)}
.row{padding:18px;flex-wrap:wrap;gap:16px}.row+.row{border-top:1px solid var(--line)}
.ext{font:600 12px system-ui;background:#eaf1f4;color:#345871;border-radius:6px;padding:12px 0;width:54px;text-align:center}
.desc{flex:1;min-width:150px;overflow-wrap:anywhere}.desc strong{display:block;font-weight:600}
.actions{flex-wrap:wrap;gap:8px}.row button{padding:6px 11px}
.pill{font-size:13px;padding:4px 10px;border-radius:16px;background:#eef2f4;color:#52656e}
.processing::before,.checking::before{display:inline-block;content:"";width:9px;height:9px;border-radius:50%;border:2px solid #749baf;border-right-color:transparent;vertical-align:-2px;margin-right:5px;animation:turn 1s linear infinite}@keyframes turn{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.processing::before,.checking::before{animation:none}}
.review,.done{background:#e3f4ee;color:#0c644d}.failed,.invalid{color:#972d13;background:#fff2e7}
.processing{background:#fff5d9;color:#785303}.processing:before{content:"";display:inline-block;height:9px;width:9px;margin-right:6px;border-radius:50%;border:2px solid #d4bd89;border-top-color:currentColor;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
#workspace{position:fixed;inset:0;display:flex;flex-direction:column;background:#f5f7f8;z-index:1}
.bar{padding:6px 18px;background:#183641;color:#fff;font-size:14px}.bar button{padding:4px 11px;color:#fff;background:#ffffff11;border-color:#ffffff44}
#label{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}iframe{border:0;flex:1;width:100%}
dialog{width:min(92vw,610px);border:0;color:inherit;padding:26px;border-radius:14px}
dialog::backdrop{background:#14293677}textarea{display:block;width:100%;height:22vh;border:1px solid #becbcd;border-radius:8px;padding:14px;resize:vertical;margin:16px 0}dialog .actions{justify-content:end}
#notice{position:fixed;pointer-events:none;width:max-content;bottom:22px;left:50%;transform:translateX(-50%);background:#193641;color:white;padding:12px 18px;border-radius:8px;z-index:3;max-width:90vw}
@media(max-width:680px){main{padding:24px 15px}header{padding:0 14px;height:60px;font-size:16px}.local{font-size:12px}.row{gap:9px;padding:14px}.row .actions{width:100%}.row .ext{display:none}.bar{padding:7px}.title input{width:100%}#drop{padding:20px 10px}#drop button{padding:9px 17px}h1{font-size:24px}#progress{display:none}}
</style></head>
<body>
<header><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 2h10l4 4v16H5zM8 8h5M8 17h5"/><path stroke-width="4" d="M8 12.5h14"/></svg><b>文书脱敏</b><span class="local">仅在本机处理</span><button class="link" id="exit">退出</button></header>
<main>
<h1>处理新材料</h1><p class="intro">导入后自动识别敏感信息。逐份核对，签署后下载脱敏副本。</p>
<section id="drop">
<svg width="58" height="52" viewBox="0 0 58 52" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M7 38V9q0-4 4-4h12l5 6h19q4 0 4 4v23" fill="#d9efe9"/><path d="M4 21q0-3 3-3h44q3 0 3 3l-4 23H8Z" fill="#f6fffc"/><path d="M29 37V24m-6 6 6-6 6 6"/></svg>
<h2>拖放文件到这里</h2><div class="actions"><button class="primary" id="choose">选择文件</button><button id="paste">粘贴文字</button></div>
<small>支持多选 · Word、Excel、PDF、PNG、JPG、TXT 和 Markdown · 每份最多 128 MB</small>
<input type="file" hidden multiple id="picker" accept=".doc,.docx,.xls,.xlsx,.pdf,.png,.jpg,.jpeg,.txt,.text,.md,.markdown">
</section>
<p id="privacy">原件不会被改写。原件快照、脱敏副本和代号表保存在当前用户的本机私有库，请妥善保管。</p>
<div class="title"><h2>处理记录</h2><span id="summary" aria-live="polite"></span><input type="search" id="filter" placeholder="按文件名查找" aria-label="按文件名查找" autocomplete="off"></div>
<div id="jobs"></div>
</main>
<div id="workspace" hidden><div class="bar"><button id="back">‹ 返回列表</button><strong id="label"></strong><span id="progress"></span></div><iframe title="文书复核" allow="clipboard-write"></iframe></div>
<dialog id="editor"><h2 id="heading">粘贴文字</h2><p id="hint"></p><textarea id="text" aria-label="文书内容" spellcheck="false" autocomplete="off"></textarea><p id="count" aria-live="polite"></p><div class="actions"><button id="dismiss">取消</button><button id="submit" class="primary">开始识别</button></div></dialog>
<div id="notice" role="status" hidden></div>
<script>
const $=id=>document.getElementById(id), key=location.hash.slice(1), frame=document.querySelector("iframe");
let jobs=[],current="",follow="",timer,last="",restoreId="",busy=false,closed=false;
function toast(message){$("notice").textContent=message;$("notice").hidden=false;clearTimeout(timer);timer=setTimeout(()=>$("notice").hidden=true,3600)}
async function api(path,body="",headers={}) {
 const res=await fetch("/"+path,{method:"POST",headers:{"x-lca-token":key,...headers},body});
 if(!res.ok)throw Error(({403:"此页面已过期，请从本机重新打开工作台。",415:"格式不支持，请转换为上列文件类型。",413:"请选择非空文件，每份最多 128 MB。",409:"文件正忙或签名不匹配，未执行操作。",412:"代号表缺失或与签署时不一致。请核对备份，未还原文字。",422:"无法读取。请检查文件是否损坏，纯文本需使用 UTF-8。"})[res.status]||"操作未完成，请重新打开工作台。");
 return res;
}
const states={checking:"核验中",queued:"等待中",processing:"正在识别",review:"待核对",done:"已签署",invalid:"校验失败",failed:"未完成",paused:"已暂停"};
const hints={model:"请补齐模型后重试",busy:"另一窗口正在处理，请关闭后重试",format:"请检查文件格式、加密或嵌入内容，必要时另存为 PDF",start:"无法启动识别，请重启工作台"};
function node(tag,cls,text){const el=document.createElement(tag);el.className=cls;el.textContent=text;return el}
function show(job){
 current=job.id; follow=""; $("label").textContent=job.name;
 $("workspace").hidden=false; document.body.style.overflow="hidden";frame.src=job.panel;
}
function back(){current=follow="";frame.src="about:blank";$("workspace").hidden=true;document.body.style.overflow=""}
$("back").onclick=back;
function render(){
 const pending=jobs.filter(j=>["queued","processing","review"].includes(j.state)).length;
 $("summary").textContent=jobs.length?"共 "+jobs.length+" 份 · 待处理 "+pending+" 份":"";
 $("progress").textContent="剩余 "+pending+" 份";
 const host=$("jobs");host.replaceChildren();
 for(const j of jobs) {
  if(!j.name.toLowerCase().includes($("filter").value.trim().toLowerCase())) continue;
  const row=node("div","row",""),desc=node("div","desc",""),actions=node("div","actions","");
  desc.append(node("strong","",j.name),node("small","",new Date(j.created).toLocaleString("zh-CN",{hour12:false})+" · "+(j.size<1024?j.size+" B":Math.ceil(j.size/1024)+" KB")+" · "+j.id.slice(0,8)));
  if(j.state==="failed"||j.state==="invalid")desc.append(node("p","muted",hints[j.error]||"未通过完整性检查，请重新导入原件。"));
  row.append(node("span","ext",j.ext.slice(1).toUpperCase()),desc,node("span","pill "+j.state,states[j.state]),actions);
  function btn(label,cb,cls=""){const b=node("button",cls,label);b.onclick=async()=>{b.disabled=true;try{await cb()}catch(e){toast(e.message);await refresh()}finally{b.disabled=false}};actions.append(b)}
  if(j.state==="review")btn("开始核对",()=>show(j),"primary");
  if(j.state==="done"){
   btn("下载副本",()=>save(j,false),"primary");
   if(j.codes)btn("还原代号",()=>edit(j.id));
   btn("取回原件",()=>save(j,true));
  }
  if(["queued","processing","review"].includes(j.state))btn("暂停",async()=>{
   if(j.state==="review"&&!confirm("暂停后需重新识别、核对。继续吗？"))return;
   await api("pause/"+j.id);await refresh();
  },"link");
  else{
   if(["failed","paused"].includes(j.state))btn("重新识别",async()=>{await api("retry/"+j.id);follow=j.id;await refresh()});
   btn("移除",async()=>{if(confirm("删除本条记录、原件快照和工作台副本？此操作无法撤销。外部文件、代号表与签署记录会保留。")){await api("forget/"+j.id);await refresh()}},"link");
  }
  host.append(row);
 }
 if(!host.children.length)host.append(node("p","empty",jobs.length?"未找到匹配的文件":"导入材料后，可在这里查看进度、下载副本或取回原件。"));
}
async function refresh(){
 if(busy||closed)return;busy=true;
 try{
  const data=await (await api("list")).text();
  if(data!==last){jobs=JSON.parse(data);last=data;render()}
  const j=jobs.find(j=>j.id===(current||follow));
  if(current&&j?.state!=="review"){back();toast(j?.state==="done"?"签署已核验，请在记录中下载脱敏副本。":"复核已停止，请查看列表。")}
  else if(follow&&j?.state==="review")show(j);
  else if(follow&&["paused","invalid","failed"].includes(j?.state))follow="";
 }catch(e){toast("工作台连接已断开，请重新启动。")}finally{busy=false}
}
async function save(j,original){
 if(original&&!confirm("取回的原件包含未经脱敏的信息。请仅保存在可信位置。"))return;
 const blob=await (await api((original?"original/":"download/")+j.id)).blob();
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);
 a.download=(original?"原件-":"已脱敏-")+j.id.slice(0,8)+(original?j.ext:j.outputExt);
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
 toast("已请求保存 "+a.download+"，请在浏览器下载记录中查看。");
}
async function add(files){
 follow="";let first=true;
 for(const file of files){
  try{
   const {id}=await (await api("import",file,{"x-name":encodeURIComponent(file.name)})).json();
   if(first&&!current){follow=id;first=false}
  }catch(e){toast(e.message)}
  await refresh();
 }
}
function edit(id){
 restoreId=id;$("heading").textContent=id?"还原代号":"粘贴文字";
 $("hint").textContent=id?"粘贴使用本份材料代号的文字。只能还原代号，星号和擦除内容无法还原。":"文字会作为独立的 TXT 文书处理。";
 $("count").textContent="";$("text").value="";$("text").readOnly=false;
 $("submit").textContent=id?"还原":"开始识别";$("submit").hidden=false;
 $("editor").showModal();$("text").focus();
}
$("editor").onclose=()=>{$("text").value="";$("count").textContent=""};
$("submit").onclick=async()=>{
 const value=$("text").value;if(!value.trim())return;
 try{
 if(restoreId){
  const data=await (await api("restore/"+restoreId,value)).json();
  $("text").value=data.text;$("text").readOnly=true;$("count").textContent="还原 "+data.count+" 处。含原信息，请勿外发。";$("submit").hidden=true;
 }else{$("editor").close();await add([new File([value],"粘贴文书.txt")])}
 }catch(e){$("count").textContent=e.message}
};
$("dismiss").onclick=()=>$("editor").close();
$("filter").oninput=render;
$("paste").onclick=()=>edit("");
$("choose").onclick=()=>$("picker").click();
$("picker").onchange=e=>{add([...e.target.files]);e.target.value=""};
document.ondragover=e=>{e.preventDefault();$("drop").classList.add("over")};
document.ondragleave=()=>$("drop").classList.remove("over");
document.ondrop=e=>{e.preventDefault();$("drop").classList.remove("over");add([...e.dataTransfer.files])};
$("exit").onclick=async()=>{if(confirm("退出后未签署的材料需重新核对。确认退出吗？")){await api("exit");closed=true;document.body.textContent="工作台已退出，现在可以关闭页面。"}};
refresh();setInterval(()=>{if(jobs.some(j=>["checking","queued","processing","review"].includes(j.state))||follow||current)refresh()},800);
</script></body></html>`;
