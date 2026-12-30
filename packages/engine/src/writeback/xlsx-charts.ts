// ExcelJS drops charts on save. Put back only the reviewed chart parts,
// their internal relationships and placements. Never copy the source sheet,
// unrelated relationships, drawing labels, external data or extension parts.
import JSZip from "jszip";
import { SaxesParser } from "saxes";

type Edit = (value:string, locator:string) => Promise<string>;
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
const esc = (s:string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
function unsupported(): never { throw Error("xlsx_chart_review_required"); }
function xml(zip:JSZip, name:string) { return zip.file(name)?.async("string") ?? unsupported(); }

const elements = new Set(("chartSpace lang chart title tx rich bodyPr lstStyle p pPr defRPr r rPr t layout plotArea barChart lineChart pieChart doughnutChart barDir grouping ser idx order v cat strRef f strCache ptCount pt val numRef numCache formatCode axId catAx scaling orientation axPos tickLblPos crossAx crosses auto lblAlgn lblOffset valAx majorGridlines numFmt crossBetween legend legendPos plotVisOnly printSettings headerFooter pageMargins pageSetup smooth marker symbol size varyColors firstSliceAng holeSize gapWidth overlap spPr ln prstDash majorTickMark minorTickMark dispBlanksAs delete overlay showLegendKey showVal showCatName showSerName dLbls").split(" "));
const layout = new Set("wsDr twoCellAnchor oneCellAnchor from col colOff row rowOff to graphicFrame nvGraphicFramePr cNvPr cNvGraphicFramePr xfrm off ext graphic graphicData chart clientData".split(" "));
const allowedAttr = /^(?:-?\d{1,8}(?:\.\d{1,8})?|[a-z]{2}-[A-Z]{2}|bar|col|clustered|standard|stacked|percentStacked|minMax|maxMin|nextTo|autoZero|ctr|General|between|[blrt]|none|true|false|oneCell|twoCell|absolute|rId\d{1,6}|preserve|(?:0|#,##0)(?:\.00)?%?)$/;
const namespaces = /^http:\/\/schemas\.openxmlformats\.org\/(?:drawingml\/2006\/(?:chart|main|spreadsheetDrawing)|officeDocument\/2006\/relationships)$/;
async function reviewedXml(raw:string, drawing:boolean, sheets:string[], edit:Edit, label:string, links:Set<string>) {
  const parts:string[] = [], stack:string[] = [];
  const fields:{index:number;text:string;numeric:boolean}[]=[];
  const parser=new SaxesParser({xmlns:true});
  let value="", runs=0;
  parser.on("doctype",unsupported);
  parser.on("processinginstruction",unsupported);
  parser.on("cdata",unsupported);
  parser.on("opentag",tag=>{
    if(value.trim() || !(drawing?layout:elements).has(tag.local) || !namespaces.test(tag.uri) ||
       !/^(?:(?:a|c|xdr):)?\w+$/.test(tag.name))unsupported();
    if(!stack.length && tag.local!==(drawing?"wsDr":"chartSpace"))unsupported();
    if(tag.local==="p")runs=0;
    if(tag.local==="t" && ++runs>1)unsupported(); // split rich labels need joint offsets
    stack.push(tag.local);
    value="";
    parts.push("<"+tag.name);
    for(const attr of Object.values(tag.attributes)){
      const {name}=attr;
      let v=attr.value;
      if(name==="name" && tag.local==="cNvPr")v="Chart";
      else if(name==="macro" && !v)continue;
      else if(/^(?:xmlns(?::(?:a|c|xdr|r))?|uri)$/.test(name)){ if(!namespaces.test(v))unsupported(); }
      else if(name==="val" && ((tag.local==="prstDash" && v==="solid") || (tag.local==="dispBlanksAs" && v==="gap"))) { /* fixed layout values */ }
      else if(!/^(?:r:id|xml:space|val|idx|id|lang|sourceLinked|formatCode|editAs|x|y|cx|cy|b|l|r|t|header|footer|rot|sz|i|u)$/.test(name) || !allowedAttr.test(v))unsupported();
      if(name==="r:id" && (!drawing || !links.delete(v)))unsupported();
      parts.push(" "+name+'="'+esc(v)+'"');
    }
    parts.push(">");
  });
  parser.on("text",s=>{value+=s;});
  parser.on("closetag",tag=>{
    const key=stack.pop();
    if(value.trim()){
      if(drawing){
        if(!/^(?:col|row)(?:Off)?$/.test(key!) || !/^\d{1,9}$/.test(value))unsupported();
      }else if(key==="f"){
        // Local cell references only. The workbook writer separately checks
        // sheet names and refuses sensitive names instead of breaking links.
        const m=/^('(?:[^']|'')+'|[^!'[\]]+)!\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?$/.exec(value);
        if(!m || !sheets.includes(m[1]!.replace(/^'|'$/g,"").replaceAll("''","'")))unsupported();
      }else if(key==="t" || key==="v"){
        const numeric=stack.includes("numCache");
        if(numeric && !/^-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(value))unsupported();
        fields.push({index:parts.length,text:value,numeric});
      }else if(key!=="formatCode" || !allowedAttr.test(value))unsupported();
      parts.push(esc(value));
    }
    parts.push("</"+tag.name+">");
    value="";
  });
  parser.write(raw).close();
  if(links.size)unsupported();
  for(const [i,field] of fields.entries()){
    const result=await edit(field.text,label+" 第 "+(i+1)+" 项");
    if(field.numeric && result!==field.text)unsupported();
    parts[field.index]=esc(result);
  }
  return parts.join("");
}

