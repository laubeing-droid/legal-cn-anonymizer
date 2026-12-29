// Column locations come only from the native XLSX parser's heading offsets.
// Never scan user-provided text for a string that resembles a locator.
export interface PhoneColumn {
  sheet:number;
  title:string;
  column:string;
  first:number;
  last:number;
  cells:{row:number;start:number;end:number}[];
}

export function phoneColumns(text:string,headings:readonly {start:number;end:number}[]):PhoneColumn[]{
  const sheets=new Map<number,string>(),columns=new Map<string,PhoneColumn>();
  const extra=new Set<string>();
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
    // Linked or commented cells can carry a second, conflicting value.
    // The native parser lists these extra fields before visible cell text.
    if(extra.has(cell[1]+'!'+cell[2]+cell[3]))continue;
    const sheet=Number(cell[1]),column=cell[2]!,row=Number(cell[3]),key=sheet+'!'+column;
    const item=columns.get(key)??{sheet,column,title:sheets.get(sheet)??'',first:Infinity,last:0,cells:[]};
    item.cells.push({row,start:heading.end,end});
    if(end-heading.end===11&&/^1[3-9]\d{9}$/.test(text.slice(heading.end,end))){
      item.first=Math.min(item.first,row);item.last=Math.max(item.last,row);
    }
    columns.set(key,item);
  }
  return [...columns.values()].filter(c=>c.title&&c.first<c.last);
}
