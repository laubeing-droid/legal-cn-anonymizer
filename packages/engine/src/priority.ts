import type { Track } from './modes.ts';

export type PrioritySignal='structured-rule'|'keep-rule'|'semantic-rule'|'model-confident'|'model-hesitant'|'review-candidate';
export interface PrioritySpan {
  start:number;end:number;type:string;track:Track;codeLabel:string;
  provenance:'ruleOverride'|'modelConfirmed'|'defaultMasked'|'checksumCandidate';
  signal:PrioritySignal;ruleId?:string;reason?:string;score?:number;entropy?:number;
}
export interface PriorityResult extends PrioritySpan {
  sourceSpans:Array<{start:number;end:number;type:string;ruleId?:string}>;
  reviewRequired:boolean;
}
export interface EntropyCalibration {
  schema:'ner-entropy-calibration-v1';modelSha256:string;rulesSha256:string;
  /** True only after independent held-out precision checks; availability is insufficient. */
  qualified:boolean;
  thresholds:Record<string,{maxEntropy:number;heldoutConfirmed:number;heldoutErrors:number;precisionLower95:number}>;
}

/** Entropy is a ranking statistic, not a probability of entity correctness. */
export function calibratedTier(type:string,entropy:number|undefined,calibration:EntropyCalibration|undefined,identity:{modelSha256:string;rulesSha256:string}):'modelConfirmed'|'defaultMasked'{
  if(!/^[a-f0-9]{64}$/i.test(identity.modelSha256)||!/^[a-f0-9]{64}$/i.test(identity.rulesSha256))return'defaultMasked';
  if(calibration?.schema!=="ner-entropy-calibration-v1"||calibration.qualified!==true||calibration.modelSha256!==identity.modelSha256||calibration.rulesSha256!==identity.rulesSha256)return'defaultMasked';
  const row=calibration.thresholds?.[type];
  if(!row||!Number.isSafeInteger(row.heldoutConfirmed)||row.heldoutConfirmed<299||row.heldoutErrors!==0||!(row.precisionLower95>=.99&&row.precisionLower95<=1)||!(row.maxEntropy>0&&row.maxEntropy<=1))return'defaultMasked';
  return entropy!==undefined&&Number.isFinite(entropy)&&entropy>=0&&entropy<row.maxEntropy?'modelConfirmed':'defaultMasked';
}

// Complete identifier fields are protected as units. Contextual person/org/address rules are semantic.
const SEMANTIC=new Set(['name','project','address_label','org_suffix','org_rep','gender','age','ethnicity','nationality','religion']);
export function ruleSignal(rule:{type:string;track:Track;reason?:string}):PrioritySignal{
  if(rule.reason==='contact_number_uncertain'||rule.reason==='id_checksum_mismatch'||rule.reason==='birth_date_invalid_calendar')return'review-candidate';
  if(rule.track==='keep')return'keep-rule';
  return SEMANTIC.has(rule.type)||rule.type.startsWith('org_')?'semantic-rule':'structured-rule';
}

const rank:Record<PrioritySignal,number>={'structured-rule':0,'keep-rule':1,'model-confident':2,'semantic-rule':3,'model-hesitant':4,'review-candidate':5};

/** Partition only disputed coverage; merge adjacent slices from the same real source. */
export function arbitratePrioritySpans(input:readonly PrioritySpan[],strictReview=false):PriorityResult[]{
  // A generic date fact cannot turn an explicitly invalid birthday into a KEEP decision.
  const invalidBirthdays=input.filter(s=>s.reason==='birth_date_invalid_calendar');
  input=input.filter(s=>!(s.type==='date'&&s.signal==='keep-rule'&&invalidBirthdays.some(c=>c.start<s.end&&s.start<c.end)));
  const reference=(span:PrioritySpan)=>({start:span.start,end:span.end,type:span.type,...(span.ruleId?{ruleId:span.ruleId}:{})});
  type Candidate=PrioritySpan&{sources:PriorityResult['sourceSpans'];mustReview:boolean;key:number};
  const structured=input.filter(s=>s.signal==='structured-rule').sort((a,b)=>a.start-b.start||b.end-a.end);
  const locks:Candidate[]=[];
  for(const span of structured){
    const prev=locks.at(-1);
    // An explicit ID label binds the entire suspect number, including
    // fragments which accidentally match a phone. Never auto-confirm it.
    const review = span.ruleId === "context.id.document";
    if(prev&&span.start<prev.end){
      // Nested fields stay inside one complete outer field. Crossing fields need review of classification.
      const crossing=span.end>prev.end;
      prev.end=Math.max(prev.end,span.end);prev.sources.push(reference(span));prev.mustReview||=crossing||review;
    }else locks.push({...span,sources:[reference(span)],mustReview:review,key:locks.length});
  }
  const candidates:Candidate[]=[...locks,...input.filter(s=>s.signal!=='structured-rule').map((s,i)=>({...s,sources:[reference(s)],mustReview:strictReview&&s.signal==='model-hesitant'||s.signal==='review-candidate'||s.ruleId?.startsWith("context.")===true,key:locks.length+i}))];
  const cuts=[...new Set(candidates.flatMap(s=>[s.start,s.end]))].sort((a,b)=>a-b);
  const result:Array<PriorityResult&{key:number}>=[];
  // At a cut only the currently open intervals can compete. Sorting once
  // avoids rescanning every cell of a large workbook at each boundary.
  candidates.sort((a,b)=>a.start-b.start);
  const active=new Set<Candidate>();
  let next=0;
  const compare=(a:Candidate,b:Candidate)=>rank[a.signal]-rank[b.signal]||(b.end-b.start)-(a.end-a.start)||a.key-b.key;
  for(let i=0;i<cuts.length-1;i++){
    const start=cuts[i],end=cuts[i+1];
    while(next<candidates.length&&candidates[next]!.start<=start)active.add(candidates[next++]!);
    let winner: Candidate | undefined;
    for(const span of active){
      if(span.end<=start){active.delete(span);continue;}
      if(!winner||compare(span,winner)<0)winner=span;
    }
    if(!winner)continue;
    const prev=result.at(-1);
    if(prev&&prev.key===winner.key&&prev.end===start){prev.end=end;continue;}
    const {sources,mustReview,key,...span}=winner;
    result.push({...span,start,end,sourceSpans:sources,reviewRequired:mustReview,key});
  }
  return result.map(({key,...span})=>span);
}
