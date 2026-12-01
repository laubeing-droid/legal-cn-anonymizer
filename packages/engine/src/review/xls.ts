import type {Engine,RenderPlan} from '../engine.ts';
import type {CodeLedger} from '../ledger/ledger.ts';
import {scrubXls97Buffer} from '../writeback/xls97.ts';

/** Native BIFF occurrences: two cells sharing an SST entry have separate review ranges. */
export async function prepareXlsReview(input:Uint8Array,engine:Engine,ledger:CodeLedger){
 const fragments:{value:string;locator:string;start:number;end:number}[]=[];let text='';
 const collect=await scrubXls97Buffer(input,{scrubText:async(value,context)=>{
  const locator=context?.locator??`工作簿内容 ${fragments.length+1}`;
  text+=`\n\n【${locator}】\n`;const start=text.length;text+=value;fragments.push({value,locator,start,end:text.length});
  return{text:value,ledger,receipt:{spans:[],mode:engine.mode}};
 }},{ledger,occurrenceReview:true});
 if(!collect.writeback.structurePreserved||!fragments.some(fragment=>fragment.value.trim()))throw new Error('xls97_review_text_layer_unavailable');
 return{text,async render(plan:RenderPlan){
  for(const span of plan.spans)if(!fragments.some(fragment=>span.start>=fragment.start&&span.end<=fragment.end))throw new Error('xls97_review_cross_occurrence_span');
  let index=0;
  const result=await scrubXls97Buffer(input,{scrubText:async(value,context)=>{
   const fragment=fragments[index++],locator=context?.locator??`工作簿内容 ${index}`;
   if(!fragment||fragment.value!==value||fragment.locator!==locator)throw new Error('xls97_review_occurrence_drift');
   // Dropped cross-cell proposals keep only their intersection with actual
   // data. Locator headings are not workbook content; active spans stay whole.
   const local:RenderPlan={...plan,spans:plan.spans.filter(span=>span.start>=fragment.start&&span.end<=fragment.end).map(span=>({...span,start:span.start-fragment.start,end:span.end-fragment.start})),exemptions:(plan.exemptions??[]).filter(span=>span.start<fragment.end&&span.end>fragment.start).map(span=>({start:Math.max(span.start,fragment.start)-fragment.start,end:Math.min(span.end,fragment.end)-fragment.start}))};
   const rendered=await engine.scrubText(value,{plan:local,ledger});
   if(rendered.receipt.verify.status!=='pass')throw new Error('xls97_review_occurrence_verification_failed');
   return rendered;
  }},{ledger,occurrenceReview:true});
  if(index!==fragments.length||!result.writeback.structurePreserved||result.writeback.residualHits)throw new Error('xls97_review_writeback_failed');
  return{bytes:result.xls,writeback:{...result.writeback,sheetNames:[]}};
 }};
}
