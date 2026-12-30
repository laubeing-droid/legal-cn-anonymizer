// Chromium, native XLSX locations, real ONNX, synthetic input only.
// Expose counts and timings only. No workbook data or private ledger leaves.
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,existsSync,rmSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {createEngine,CodeLedger,ReviewSession,ReviewArchive} from '../src/index.ts';
import {prepareDocumentReview} from '../src/review/document.ts';
import {startReviewServer} from '../src/review/server.ts';
import {verifyReviewApproval} from '../src/review/approval.ts';
const {chromium}=createRequire(resolve(process.env.LCA_BROWSER_DEPS??'.','package.json'))('playwright-core');
const root=mkdtempSync(join(tmpdir(),'lca-column-')),outPath=join(root,'delivery.xlsx');
const studio=process.argv.includes('--studio'),large=process.argv.includes('--large')||studio,count=large?3000:12;
function date(i:number){
  if(!studio)return '2026年2月1日';
  const d=new Date(Date.UTC(2017,0,1+i));
  return d.getUTCFullYear()+'年'+(d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日';
}
const sheet=new ExcelJS.Workbook(),tab=sheet.addWorksheet('样本');
tab.addRow(['当事对象','联系方式',large&&!studio?'日期':'签约日期','金额','备注']);
for(let i=0;i<count;i++)tab.addRow(['合成样本'+i,''+(13900000000+i),date(i),(large?i+100:100)+'元','履行完毕']);
const input=Buffer.from(await sheet.xlsx.writeBuffer());
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const before=hash(input),vaultRoot=join(root,'vault');
const ledger=new CodeLedger('column'),engine=createEngine({mode:'alias',ledger});
const browser=await chromium.launch({executablePath:process.env.LCA_CHROMIUM??'/usr/bin/chromium'});
const stats:Record<string,unknown>={rows:count};
const start=Date.now();
try{
  if(studio)await verifyStudio();
  else await verifyPanel();
}finally{await browser.close();await engine.dispose();rmSync(root,{recursive:true,force:true});}

async function verifyPanel(){
  const doc=await prepareDocumentReview(input,engine,ledger,'xlsx');
  const detection=await doc.detect!((v,o)=>engine.detectText(v,o));
  assert.equal(detection.nerMeta?.modelSha256,'22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f');
  const archive=ReviewArchive.loadOrCreate(join(root,'events.json'),'column');
  const session=new ReviewSession({text:doc.text,detection,mode:'alias',ledger,archive});
  const server=await startReviewServer({session,engine,vaultRoot,outPath,inputBytes:input,renderDocument:doc.render,nonContent:doc.headings});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:790}});
    page.setDefaultTimeout(30000);
    let errors=0;page.on('pageerror',()=>errors++);
    const response=()=>page.waitForResponse((r:any)=>r.url().endsWith('/api/decision'));
    const act=(v:string)=>page.locator('[data-act="'+v+'"]');
    await page.goto(server.url);
    await act('phoneColumn').waitFor();
    stats.readyMs=Date.now()-start;
    stats.before=session.snapshot().groups.length;
    assert.equal(stats.before,large?6001:14);
    const open=async(checkRange=false)=>{
      const t=Date.now();
      await act('phoneColumn').click();
      await page.getByLabel('工作表和列').selectOption('0');
      await page.getByLabel('手机号的处置').selectOption('fullMask');
      if(checkRange){
        await page.getByLabel('从第几行').fill('3');
        await page.locator('#phonePreview').click();
        await page.locator('#phoneApply:enabled').waitFor();
        assert.ok((await page.locator('#phoneSummary').textContent()).includes('共 '+(count-1)+' 格'));
        await page.getByLabel('从第几行').fill('2');
        assert.equal(await page.locator('#phoneApply').isDisabled(),true);
      }
      await page.locator('#phonePreview').click();
      await page.locator('#phoneApply:enabled').waitFor();
      const summary=await page.locator('#phoneSummary').textContent();
      assert.ok(summary.includes('共 '+count+' 格'));
      assert.equal(await page.locator('#phoneReview').evaluate((n:any)=>n.scrollWidth<=n.clientWidth),true);
      return Date.now()-t;
    };
    stats.previewMs=await open();
    if(large){
      await page.locator('#phoneNext').click();
      assert.ok(await page.locator('#phoneRows').getByText('B42',{exact:true}).count());
    }
    const shots=process.env.LCA_SCREENSHOTS;
    if(shots){
      mkdirSync(shots,{recursive:true});
      // Screenshots for shared evidence omit even synthetic source values.
      await page.locator('#phoneReview').screenshot({
        path:join(shots,large?'column-3000.png':'column-preview.png'),
        mask:[page.locator('#phoneRows td:nth-child(2)')],maskColor:'#dfe4e9',
      });
    }
    await page.setViewportSize({width:390,height:760});
    assert.equal(await page.locator('#phoneReview').evaluate((n:any)=>n.scrollWidth<=n.clientWidth),true);
    await page.setViewportSize({width:1280,height:790});
    const accept=async()=>{
      const t=Date.now();
      await page.locator('#phoneApply').focus();
      await page.keyboard.press('Enter');
      await page.locator('#phoneReview').waitFor({state:'hidden'});
      await page.getByText('已处理 '+count+' 格手机号。',{exact:false}).waitFor();
      return Date.now()-t;
    };
    stats.acceptMs=await accept();
    const events=ReviewArchive.loadOrCreate(join(root,'events.json'),'column').eventsView();
    const confirms=events.filter(e=>e.kind==='confirm'&&e.target?.type==='phone');
    assert.equal(new Set(confirms.map(e=>e.target?.index)).size,count);
    stats.phoneEvents=confirms.length;
    const state=session.snapshot();
    const pending=state.groups.filter(g=>g.indices.some(i=>!state.spans[i]!.confirmed));
    assert.ok(pending.every(g=>g.type!=='phone'));
    stats.pendingGroups=pending.length;
    assert.equal(stats.pendingGroups,large?3001:2);
    assert.equal(await act('sign').isEnabled(),false);
    assert.equal(existsSync(outPath),false);
    const preserve=async(kind:string,n:number)=>{
      const start=Date.now();
      await act('factColumn').click();
      const option=page.locator('#phoneColumn option').filter({hasText:kind});
      const value=await option.getAttribute('value');
      await page.getByLabel('工作表和列').selectOption(value);
      assert.equal(await page.locator('#phoneAction').inputValue(),'keep');
      await page.locator('#phonePreview').click();
      await page.locator('#phoneApply:enabled').waitFor();
      const summary=await page.locator('#phoneSummary').textContent();
      assert.ok(summary.includes('原样保留')&&summary.includes('共 '+n+' 格'));
      const previewMs=Date.now()-start;
      if(large){
        assert.equal(await page.locator('#phoneColumn option').count(),2); // generic 日期 is not an approved legal header
        await page.locator('#phoneToggle').click();
        assert.ok((await page.locator('#phoneRows').textContent()).includes('已有决定'));
        await page.locator('#phoneToggle').click();
      }
      const row=page.locator('#phoneRows tbody tr').first();
      assert.equal(await row.locator('td').nth(1).innerText(),await row.locator('td').nth(2).innerText());
      if(shots&&large)await page.locator('#phoneReview').screenshot({path:join(shots,'keep-amount.png'),
        mask:[page.locator('#phoneRows td:not(:first-child)')],maskColor:'#dfe4e9'});
      const t=Date.now();
      await page.locator('#phoneApply').focus();
      await page.keyboard.press('Enter');
      await page.locator('#phoneReview').waitFor({state:'hidden'});
      await page.getByText('已原样保留 '+n+' 格'+kind+'。',{exact:false}).waitFor();
      return {previewMs,acceptMs:Date.now()-t,cells:n};
    };
    if(large){
      const after=[];
      for(let i=0;i<2;i++){
        const t=Date.now();
        const [reply]=await Promise.all([response(),act('confirm').click()]);
        const patch=await reply.json();
        assert.ok(patch.confirmationEvents&&!patch.text&&!patch.spans);
        await page.waitForFunction((left:number)=>document.getElementById('signHint')?.textContent?.includes('还有 '+left+' 项'),pending.length-i-1);
        after.push({frames:patch.confirmedIndices.length,bytes:Buffer.byteLength(JSON.stringify(patch)),ms:Date.now()-t});
      }
      stats.followingDecisions=after;
      stats.amounts=await preserve('金额',count-1);
    }else{
      await Promise.all([response(),act('undo').click()]);
      await page.locator('[data-act="redo"]:enabled').waitFor();
      assert.equal(session.pendingConfirmationFrames().length,count*3);
      await open(true);
      await accept();
      stats.dates=await preserve('法律日期',count);
      assert.equal(await act('sign').isEnabled(),false);
      stats.amounts=await preserve('金额',count);
    }
    assert.equal(session.pendingConfirmationFrames().length,0);
    assert.equal(await act('sign').isEnabled(),true);
    const signStart=Date.now();
    page.setDefaultTimeout(180000);
    await act('sign').click();
    const [reply]=await Promise.all([page.waitForResponse((r:any)=>r.url().endsWith('/api/apply')),act('doExport').click()]);
    if(!reply.ok()){
      const {error,reasons,residuals}=await reply.json();
      console.log(JSON.stringify({error,reasons,residuals}));
    }
    assert.equal(reply.status(),200);
    stats.exportMs=Date.now()-signStart;
    const output=readFileSync(outPath),plan=session.buildPlan();
    verifyReviewApproval(vaultRoot,input,output,{...plan,exemptions:[...(plan.exemptions??[]),...doc.headings!]},'column');
    const copy=new ExcelJS.Workbook();await copy.xlsx.load(output as unknown as ExcelJS.Buffer);
    const cells=copy.worksheets[0]!;
    for(let r=2;r<count+2;r++){
      assert.ok(/^\*{11}$/.test(cells.getCell('B'+r).text));
      assert.equal(cells.getCell('C'+r).text,'2026年2月1日');
      assert.equal(cells.getCell('D'+r).text,(large?r+98:100)+'元');
    }
    stats.signedCopyReadback=true;
    stats.exportAndReadbackMs=Date.now()-signStart;
    stats.endToEndMs=Date.now()-start;
    assert.equal(errors,0);
    assert.equal(before,hash(input));
    console.log(JSON.stringify({...stats,sourceUnchanged:true,peakMiB:Math.round(process.resourceUsage().maxRSS/1024)}));
  }finally{server.close();await server.closed;}
}


