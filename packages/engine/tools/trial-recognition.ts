// Cloud field trial, Node 26. Synthetic only. Run the same script against
// both checkouts with identical affinity. Never emit originals or aliases.
import {createHash} from "node:crypto";
import {createEngine, assessDelivery} from "../src/engine.ts";
import {CodeLedger} from "../src/ledger/ledger.ts";
import {compileCustomRules,emptyRulesStore} from "../src/rules/custom.ts";

const sha = "22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f";
const engine = createEngine({ledger:new CodeLedger("synthetic-revision")});
const rows=[];
try {
  const clauses=Array.from({length:36},(_,i) => "第"+ (i+10) +"条：原告张三与被告李四约定于2026年8月20日付款"+ (1560+i) +"元。");
  const original=clauses.join("");
  clauses[10]=clauses[10]!.replace("1570","2570");
  const revision=clauses.join("");
  const scenarios = [
    ["cold-question","请帮我核对这段合同的付款期限。"],
    ["first",original],["unchanged",original],["edited",revision],
    ["reopened",revision],["previous",original],
  ] as const;
  for (const [stage,text] of scenarios) {
    const cpu=process.cpuUsage(),start=performance.now();
    const {receipt:r,text:copy}=await engine.scrubText(text);
    const ms=performance.now()-start,usage=process.cpuUsage(cpu);
    if (!r.ner.available || r.nerMeta?.modelSha256!==sha) throw Error("missing_pinned_model");
    const {pass1,pass2}=r.nerMeta;
    rows.push({stage,chars:text.length,ms:Math.round(ms*10)/10,cpuMs:(usage.user+usage.system)/1000,
      inferenceBatches:pass1.batches+(pass2?.batches??0),
      reusedBatches:("reusedBatches" in r.nerMeta?r.nerMeta.reusedBatches:0)??0,
      peakMiB:Math.round(process.resourceUsage().maxRSS/1024),
      spans:r.spans.length,verify:r.verify.status,decision:assessDelivery(r).status,
      // Synthetic only, comparing output + decisions and real model scores.
      consistency:createHash("sha256").update(JSON.stringify([copy,r.spans,r.verify])).digest("hex")});
  }
} finally {await engine.dispose();}

const terms = ["维度智能","霁川印务","长沐设备","秦弘远"];
const known = createEngine({ledger:new CodeLedger("synthetic-known"),customRules:
  compileCustomRules({...emptyRulesStore(),blacklist:terms})});
const quality={required:0,complete:0,partial:0,miss:0,unintendedEdits:0,blocked:0,unresolved:0,ready:0,restored:0};
try {
  // Mark the expected [start, end) independently from the detector.
  for (const [pre,value,post] of [
    ["改成给","维度智能","的函。"],["按时间顺序列成表格，抬头写","维度 智能","。"],
    ["被申请人","霁川\n印务","，于2024年10月21日付款650元。"],
    ["收货方","长沐　设备","，尾款6800元。"],["送达","秦\u200b弘远","，收讫。"],
    ["抬头写","维度\f智能","，付款日为2026年1月12日。"],
    ["收款人为","秦\t弘远","，已收人民币5,118.92元。"],
    ["送达","秦\r\n弘远","。"],
  ] as const) {
    const input=pre+value+post;
    const {receipt:r,text,ledger}=await known.scrubText(input);
    if(!r.ner.available || r.nerMeta?.modelSha256!==sha) throw Error("missing_pinned_model");
    const verdict=assessDelivery(r);
    if(verdict.status==="ready") quality.ready++;
    else if(verdict.status==="blocked") quality.blocked++;
    else quality.unresolved++;
    quality.required++;
    let total=0,hits=0;
    for(let i=0;i<input.length;i++) {
      if(!/\p{L}/u.test(input[i]!) && !/\p{N}/u.test(input[i]!)) continue;
      const mask=r.spans.some(s=>s.start<=i && s.end>i && ["code","fullMask","erase"].includes(s.action));
      if(i>=pre.length && i<pre.length+value.length) {total++; if(mask) hits++;}
      else if(mask) quality.unintendedEdits++;
    }
    if(hits===total) quality.complete++;
    else if(hits>0) quality.partial++;
    else quality.miss++;
    if(hits===total && ledger.restore(text).text===input) quality.restored++;
  }
} finally {await known.dispose();}
console.log(JSON.stringify({node:process.version,sha,rows,quality},null,2));