function targets(raw:string, type:string) {
  const result=new Map<string,string>();
  const parser=new SaxesParser();
  parser.on("doctype",unsupported);
  parser.on("opentag",t=>{
    if(t.name==="Relationships")return;
    if(t.name!=="Relationship")unsupported();
    const {Id,Type,Target,TargetMode}=t.attributes;
    if(Type!==rel+type) {
      if(type==="chart" || Type?.endsWith("/"+type)) unsupported();
      return;
    }
    if(!Id || !/^rId\d+$/.test(Id) || result.has(Id) || TargetMode || !Target)unsupported();
    result.set(Id,Target);
  });
  parser.write(raw).close();
  return result;
}

function sheetDrawing(raw:string, id:string) {
  const parser=new SaxesParser({xmlns:true});
  let found=false;
  parser.on("doctype",unsupported);
  parser.on("opentag",tag=>{
    if(tag.local!=="drawing")return;
    const attr=tag.attributes["r:id"];
    if(found || tag.uri!=="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
       attr?.uri!==rel.slice(0,-1) || attr.value!==id)unsupported();
    found=true;
  });
  parser.write(raw).close();
  return found;
}

export async function addReviewedCharts(source:JSZip, bytes:Uint8Array, sheets:string[], edit:Edit) {
  const zip=await JSZip.loadAsync(bytes);
  let content=await xml(zip,"[Content_Types].xml");
  const additions=new Map<string,string>();
  const add=(name:string, data:string, kind?:string)=>{
    if(zip.file(name)||additions.has(name))unsupported();
    additions.set(name,data);
    zip.file(name,data);
    if(kind)content=content.replace("</Types>",'<Override PartName="/'+name+'" ContentType="application/vnd.openxmlformats-officedocument.'+kind+'+xml"/></Types>');
  };
  for(let i=1;i<=sheets.length;i++){
    const sheet="xl/worksheets/sheet"+i+".xml";
    const part="xl/worksheets/_rels/sheet"+i+".xml.rels";
    if(!source.file(part))continue;
    const drawings=targets(await xml(source,part),"drawing");
    if(!drawings.size)continue;
    if(drawings.size!==1)unsupported();
    const [[key,target]]=Array.from(drawings) as [[string,string]];
    const m=/^(?:\.\.|\/xl)\/drawings\/(drawing\d+\.xml)$/.exec(target);
    if(!m || !sheetDrawing(await xml(source,sheet),key))unsupported();
    const drawing="xl/drawings/"+m[1], links="xl/drawings/_rels/"+m[1]+".rels";
    const charts=targets(await xml(source,links),"chart");
    if(!charts.size)unsupported();
    let relations='<Relationships xmlns="'+rels+'">';
    for(const [id,path] of charts){
      const chart=/^(?:\.\.|\/xl)\/charts\/(chart\d+\.xml)$/.exec(path);
      if(!chart)unsupported();
      const name="xl/charts/"+chart[1];
      const text=await reviewedXml(await xml(source,name),false,sheets,edit,
        "工作表 "+i+" 图表 "+name.match(/\d+/)![0],new Set());
      add(name,text,"drawingml.chart");
      relations+='<Relationship Id="'+id+'" Type="'+rel+'chart" Target="'+path+'"/>';
    }
    add(links,relations+"</Relationships>");
    add(drawing,await reviewedXml(await xml(source,drawing),true,sheets,edit,"",new Set(charts.keys())),"drawing");
    const body=await xml(zip,sheet);
    const linksOut=zip.file(part)?await xml(zip,part):'<Relationships xmlns="'+rels+'"></Relationships>';
    if(!linksOut.includes("</Relationships>") || !body.includes("</worksheet>") || body.includes("<drawing "))unsupported();
    const rid="rIdChart"+i;
    if(linksOut.includes(rid))unsupported();
    zip.file(part,linksOut.replace("</Relationships>",'<Relationship Id="'+rid+'" Type="'+rel+'drawing" Target="'+target+'"/></Relationships>'));
    const pos=body.search(/<(?:legacyDrawing|picture|tableParts|extLst)\b|<\/worksheet>/);
    zip.file(sheet,body.slice(0,pos)+'<drawing r:id="'+rid+'"/>'+body.slice(pos));
  }
  if(!additions.size)unsupported();
  for(const name of Object.keys(source.files)){
    if(!source.files[name]?.dir && /^xl\/(?:charts\/|drawings\/(?!.*\.vml$))/.test(name) && !additions.has(name))unsupported();
  }
  zip.file("[Content_Types].xml",content);
  const output=await zip.generateAsync({type:"uint8array"});
  const checked=await JSZip.loadAsync(output,{checkCRC32:true});
  for(const [name,expected] of additions)if(await xml(checked,name)!==expected)unsupported();
  return output;
}
