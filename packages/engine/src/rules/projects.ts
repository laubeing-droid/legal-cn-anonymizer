// Explicitly named projects and operation codenames are review proposals.
// Do not classify bare capitalized words or a generic reference to a project.
// Never let a value cross a cell, newline, date, amount or following clause.
import type { RuleSpan } from "./engine.ts";

const patterns = [
  /(?:项目代号|项目名称|工程名称|项目简称|项目名为|项目称为|行动代号|计划代号)[ ]*[：:]?[ ]*[“「《"]?([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9-]{1,23})(?=[”」》"，。；、,;）)\s]|$)/dgu,
  /(?:名为|命名为|叫作?|称为)[ ]*[“「《"]?([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9-]{1,20})[”」》"]?[ ]*的(?:建设|开发|投资|工程)?项目/dgu,
  /(?:^|[；。\n，：、]|参与|投资|承建|负责|开发|涉案)((?!(?:原告|被告|本公司|我方|双方|甲方|乙方|投资|参与|开发|负责|承建|涉案))[\p{Script=Han}]{2,12}(?:第?[一二三四五六七八九十0-9]+期))(?=项目|工程)/dgu,
  /(?:讨论|洽谈|启动|推进|谈及|谈了|实施|代号为)[“「《"]?([\p{Script=Han}]{2,6}(?:计划|行动))(?=[”」》"，。；、,;）)\s]|$)/dgu,
  /\b((?:Project|Operation)[ ]+[A-Z][A-Za-z0-9-]{2,23})\b/dgu,
  /\b(?:operation|codenamed|codename|code-named|[Pp]roject[ ]+named)[ ]+["“]?([A-Z][A-Za-z0-9-]{2,23})\b/dgu,
  /\b([A-Z][A-Za-z0-9-]{2,23})(?=[ ]+(?:initiative|project|programme|operation)\b)/dgu,
];

export function namedProjects(text: string): RuleSpan[] {
  const hits: RuleSpan[] = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const name = match[1]!;
      if (
        /(?:本项目|项目经理|项目负责人|金额|价款|[元年月日]|付款|还款计划|工作计划|进度计划|年度计划|执行计划|未定|不详|待定|未知|同上|见附件|为准|如下|变更|规定|申请人|被告|原告|法院|公司|签订|按照|应当|不得)/u.test(
          name,
        )
      )
        continue;
      if (
        /^(?:(?:Project|Operation) )?(?:The|This|Our|New|His|Her|Their|Each|Name|Code|Manager|Plan|Agreement|Budget|Status|Date|Contract|Number|Office|Description|Cost|Team|Schedule|Management|Director|Address|Party|Owner|Site|Report|Details|Lead)$/i.test(
          name,
        )
      )
        continue;
      const [start, end] = match.indices![1]!;
      hits.push({
        start,
        end,
        type: "project",
        codeLabel: "项目",
        track: "replace",
        ruleId: "context.project",
        provenance: "rule",
      });
    }
  }
  return hits;
}
