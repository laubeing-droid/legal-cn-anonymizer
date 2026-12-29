// Run from packages/engine. The listener accepts only the exact synthetic
// transcript with aliases, agreed amounts and dates, each step in order.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
const { createOutboundSession } = await import(pathToFileURL(resolve('src/outbound.ts')));
const prompts = ['请按日期梳理','只列付款条款','请给出对应页码','把上文改成表格','比较两版付款条款','付款日期是哪天','请列出还缺哪些证据','从原告的角度改写','再简短一点','继续'];
const entries = Array.from({length:60}, (_, i) => '临桥合成供应商第'+(i+1)+'分公司');
const text = (approved) => Array.from({length:900}, (_, i) => {
  const k = i % entries.length;
  const party = approved ? '供货方〔'+(k+1)+'〕' : entries[k];
  return '第'+(i+1)+'笔　'+party+'  已确认发货，\n于2025年11月'+(1+i%30)+'日支付货款'+(2800+i)+'元。逾期按合同第'+(1+i%8)+'条约定计算。';
}).join('\n');
const original = text(false), copy = text(true);
const received = [];
const server = createServer(async (req,res)=>{
  const chunks=[];
  for await (const chunk of req) chunks.push(chunk);
  const data=Buffer.concat(chunks);
  const wanted = {messages:[{role:'user',content:copy},...prompts.slice(0,received.length+1).map(content=>({role:'user',content}))]};
  res.statusCode = data.toString() === JSON.stringify(wanted) ? 200 : 422;
  received.push({status:res.statusCode,bytes:data.length});
  res.end();
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const url = 'http://127.0.0.1:'+server.address().port;
const start=performance.now(),cpu=process.cpuUsage();
const session = createOutboundSession({matter:'A',rules:'1',version:'1',recipient:'synthetic',task:'contract',threadId:'local-thread',required:entries,reviewed:[{original,copy}],isCurrent:()=>true});
const round = x=>Math.round(x*100)/100;
const setupMs=round(performance.now()-start);
const messages=[{role:'user',content:original}];
try{
  for (const content of prompts) {
    messages.push({role:'user',content});
    const begin=performance.now();
    const request=await session.prepareOutbound({channel:'pi',request:{messages}});
    const payload=await session.prepareOutbound({channel:'pi-payload',request});
    const prepared=performance.now();
    const response=await fetch(url,{method:'POST',body:JSON.stringify(payload)});
    await response.text();
    assert.equal(response.status,200);
    Object.assign(received.at(-1),{twoChecksMs:round(prepared-begin),elapsedMs:round(performance.now()-begin)});
  }
  const {user,system}=process.cpuUsage(cpu);
  assert.equal(received.length,10);
  assert.equal(messages[0].content,original);
  console.log(JSON.stringify({setupMs,characters:original.length,received,checksMs:round(received.reduce((n,r)=>n+r.twoChecksMs,0)),wallMs:round(performance.now()-start),cpuMs:round((user+system)/1000),rssMiB:Math.round(process.resourceUsage().maxRSS/1024)}));
} finally { session.revoke();server.close(); }
