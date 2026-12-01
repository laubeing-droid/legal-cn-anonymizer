import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,type RenderPlan} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {prepareXlsReview} from '../src/review/xls.ts';
import {buildXls97Sample} from '../tools/legacy-samples.ts';
import {parseCfb,rootStream,writeCfb} from '../src/writeback/cfb.ts';
import {parseBiffGlobals,extractCellText} from '../src/writeback/xls97.ts';

test('native XLS mechanism: cross-occurrence exemptions are clipped locally while active spans still refuse',async()=>{
 const phone='13812345678',ledger=new CodeLedger('xls-exemption-fragments'),engine=createEngine({ner:false,mode:'full',ledger});
 try{
  const input=buildXls97Sample([{name:'Synthetic',cells:[0,1,2].map(col=>({row:0,col,kind:'labelsst' as const,value:phone}))}]),prepared=await prepareXlsReview(input,engine,ledger),detection=await engine.detectText(prepared.text);
  assert.equal(detection.ner.available,false,'mechanism only; no production NER qualification');
  const first=prepared.text.indexOf(phone),second=prepared.text.indexOf(phone,first+phone.length),third=prepared.text.indexOf(phone,second+phone.length),span=detection.spans.find(span=>span.start===third)!;assert.ok(span);
  const plan:RenderPlan={ner:detection.ner,spans:[{...span,action:'fullMask'}],exemptions:[{start:first,end:second+phone.length}]};
  const result=await prepared.render(plan),values=extractCellText(rootStream(parseCfb(result.bytes).root,'Workbook')!).split('\t');
  assert.equal(values[0],phone);assert.equal(values[1],phone);assert.equal(values[2]!.includes(phone),false);assert.equal(result.writeback.residualHits,0);
  await assert.rejects(prepared.render({...plan,exemptions:[{start:first+2,end:second+2}]}),/xls97_review_occurrence_verification_failed/);
  const headingOnly=await prepared.render({...plan,spans:detection.spans.map(span=>({...span,action:'fullMask'})),exemptions:[{start:first-2,end:first}]});assert.equal(extractCellText(rootStream(parseCfb(headingOnly.bytes).root,'Workbook')!).includes(phone),false);
  await assert.rejects(prepared.render({...plan,spans:[{...span,start:first,end:third+phone.length,action:'fullMask'}]}),/xls97_review_cross_occurrence_span/);
  await assert.rejects(prepared.render({...plan,spans:[{...span,start:first,end:third+phone.length,action:'keep'}]}),/xls97_review_cross_occurrence_span/);
 }finally{await engine.dispose();}
});

test('native XLS mechanism: independent shared-string occurrences, inline and numeric identifiers; explicit keep is local',async()=>{
 const phone='13812345678',ledger=new CodeLedger('xls-occurrences'),engine=createEngine({ner:false,mode:'full',ledger});
 try{
  const input=buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'labelsst',value:phone},{row:0,col:1,kind:'labelsst',value:phone},{row:0,col:2,kind:'label',value:phone},{row:0,col:3,kind:'number',value:Number(phone)},{row:1,col:0,kind:'number',value:100.25}]}]);
  const original=Buffer.from(input),prepared=await prepareXlsReview(input,engine,ledger),detection=await engine.detectText(prepared.text);
  assert.equal(detection.ner.available,false,'mechanism evidence only, never delivery approval');
  const first=prepared.text.indexOf(phone,prepared.text.indexOf('!A1 '));assert.ok(first>=0);
  const plan:RenderPlan={spans:detection.spans.map(span=>({...span,action:span.start===first?'keep':'fullMask'}))};
  const rendered=await prepared.render(plan),stream=rootStream(parseCfb(rendered.bytes).root,'Workbook')!,values=extractCellText(stream).split('\t');
  assert.equal(Buffer.from(input).equals(original),true);assert.equal(values[0]===phone,true);assert.equal(values.slice(1).some(value=>value.includes(phone)),false);
  assert.equal(values.length,4);assert.equal(rendered.writeback.residualHits,0);assert.equal(parseBiffGlobals(stream).sst!.strings.length,2);
  assert.deepEqual(rendered.writeback.sheetNames,[]);
 }finally{await engine.dispose()}
});

