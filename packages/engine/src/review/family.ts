export const familyStyle = String.raw`
:root{--paper:#fff;--ink:#171717;--soft:#f8f8f8;--edge:#ddd;--weak:#555;--fill:#eee;--focus:#0066dd;--good:#166b32;--warn:#914e00;--bad:#b42020;--face:MiSans,"Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",system-ui,sans-serif}
html[data-theme=dark]{--paper:#202020;--ink:#fafafa;--soft:#161616;--edge:#484848;--weak:#c1c1c1;--fill:#333;--focus:#83bfff;--good:#93dfa4;--warn:#ffc27a;--bad:#ffa6a6;color-scheme:dark}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
button[data-palette],#commands button{font:500 14px/1.5 var(--face);background:var(--paper);color:var(--ink);border:1px solid var(--edge);padding:5px 10px;border-radius:7px;cursor:pointer;white-space:nowrap}
button[data-palette]:hover,#commands button:hover,#commands button[aria-current=true]{background:var(--fill);color:var(--ink)}
#commands{position:fixed;inset:0;margin:auto;padding:16px;max-height:85dvh;width:min(450px,92vw);border-radius:14px;border:1px solid var(--edge);box-shadow:0 10px 80px #0003;background:var(--paper);color:var(--ink);font:14px/1.625 var(--face);overflow:auto}
#commands::backdrop{background:#0005}
#commands input{box-sizing:border-box;display:block;width:100%;margin:12px 0;padding:10px 12px;background:var(--soft);border:1px solid var(--edge);border-radius:8px;font:inherit;color:inherit}
#commands .cmd-options{overflow:auto;max-height:48dvh;min-height:44px}
#commands .cmd-options button{display:flex;justify-content:space-between;align-items:center;width:100%;border:0;padding:8px 12px;text-align:left;white-space:normal}
#commands button[aria-disabled=true],#commands small{color:var(--weak);font-size:13px}
#commands .cmd-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
@media(max-width:700px){button[data-palette]{padding:4px 6px;font-size:13px}button[data-palette] kbd{display:none}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;animation-duration:0s!important;transition-duration:0s!important}}
`;
// Only static labels enter the palette. Never index case data.
export const familyScript = String.raw`
;(() => {
 const root=document.documentElement;
 root.dataset.theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
 const bar=document.querySelector('[data-family-tools]') || document.querySelector('header');
 if(bar && !document.querySelector('[data-palette]') && bar.id!=='appHead'){
   const b=document.createElement('button'); b.type='button'; b.dataset.palette=''; b.innerHTML='命令 <kbd>Ctrl K</kbd>'; bar.append(b);
 }
 const modal=document.createElement('dialog');modal.id='commands';modal.setAttribute('aria-label','工作台命令');
 modal.innerHTML='<div class="cmd-top"><strong>常用操作</strong><button type="button">关闭</button></div><input aria-label="查找命令" placeholder="输入操作名称" autocomplete="off" type="search"><div class="cmd-options"></div><small>↑ ↓ 选择　回车执行　Esc 返回</small>';
 document.body.append(modal);
 const q=modal.querySelector('input'), list=modal.querySelector('.cmd-options');
 const labels={choose:'选择文件',paste:'粘贴文字',filter:'查找或筛选',q:'查找原文或实体',prev:'上一页',next:'下一页',pending:'下一待核页',jump:'跳转页码',smaller:'缩小',larger:'放大',confirm:'确认本页',undo:'撤销',redo:'重做',apply:'签署并保存',back:'返回列表',retry:'重新载入',switch:'切换原图和结果',coordinates:'按坐标补框'};
 const actions={next:'下一项',prev:'上一项',undo:'撤销',redo:'重做',sign:'签署并导出',findText:'查找下一处',confirmOne:'只确认这一处',confirm:'确认这组'};
 let rows=[],index=0;
 function select(i){
  if(!rows.length)return;
  list.children[index]?.removeAttribute('aria-current'); index=(i+rows.length)%rows.length;
  const b=list.children[index];b.setAttribute('aria-current','true');b.scrollIntoView({block:'nearest'});q.setAttribute('aria-activedescendant',b.id);
 }
 function render(){
  rows=[];index=0;list.replaceChildren();q.removeAttribute('aria-activedescendant');
  const workspace=document.querySelector('#workspace:not([hidden]) iframe');
  for(const el of (workspace?.parentElement||document).querySelectorAll('button,input,select,textarea')){
   const title=el.dataset.command || actions[el.dataset.act] || labels[el.id];
   if(!title||typeof title!=='string'||!el.getClientRects().length||el.closest('dialog,[inert]')||el.type==='password')continue;
   rows.push({title,el});
  }
  rows.push({title:root.dataset.theme==='dark'?'切换浅色外观':'切换深色外观',run:()=>{root.dataset.theme=root.dataset.theme==='dark'?'light':'dark'}});
  rows=rows.filter(row=>row.title.includes(q.value.trim()));
  rows.forEach(({title,el,run},i)=>{
   const b=document.createElement('button');b.id='cmd-option-'+i;b.textContent=title;
   if(el?.disabled){b.setAttribute('aria-disabled','true');const why=document.createElement('small');why.textContent=el.dataset.reason || (['sign','apply','confirm'].includes(el.dataset.act||el.id)?'请先核对待处理内容':'当前无可用操作');b.append(why)}
   b.onclick=()=>{if(el && (el.disabled||!el.isConnected||!el.getClientRects().length)){render();return}
    modal.close();if(run)run();else {el.focus();if(el.matches('button'))el.click()}};
   list.append(b);
  });
  if(rows.length)select(0);else list.textContent='没有匹配的操作';
 }
 function open(){
   if(document.querySelector('dialog[open],[role=dialog][aria-modal=true]'))return;
   modal.showModal();q.value='';render();q.focus();
 }
 modal.querySelector('button').onclick=()=>modal.close();
 modal.addEventListener('click',e=>e.stopPropagation());q.oninput=render;
 document.addEventListener('click',e=>{if(e.target.closest('[data-palette]'))open()});
 document.addEventListener('keydown',e=>{
  if(e.isComposing)return;
  if(modal.open){
   e.stopImmediatePropagation();
   if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();q.focus();select(index+(e.key==='ArrowUp'?-1:1))}
   else if(e.key==='Enter'&&e.target===q){e.preventDefault();list.children[index]?.click()}
   else if(e.key==='Escape'){e.preventDefault();modal.close()}
  }else if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='k'){
   e.preventDefault();e.stopImmediatePropagation();open();
  }
 },true);
})();
`;

