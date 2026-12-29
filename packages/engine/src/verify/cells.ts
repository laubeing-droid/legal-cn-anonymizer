// Reopen check: consume the actual result workbook including hidden sheets,
// rich text and formula results. Do not share the detector's locator parser,
// its row/column runs or proposed ranges.
import type ExcelJS from "exceljs";
import { remainingLiterals } from "./literals.ts";

export function verifyCellTerms(book: ExcelJS.Workbook, terms: readonly string[]): void {
  if (!terms.length) return;
  const check = (text: string) => {
    if (remainingLiterals(text, terms)) throw new Error("review_xlsx_required_term_remaining");
  };
  for (const sheet of book.worksheets) {
    const down = new Map<number,{row: number; value: string}>();
    sheet.eachRow((row, rowNo) => {
      let across = "", last = 0;
      row.eachCell((cell,col) => {
        if (col!==last+1) { check(across); across=""; }
        last=col;
        across+=cell.text;
        const prior=down.get(col);
        if (prior && prior.row+1!==rowNo) check(prior.value);
        const value=prior && prior.row+1===rowNo ? prior.value+cell.text : cell.text;
        down.set(col,{row:rowNo,value});
      });
      check(across);
    });
    for (const line of down.values()) check(line.value);
  }
}