test('native XLS mechanism: orphaned SST text is physically removed and cross-occurrence plans are refused',async()=>{
 const phone='13812345678',orphan='13912345678',ledger=new CodeLedger('xls-orphan'),engine=createEngine({ner:false,mode:'full',ledger});
 try{
  const cfb=parseCfb(buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'labelsst',value:phone},{row:1,col:0,kind:'labelsst',value:orphan}]}])),stream=Buffer.from(rootStream(cfb.root,'Workbook')!),parts:Buffer[]=[];
  for(let p=0;p<stream.length;){const id=stream.readUInt16LE(p),length=stream.readUInt16LE(p+2);if(!(id===0xfd&&stream.readUInt16LE(p+4)===1))parts.push(stream.subarray(p,p+4+length));p+=4+length}
  const input=writeCfb({...cfb.root,children:cfb.root.children!.map(node=>node.name==='Workbook'?{...node,data:Buffer.concat(parts)}:node)}),prepared=await prepareXlsReview(input,engine,ledger);
  assert.equal(prepared.text.includes(orphan),false);const detection=await engine.detectText(prepared.text),plan:RenderPlan={spans:detection.spans.map(span=>({...span,action:'fullMask'}))};
  const result=await prepared.render(plan),out=Buffer.from(rootStream(parseCfb(result.bytes).root,'Workbook')!);
  assert.equal(out.includes(Buffer.from(orphan)),false);assert.equal(out.includes(Buffer.from(orphan,'utf16le')),false);assert.equal(parseBiffGlobals(out).sst!.strings.length,1);
  await assert.rejects(prepared.render({spans:[{...plan.spans[0]!,start:0}]}),/cross_occurrence/);
 }finally{await engine.dispose()}
});

test('native XLS mechanism: kept source and masked reference cache are a named conflict; aligned decisions retain the formula',async()=>{
 const phone='13812345678',ledger=new CodeLedger('xls-formula-ref'),engine=createEngine({ner:false,mode:'full',ledger});
 try{
  const input=buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'labelsst',value:phone},{row:1,col:1,kind:'formula_string',value:phone}]}]),prepared=await prepareXlsReview(input,engine,ledger),detection=await engine.detectText(prepared.text),first=prepared.text.indexOf(phone);
  await assert.rejects(prepared.render({spans:detection.spans.map(span=>({...span,action:span.start===first?'keep':'fullMask'}))}),/formula_review_conflict/);
  const result=await prepared.render({spans:detection.spans.map(span=>({...span,action:'fullMask'}))});assert.equal(extractCellText(rootStream(parseCfb(result.bytes).root,'Workbook')!).includes(phone),false);
 }finally{await engine.dispose()}
});

test('native XLS mechanism: variable-length Unicode aliases rebuild a string constant and its cache together',async()=>{
 const phone='13812345678',ledger=new CodeLedger('xls-formula-literal'),engine=createEngine({ner:false,mode:'alias',ledger});
 try{
  const cfb=parseCfb(buildXls97Sample([{name:'Synthetic',cells:[{row:0,col:0,kind:'formula_string',value:phone}]}])),stream=Buffer.from(rootStream(cfb.root,'Workbook')!),parts:Buffer[]=[];
  for(let p=0;p<stream.length;){const id=stream.readUInt16LE(p),size=stream.readUInt16LE(p+2);if(id===6){const token=Buffer.concat([Buffer.from([0x17,phone.length,0]),Buffer.from(phone)]),body=Buffer.concat([stream.subarray(p+4,p+26),token]),header=Buffer.alloc(4);body.writeUInt16LE(token.length,20);header.writeUInt16LE(6,0);header.writeUInt16LE(body.length,2);parts.push(header,body)}else parts.push(stream.subarray(p,p+4+size));p+=4+size;}
  const input=writeCfb({...cfb.root,children:cfb.root.children!.map(node=>node.name==='Workbook'?{...node,data:Buffer.concat(parts)}:node)}),prepared=await prepareXlsReview(input,engine,ledger),detection=await engine.detectText(prepared.text);
  assert.equal(detection.spans.length,1,'one logical cell value; the derived constant cache is not a second decision');
  const result=await prepared.render({spans:detection.spans.map(span=>({...span,action:'code'}))}),out=Buffer.from(rootStream(parseCfb(result.bytes).root,'Workbook')!);
  assert.equal(out.includes(Buffer.from(phone)),false);assert.equal(out.includes(Buffer.from(phone,'utf16le')),false);assert.equal(ledger.restore(extractCellText(out)).text===phone,true);
 }finally{await engine.dispose()}
});

test('native XLS mechanism: reviewed sheet aliases are exact and invalid sheet actions fail closed',async()=>{
 const phone='13812345678',ledger=new CodeLedger('xls-sheet-alias'),engine=createEngine({ner:false,mode:'alias',ledger});
 try{
  const input=buildXls97Sample([{name:`电话${phone}`,cells:[{row:0,col:0,kind:'labelsst',value:'ordinary'}]}]),prepared=await prepareXlsReview(input,engine,ledger),detection=await engine.detectText(prepared.text);
  await assert.rejects(prepared.render({spans:detection.spans.map(span=>({...span,action:'fullMask'}))}),/reviewed_sheet_name_invalid/);
  const result=await prepared.render({spans:detection.spans.map(span=>({...span,action:'code'}))}),globals=parseBiffGlobals(rootStream(parseCfb(result.bytes).root,'Workbook')!);
  assert.equal(globals.sheets[0]!.name.includes(phone),false);assert.equal(ledger.restore(globals.sheets[0]!.name).text,`电话${phone}`);assert.equal(extractCellText(rootStream(parseCfb(result.bytes).root,'Workbook')!),'ordinary');
 }finally{await engine.dispose()}
});
