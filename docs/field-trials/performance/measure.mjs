// Companion to packages/engine/tools/bench.ts and bench-review-xlsx.mjs.
// One generated input shared between isolated checkouts. Save only metrics
// and hashes. No originals, mappings, unreviewed files or signing keys.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [source,tmp,kind]=process.argv.slice(2);
const cwd=resolve(source),dir=resolve(tmp);
process.chdir(cwd);
const require=createRequire(join(cwd,'package.json'));
const load=path=>import(pathToFileURL(join(cwd,path)));
const hash=data=>createHash('sha256').update(data).digest('hex');
const model='22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f';
const save=(name,bytes)=>writeFileSync(join(dir,name),bytes,{flag:'wx',mode:0o600});

async function prepare(){
  const JSZip=require('jszip'),ExcelJS=require('exceljs');
  mkdirSync(dir,{recursive:true,mode:0o700});
  // Same 24-section fixture and thousand-character text as tools/bench.ts.
  const p='本院经审理查明，原告张三与被告李四签订房屋租赁合同，联系电话13812345678，'+
    '证件号110105199003074210，被告为北京宏图科技有限公司职员林晓梅。'+
    '涉案房屋位于江州市临江区幸福路八十八号三栋二单元，约定月租金四千五百元，'+
    '案号（2026）海民初1024号，合同编号HT-2024-0317。';
  const zip=new JSZip();
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+
    Array.from({length:24},(_,i)=>'<w:p><w:r><w:t>第'+(i+1)+'节。'+p+'</w:t></w:r></w:p>').join('')+'</w:body></w:document>');
  const date=new Date('2020-01-01T00:00:00Z');
  for(const file of Object.values(zip.files))file.date=date;
  save('docx',await zip.generateAsync({type:'nodebuffer'}));
  const kilo=('本院经审理查明，原告张三与被告李四于二〇二四年签订房屋租赁合同，约定月租金四千五百元。'+
    '被告委托诉讼代理人为北京宏图科技有限公司职员林晓梅，到庭参加诉讼。'+
    '涉案房屋位于江州市临江区幸福路八十八号三栋二单元，建筑面积九十六平方米。'+
    '经查，甲公司与乙公司均确认合同编号HT-2024-0317项下欠款已部分清偿。'+
    '联系电话13812345678，证件号110105199003074210，案号（2026）海民初1024号。').repeat(5);
  save('kilo',kilo);
  const questions=[
    '这笔借款最迟哪一天还？','请核对原告张三的起诉时间。','列一下付款节点。','款项于2026年2月1日付清，利息怎么算？',
    '请按被告李四的说法整理争点。','请把送达方式列成表。','证据三和证据七是否矛盾？','收到短信的号码是13812345678，核对一下。',
    '最后一次通知是哪天？','判决主文里谁负责还款？','已付17540.34元，还有多少本金？','对方上诉时需要补交哪些材料？',
  ];
  save('short',JSON.stringify(questions));
  // Same 3000 rows and five columns as tools/bench-review-xlsx.mjs.
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('样本');
  book.created=date;book.modified=date;
  sheet.addRow(['当事对象','联系方式','日期','金额','备注']);
  for(let i=0;i<3000;i++)sheet.addRow(['合成样本'+i,''+(13900000000+i),'2026年2月1日',i+100+'元','履行完毕']);
  const xlsx=await JSZip.loadAsync(await book.xlsx.writeBuffer());
  for(const file of Object.values(xlsx.files))file.date=date;
  save('xlsx',await xlsx.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
}
if(kind==='prepare'){await prepare();process.exit(0);}
if(availableParallelism()!==1)throw Error('run_under_taskset_single_cpu');
const sample=()=>({wall:performance.now(),cpu:process.cpuUsage()});
const delta=start=>{
  const cpu=process.cpuUsage(start.cpu);
  return {ms:+(performance.now()-start.wall).toFixed(1),cpuMs:+((cpu.user+cpu.system)/1000).toFixed(1),
    rssMiB:Math.round(process.memoryUsage().rss/1048576),peakMiB:Math.round(process.resourceUsage().maxRSS/1024)};
};
const result={kind,node:process.version,parallelism:availableParallelism(),stages:{}};
async function stage(name,run){
  const start=sample(),value=await run();
  result.stages[name]=delta(start);
  return value;
}
const start=sample();
// Native text-only Office opening cost, before model use. The CLI imports
// these modules directly. The public index also exports OCR, Excel and PDF.
if(kind==='docx-open'){
  const {createEngine}=await load('src/engine.ts');
  const {CodeLedger}=await load('src/ledger/ledger.ts');
  const ledger=new CodeLedger('performance'),engine=createEngine({ledger,mode:'alias'});
  try{
    const {prepareDocumentReview}=await stage('document',()=>load('src/review/document.ts'));
    const input=readFileSync(join(dir,'docx'));
    const doc=await stage('parse',()=>prepareDocumentReview(input,engine,ledger,'docx'));
    result.total=delta(start);
    result.textDigest=hash(doc.text);
    result.modules=['@napi-rs/canvas','sharp','exceljs'].filter(name=>require.cache[require.resolve(name)]);
    console.log(JSON.stringify(result,null,2));
  }finally{await engine.dispose();}
  process.exit(0);
}
const {createEngine,CodeLedger,ReviewSession,ReviewArchive}=await stage('import',()=>load('src/index.ts'));
const {prepareDocumentReview}=await load('src/review/document.ts');
const bytes=await stage('read',()=>readFileSync(join(dir,kind)));
result.input={bytes:bytes.length,sha256:hash(bytes)};
const ledger=new CodeLedger('performance'),engine=createEngine({ledger,mode:'alias'});
const proof=d=>{
  if(!d.ner.available||d.nerMeta?.modelSha256!==model)throw Error('missing_pinned_model');
  result.model=model;
  return {spans:d.spans.length,consistency:hash(JSON.stringify(d.spans.map(x=>[x.start,x.end,x.type,x.track,x.provenance,x.score,x.entropy])))};
};
const stat=(name,d)=>Object.assign(result.stages[name],proof(d));
try{
  const cold='原告合成样本，社会保险纠纷。';
  for(const label of ['first','warm'])stat(label,await stage(label,()=>engine.detectText(cold)));
  const t=sample();
  if(kind==='short'||kind==='kilo'){
    const texts=kind==='short'?JSON.parse(bytes.toString()):Array(12).fill(bytes.toString());
    const out=[];
    for(const [i,text] of texts.entries()){
      const label='sample'+(i+1);
      const copy=await stage(label,()=>engine.scrubText(text));
      const d=copy.receipt;stat(label,d);
      Object.assign(result.stages[label],{chars:text.length,verify:d.verify.status,reusedBatches:d.nerMeta.reusedBatches??0});
      out.push([copy.text,d.spans,d.verify]);
    }
    result.work=delta(t);
    const p95=Array.from({length:texts.length},(_,i)=>result.stages['sample'+(i+1)].ms).sort((a,b)=>a-b);
    result.p95=p95[Math.ceil(.95*p95.length)-1];
    result.output={cases:texts.length,sha256:hash(JSON.stringify(out))};
  }else{
    const doc=await stage('parse',()=>prepareDocumentReview(bytes,engine,ledger,kind));
    const detection=await stage('detect',()=>doc.detect?doc.detect((v,o)=>engine.detectText(v,o)):engine.detectText(doc.text));
    stat('detect',detection);
    const session=await stage('review',()=>new ReviewSession({text:doc.text,mode:'alias',detection,ledger,archive:ReviewArchive.loadOrCreate(null,'performance')}));
    const snapshot=await stage('snapshot',()=>session.snapshot());
    result.groups=snapshot.groups.length;
    const plan=await stage('plan',()=>session.buildPlan());
    const output=await stage('write',()=>doc.render(plan));
    result.work=delta(t);
    result.output={bytes:output.bytes.length,inputUnchanged:hash(bytes)===result.input.sha256,planSpans:plan.spans.length};
    if(!result.output.inputUnchanged)throw Error('source_changed');
    // Hash reopened contents, not package timestamps and compression choices.
    await stage('readback',async()=>{
      if(kind==='docx'){
        const zip=await require('jszip').loadAsync(output.bytes,{checkCRC32:true});
        const body=await zip.file('word/document.xml').async('string');
        const count=(s)=>body.split(s).length-1;
        result.output.sha256=hash(body);
        result.output.paragraphs=count('<w:p>');
        result.output.rentOccurrences=count('月租金四千五百元');
        result.output.originalContacts=count('13812345678')+count('110105199003074210');
      }else{
        const book=new (require('exceljs').Workbook)();
        await book.xlsx.load(output.bytes);
        const rows=book.getWorksheet('样本').getSheetValues().slice(1).map(row=>row.slice(1));
        let dateChanges=0,amountChanges=0,originalContacts=0;
        for(let i=0;i<3000;i++){
          const row=rows[i+1];
          if(row[2]!=='2026年2月1日')dateChanges++;
          if(row[3]!==i+100+'元')amountChanges++;
          if(row[1]===''+(13900000000+i))originalContacts++;
        }
        Object.assign(result.output,{sha256:hash(JSON.stringify(rows)),rows:rows.length,dateChanges,amountChanges,originalContacts});
      }
    });
  }
  result.total=delta(start);
  console.log(JSON.stringify(result,null,2));
}finally{await engine.dispose();}
