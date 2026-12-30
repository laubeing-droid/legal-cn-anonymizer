// Column locations come only from the native XLSX parser's heading offsets.
// Never scan user-provided text for a string that resembles a locator.
import {birthDateValid} from '../rules/canon.ts';

export interface ReviewColumn {
  sheet:number;
  title:string;
  column:string;
  type:'phone'|'date'|'money';
  header?:string;
  first:number;
  last:number;
  cells:{row:number;start:number;end:number;risk?:boolean}[];
}

// An unlabeled date, a serial number or a birth date is never sufficient.
// Require an explicit business header and ordinary Chinese calendar/currency
// notation in addition to the engine's own unambiguous keep decision.
const dateHeader=/^(?:签订|签约|订立|履行|交付|开庭|立案|审理|裁判|判决|裁定|执行|生效|到期|送达|付款|支付|收款|转账|还款|借款|法律事件)日期$/;
const moneyHeader=/^(?:合同|交易|支付|付款|还款|借款|收款|涉案|欠款|诉请)?金额(?:[（(]元[）)])?$/;
const riskContext=/出生|生于|生日|生辰|生年月|身份证|证件|户籍|护照|银行卡|卡号|账号|账户号码|birth|dob/iu;

export function fitsColumn(type:ReviewColumn['type'],value:string){
  if(type==='phone')return /^1[3-9]\d{9}$/.test(value);
  if(type==='date')return /^(?:19|20)\d\d年\d{1,2}月\d{1,2}日$/.test(value)&&birthDateValid(value);
  return /^(?:人民币|￥|¥)?(?:0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:[,，]\d{3}){1,2})(?:\.\d{1,2})?元(?:整)?$/.test(value);
}

export function reviewColumns(text:string,headings:readonly {start:number;end:number}[]):ReviewColumn[]{
  const sheets=new Map<number,string>(),columns=new Map<string,ReviewColumn>();
  const extra=new Set<string>(),riskRows=new Set<string>(),riskColumns=new Set<string>();
  for(const [i,heading] of headings.entries()){
    const label=text.slice(heading.start,heading.end);
    const end=headings[i+1]?.start??text.length;
    const name=/^\n\n【工作表 (\d+) 名称】\n$/.exec(label);
    if(name){sheets.set(Number(name[1]),text.slice(heading.end,end));continue;}
    const cell=/^\n\n【工作表 (\d+)!([A-Z]{1,3})(\d+)】\n$/.exec(label);
    if(!cell){
      const field=/^\n\n【工作表 (\d+![A-Z]{1,3}\d+) /.exec(label);
      if(field)extra.add(field[1]!);
      continue;
    }
    const sheet=Number(cell[1]),column=cell[2]!,row=Number(cell[3]),key=sheet+'!'+column;
    const value=text.slice(heading.end,end);
    const compact=value.replace(/[\s\u200b]/g,'');
    if(/[0-9０-９]{14,}[0-9０-９Xx]/u.test(compact))riskRows.add(sheet+'!'+row);
    if(riskContext.test(compact)){
      riskRows.add(sheet+'!'+row);
      riskColumns.add(key);
    }
    // Linked or commented cells can carry a second, conflicting value.
    // The native parser lists these extra fields before visible cell text.
    if(extra.has(key+row))continue;
    const type=row===1&&dateHeader.test(value)?'date':row===1&&moneyHeader.test(value)?'money':'phone';
    const item:ReviewColumn=columns.get(key)??{sheet,column,title:sheets.get(sheet)??'',type,
      ...(type==='phone'?{}:{header:value}),first:Infinity,last:0,cells:[]};
    item.cells.push({row,start:heading.end,end});
    if(fitsColumn(item.type,value)){
      item.first=Math.min(item.first,row);item.last=Math.max(item.last,row);
    }
    columns.set(key,item);
  }
  return [...columns.values()].filter(c=>{
    if(!c.title||c.first>=c.last||riskColumns.has(c.sheet+'!'+c.column))return false;
    if(c.type!=='phone'&&riskContext.test(c.title))return false;
    for(const cell of c.cells)if(riskRows.has(c.sheet+'!'+cell.row))cell.risk=true;
    return true;
  });
}