async function verifyStudio(){
  const {startStudio}=await import('../src/review/studio.ts');
  const host=await startStudio(resolve(process.env.LCA_TEST_CLI??'src/cli/lca.ts'),0,vaultRoot);
  const page=await browser.newPage({viewport:{width:1360,height:850}});
  try{
    page.setDefaultTimeout(180000);
    page.on('dialog',(d:any)=>d.accept());
    let errors=0;page.on('pageerror',()=>errors++);
    await page.goto(host.url);
    const name='合成交易明细.xlsx',row=page.locator('.row').filter({hasText:name});
    const t=Date.now();
    await page.locator('#picker').setInputFiles({name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:input});
    await row.locator('.review,.failed,.invalid').waitFor({state:'attached'});
    assert.equal(await row.locator('.failed,.invalid').count(),0);
    if(!await page.locator('#workspace').isVisible())await row.getByText('开始核对').click();
    const f=page.frameLocator('iframe'),act=(v:string)=>f.locator('[data-act="'+v+'"]');
    await act('phoneColumn').waitFor();
    stats.readyMs=Date.now()-t;
    const decisions=[];
    for(const [i,kind]of ['手机号','法律日期','金额'].entries()){
      assert.equal(await act('sign').isEnabled(),false);
      const before=Date.now();
      await act(i?'factColumn':'phoneColumn').click();
      const option=f.locator('#phoneColumn option').filter({hasText:kind});
      await f.getByLabel('工作表和列').selectOption(await option.getAttribute('value'));
      if(!i)await f.getByLabel('手机号的处置').selectOption('fullMask');
      await f.locator('#phonePreview').click();
      await f.locator('#phoneApply:enabled').waitFor();
      assert.ok((await f.locator('#phoneSummary').textContent()).includes('3000 组'+kind+'、共 3000 格'));
      const previewMs=Date.now()-before;
      const a=Date.now();
      await f.locator('#phoneApply').click();
      await f.getByText('3000 格'+kind+'。',{exact:false}).waitFor();
      decisions.push({kind,previewMs,acceptMs:Date.now()-a});
    }
    stats.decisions=decisions;
    const sign=Date.now();
    await act('sign').click();
    const [reply]=await Promise.all([page.waitForResponse((r:any)=>r.url().endsWith('/api/apply')),act('doExport').click()]);
    if(!reply.ok())throw Error('review_gate '+(await reply.json()).error);
    await row.getByText('下载副本').waitFor();
    stats.exportMs=Date.now()-sign;
    const download=async(label:string)=>{
      const [file]=await Promise.all([page.waitForEvent('download'),row.getByText(label,{exact:true}).click()]);
      return readFileSync(await file.path());
    };
    const d=Date.now(),output=await download('下载副本');
    stats.downloadMs=Date.now()-d;
    const copy=new ExcelJS.Workbook();await copy.xlsx.load(output as unknown as ExcelJS.Buffer);
    const cells=copy.worksheets[0]!;
    assert.equal(cells.rowCount,count+1);
    for(let r=2;r<count+2;r++){
      assert.ok(/^\*{11}$/.test(cells.getCell('B'+r).text));
      assert.ok(cells.getCell('C'+r).text===date(r-2));
      assert.ok(cells.getCell('D'+r).text===(r+98)+'元');
      assert.ok(cells.getCell('A'+r).text==='合成样本'+(r-2)&&cells.getCell('E'+r).text==='履行完毕');
    }
    stats.endToEndMs=Date.now()-t;
    assert.ok(before===hash(await download('取回原件')));
    assert.equal(errors,0);
    console.log(JSON.stringify({...stats,outputBytes:output.length,signedCopyReadback:true,sourceUnchanged:true}));
  }finally{await page.close();host.stop();await host.closed;}
}
