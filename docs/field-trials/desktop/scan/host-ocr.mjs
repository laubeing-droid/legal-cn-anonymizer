// Isolated Juscite integration trial. The fixture and signed result are
// pinned by the test, not selected by the model or by a network response.
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {createOutboundSession} from '../../../../packages/engine/src/outbound.ts';
import {bindJuscite} from '../../../../integrations/juscite/binding.mjs';

const load = name=>import(pathToFileURL(resolve(process.argv[2],'plugins/dsh-engine/workspace',name)));
const {createMaterialOcrService} = await load('material-ocr.js');
const {runOcrWorker} = await load('intake-document.js');
const {revisionKey} = await load('extract.mjs');
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const original = await readFile(new URL('input.pdf',import.meta.url));
const signed = await readFile(new URL('review/copy.pdf',import.meta.url));
assert.equal(sha(original),'c0e2903aa5d54605d4a4062a7a26acc8d09040a599d0244341c930bc4e601893');
assert.equal(sha(signed),'5b286e16f9056921a8402c63de5cf9d2726b5cd1e7c909d6558b512828b35ae1');
const signal = AbortSignal.timeout(90000);
const root = await mkdtemp(join(tmpdir(),'scan-fixture-'));
const file = 'workspace-local-only.pdf', caseId = 'case-private-7';
const revision = revisionKey(original), endpoint = 'https://ocr.invalid';
const path = join(root,file);
const pages = [1,2,3];
async function render(source){
  const images = [];
  await runOcrWorker({mode:'ocr_pages',source,engine:'render',pages,dpi:144},
    {signal,onPage:r=>{if(r.image)images[r.page-1]=Buffer.from(r.image,'base64');}});
  for(const p of pages)assert.ok(images[p-1]?.length);
  return images;
}
let current, scenario, packets, uploaded;
const server = createServer(async(req,res)=>{
  const chunks=[];
  for await (const part of req)chunks.push(part);
  const body=Buffer.concat(chunks);
  packets.push({path:req.url,body,headers:req.headers});
  const page = Number(req.url.split('/')[2]);
  if(req.url==='/submit'){
    const index=JSON.parse(body).pageIndex;
    if(scenario==='withdraw' && index===2)current=false;
    res.end(JSON.stringify({uploadUrl:endpoint+'/upload/'+index,pollUrl:endpoint+'/poll/'+index}));
  }else if(req.url.startsWith('/upload/')){
    uploaded.push({page,bytes:body.length,sha256:sha(body)});
    res.end('{}');
  }else if(req.url.startsWith('/poll/')){
    res.end(JSON.stringify({status:'done',resultUrl:endpoint+'/result/'+page}));
  }else res.end(JSON.stringify({pageIndex:page,text:'Synthetic page '+page}));
});
try{
  await writeFile(path,original);
  const copyPath=join(root,'reviewed.pdf');
  await writeFile(copyPath,signed);
  const source=await render(path), copy=await render(copyPath);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const results=[];
  for(scenario of ['approved','wrongPage','withdraw','wrongCase']){
    current=true; packets=[]; uploaded=[];
    const binding=bindJuscite(pages.map(page=>{
      const i=scenario==='wrongPage' && page===2 ? 0 : page-1;
      const session=createOutboundSession({matter:caseId,version:revision,recipient:endpoint,task:'ocr',
        threadId:'test-ocr',required:[caseId,file],rules:'trial',isCurrent:()=>current,
        images:[{original:source[i],copy:copy[i]}]});
      return {session,channels:['vision'],route:{provider:'ocr',api:'ocr',model:'user-endpoint',
        baseUrl:endpoint+'/submit',caseId,revision,page}};
    }));
    const request={signal,json:async()=>({endpoint:endpoint+'/submit',token:'inert-test-only'})};
    const service=createMaterialOcrService({dataDir:join(root,scenario),keychain:new Map(),
      media:{owner:r=>assert.equal(r,request)},readWorkspacePath:()=>({root}),resolveInside:resolve,
      resolveOutbound:binding.resolveOutbound,authorizeExternal:({provider})=>assert.equal(provider,'ocr.invalid'),
      fetchExternal:(dest,init)=>{
        const url=new URL(dest);
        assert.equal(url.origin,endpoint);
        assert.equal(init.redirect,'error');
        return fetch('http://127.0.0.1:'+server.address().port+url.pathname,init);
      }});
    const start=performance.now();
    await service.configure(request);
    const matter=scenario==='wrongCase'?'unrelated-8':caseId;
    const job=await service.start(request,{caseId:matter,paths:[file],
      ocr:{engine:'user-endpoint',pages,dpi:144,allowExternal:true}});
    let status;
    do{
      await delay(35,undefined,{signal});
      status=await service.get(request,matter,job.id);
    }while(['running','queued'].includes(status.status));
    binding.revoke();
    const expected={approved:[1,2,3],wrongPage:[1,3],withdraw:[1],wrongCase:[]}[scenario];
    assert.deepEqual(uploaded.map(u=>u.page),expected);
    assert.equal(status.status,expected.length===3?'completed':expected.length===0?'failed':'partial');
    for(const packet of packets){
      assert.ok(![file,caseId,revision].some(v=>JSON.stringify(packet.headers).includes(v)));
      if(packet.path.startsWith('/upload/')){
        assert.equal(packet.headers.authorization,undefined);
        assert.ok(packet.body.equals(copy[Number(packet.path.split('/')[2])-1]));
        assert.ok(!source.some(img=>img.equals(packet.body)));
        if(process.argv[3] && scenario==='approved'){
          const page=Number(packet.path.split('/')[2]);
          assert.ok(pages.includes(page));
          await writeFile(join(process.argv[3],'received-'+page+'.png'),packet.body,{flag:'wx',mode:0o600});
        }
      }else if(packet.path==='/submit'){
        const meta=JSON.parse(packet.body);
        assert.deepEqual(meta,{pageIndex:meta.pageIndex,total:3,language:'chi_sim+eng',format:'png'});
      }else assert.equal(packet.body.length,0);
    }
    assert.equal(packets.length,4*expected.length+(scenario==='withdraw'?1:0));
    results.push({scenario,status:status.status,requests:packets.length,uploaded,ms:Math.round(performance.now()-start)});
  }
  assert.ok(original.equals(await readFile(path)));
  console.log(JSON.stringify({synthetic:true,signed:sha(signed),unchanged:true,provider:'loopback',results},null,2));
}finally{
  server.closeAllConnections();
  server.close();
  await rm(root,{recursive:true,force:true});
}