// Non-pointer alternative shared by standalone images and Word media.
export const coordinateScript = String.raw`
function enterRectangle(width,height,add){
 const d=document.createElement('dialog');
 d.setAttribute('aria-label','按坐标补框');
 d.innerHTML='<form><strong>补一处遮盖</strong><p>以左上角为起点，单位为原图像素。尺寸 '+width+' × '+height+'</p>'+
 ['距左','距上','宽度','高度'].map((s,i)=>'<label style="display:block;margin:8px 0">'+s+' <input style="width:9em" type="number" required min="'+(i<2?0:1)+'" max="'+(i%2?height:width)+'"></label>').join('')+
 '<p role="alert"></p><button type="button">取消</button> <button type="submit">补框并预览</button></form>';
 document.body.append(d);d.onclose=()=>d.remove();d.querySelector('button').onclick=()=>d.close();
 d.querySelector('form').onsubmit=e=>{e.preventDefault();
  const [x,y,w,h]=Array.from(d.querySelectorAll('input'),el=>el.valueAsNumber);
  if(x+w>width||y+h>height){d.querySelector('[role=alert]').textContent='遮盖框超出图片，请减小宽度或高度。';return}
  d.close();add({x,y,width:w,height:h,shape:'rect'});
 };
 d.showModal();
}
`;

export const imageLabelScript = String.raw`const KIND_LABEL={ocr:'文本识别',seal:'印章',signature:'签名',face:'人脸',barcode:'二维码或条码',manual:'手工',name:'姓名',person:'姓名',org:'机构',org_rep:'负责人姓名',org_suffix:'机构',organization:'机构',address:'地址',address_label:'地址',project:'项目',location:'地点',phone:'手机号',email:'邮箱',ocr_low_confidence:'识别不确定',id_card:'身份证号',case_no:'案号',bank_card:'银行卡号',bank_account:'银行账户',landline:'固定电话',hotline:'服务热线',phone_intl:'国际电话',fax:'传真',postal_code:'邮编',contract_no:'合同编号',invoice_no:'发票号码',registration_no:'登记编号',payment_account:'支付账号',express_no:'快递单号',passport:'护照号',uscc:'信用代码',plate:'车牌号',age:'年龄',gender:'性别',birth_date:'出生日期',date:'日期',money:'金额',weixin:'微信号',url:'网址'};`;
