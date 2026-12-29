// Only explicitly supplied terms may span cells. NER and ordinary rules stay
// local to a single field. Apply after representative-cell detections have
// been expanded, otherwise a repeated cell can have the wrong neighbours.
import type { DetectedSpan, RenderPlanSpan } from "../engine.ts";
import { pieces } from "../writeback/gaps.ts";
import { findProtectedLiterals } from "./literals.ts";

interface Range { start: number; end: number }
interface Part extends Range { cells?: readonly Range[] }
interface Cell { sheet: string; row: number; column: number; start: number; text: string }

export function crossCellTerms(
  fragments: readonly { heading: string; start: number; text: string }[],
  terms: readonly string[],
): Part[] {
  if (!terms.length) return [];
  const cells: Cell[] = [];
  for (const fragment of fragments) {
    const match = /^\n\n【工作表 ([0-9]+)!([A-Z]+)([0-9]+)(?: 公式缓存)?】\n$/.exec(fragment.heading);
    if (!match || !fragment.text) continue;
    let column = 0;
    for (const c of match[2]!) column = column * 26 + c.charCodeAt(0) - 64;
    cells.push({ sheet:match[1]!, row:Number(match[3]), column, start:fragment.start, text:fragment.text });
  }
  const ranges: Part[] = [];
  for (const direction of ["row", "column"] as const) {
    const fixed = direction === "row" ? "column" : "row";
    cells.sort((a,b) => Number(a.sheet)-Number(b.sheet) || a[fixed]-b[fixed] || a[direction]-b[direction]);
    for (let i = 0; i < cells.length;) {
      let j = i + 1;
      const first = cells[i]!;
      while (j < cells.length && cells[j]!.sheet===first.sheet && cells[j]![fixed]===first[fixed]
        && cells[j]![direction] === first[direction]+j-i) j++;
      const line = cells.slice(i, j);
      i = j;
      if (line.length < 2) continue;
      let text = "";
      const offsets = line.map(cell => {
        if (text) text += "\t";
        const start = text.length;
        text += cell.text;
        return start;
      });
      let cellIndex = 0;
      for (const hit of findProtectedLiterals(text, terms)) {
        while (cellIndex + 1 < line.length && offsets[cellIndex+1]! <= hit.start) cellIndex++;
        if (hit.end <= offsets[cellIndex]! + line[cellIndex]!.text.length) continue;
        const fields: Range[] = [];
        for (let k=cellIndex; k<line.length && offsets[k]!<hit.end; k++) {
          const cell = line[k]!;
          const start = cell.start + Math.max(0, hit.start-offsets[k]!);
          const end = cell.start + Math.min(cell.text.length, hit.end-offsets[k]!);
          const value=cell.text.slice(start-cell.start,end-cell.start);
          for (const piece of pieces(value)) fields.push({start:start+piece.start,end:start+piece.end});
        }
        for (const field of fields) ranges.push({...field,cells:fields});
      }
    }
  }
  const merged: Part[] = [];
  for (const range of ranges.sort((a,b) => a.start-b.start)) {
    const last = merged.at(-1);
    if (last && last.end>range.start) { last.end = Math.max(last.end,range.end); delete last.cells; }
    else merged.push(range);
  }
  return merged;
}

// Preserve a stronger pre-existing hit and fill any uncovered edges. Never
// split an existing identifier, or write into an artificial locator heading.
function uncovered(required: readonly Range[], covered: readonly Range[]): Range[] {
  const gaps: Range[] = [];
  let i=0;
  for (const {start,end} of required) {
    while (i<covered.length && covered[i]!.end<=start) i++;
    let cursor=start;
    for (let j=i; j<covered.length && covered[j]!.start<end; j++) {
      const hit=covered[j]!;
      if (hit.start>cursor) gaps.push({start:cursor,end:hit.start});
      cursor=Math.max(cursor,hit.end);
    }
    if (cursor<end) gaps.push({start:cursor,end});
  }
  return gaps;
}

export function includeCellTerms(spans: DetectedSpan[], required: readonly Part[]): DetectedSpan[] {
  if (!required.length) return spans;
  const missing = uncovered(required,spans);
  const ends = new Map(missing.map(m => [m.start,m.end]));
  const frames = new Map<number,DetectedSpan["frame"]>();
  for (const {cells,start} of required) {
    if (!cells || cells.length<2 || cells[0]!.start!==start || !cells.every(c => ends.get(c.start)===c.end)) continue;
    const first = cells[0]!.start;
    const length = cells.at(-1)!.end-first;
    cells.forEach((c,part) => frames.set(c.start,{offset:c.start-first,length,part,cells}));
  }
  const additional = missing.map(({start,end}): DetectedSpan => ({
    start,end,type:"custom",track:"mask",provenance:"ruleOverride",ruleId:"blacklist.cell",
    reviewRequired:true,role:null,codeLabel:"跨格指定词",frame:frames.get(start),
  }));
  return spans.concat(additional).sort((a,b) => a.start-b.start);
}

export function unprotectedCellTerms(required: readonly Range[], plan: readonly RenderPlanSpan[]): Range[] {
  if (!required.length) return [];
  return uncovered(required,plan.filter(s => s.action === "code" || s.action === "fullMask" || s.action === "erase"));
}
