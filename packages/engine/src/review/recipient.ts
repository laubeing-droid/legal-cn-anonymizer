// Read the actual delivery package, independently of the native writer's
// fragment list. The SAX reader also sees entity references, CDATA and values
// stored outside text runs. Never include a file name or a value in errors.
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';
import { remainingLiterals } from '../verify/literals.ts';

export async function verifyPackageTerms(zip:JSZip,terms:readonly string[]) {
  if(!terms.length)return;
  const check=(text:string)=>{
    if(remainingLiterals(text,terms))throw Error('review_package_required_term_remaining');
  };
  const checkEncoded=(text:string)=>{
    check(text);
    if(/%[\da-f]{2}/i.test(text)){
      let decoded:string;
      try{decoded=decodeURIComponent(text);}catch{return;}
      check(decoded);
    }
  };
  check((zip as JSZip & {comment?:string}).comment??'');
  for(const entry of Object.values(zip.files)){
    if(entry.dir)continue;
    check(entry.comment??'');
    checkEncoded(entry.name);
    if(!/\.(xml|vml|rels)$/i.test(entry.name))continue;
    const xml=await entry.async('string');
    const reader=new SaxesParser();
    const sheet=/^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name);
    const text:string[]=[];
    let cellType='',node='';
    reader.on('opentag',tag=>{
      node=tag.name.split(':').at(-1)!;
      if(sheet&&node==='c')cellType=tag.attributes.t??'';
      for(const [key,value] of Object.entries(tag.attributes)){
        // Exclude presentation metrics, namespace URIs and internal IDs.
        if(/(?:^|:)(?:val|value|name|descr|author|initials|title|tooltip|Target|instr|string|prompt|promptTitle|error|errorTitle|text|alt|label)$/i.test(key))
          checkEncoded(value);
      }
    });
    reader.on('text',s=>{
      // <v> on a shared-string cell holds an index. Cell text and
      // adjacent occurrences are separately checked on reopened Excel.
      if(sheet&&node==='v'&&cellType==='s')return;
      if(/^\s*$/.test(s))return;
      text.push(s);
    });
    reader.on('cdata',s=>text.push(s));
    reader.on('comment',check);
    reader.on('error',()=>{throw Error('review_package_unreadable_xml');});
    reader.write(xml).close();
    check(text.join(''));
  }
}

/** Only worksheet pictures that can be reviewed and written at the same
 * anchors are eligible. Unsupported vector objects are never silently lost.
 * A drawing's relationship id and original media bytes must survive the
 * Excel round trip until the reviewed raster takes their place. */
export async function sheetImageLayout(zip:JSZip):Promise<string> {
  const parts=Object.keys(zip.files).filter(name=>/^xl\/drawings\/drawing\d+\.xml$/i.test(name)).sort();
  if(!parts.length)throw Error('xlsx_payload_visual_review_required');
  const placement:string[]=[];
  for(const part of parts){
    const parent=part.slice(0,part.lastIndexOf('/')+1);
    const rels=zip.file(parent+'_rels/'+part.slice(parent.length)+'.rels');
    if(!rels)throw Error('xlsx_payload_visual_review_required');
    const targets=new Map<string,string>();
    const links=new SaxesParser();
    links.on('opentag',tag=>{
      if(!/(^|:)Relationship$/.test(tag.name))return;
      const {Id,Target,Type,TargetMode}=tag.attributes;
      if(!Id||!Target||!Type?.endsWith('/image')||TargetMode==='External'||!/^\.\.\/media\/image\d+\.(png|jpe?g)$/i.test(Target))
        throw Error('xlsx_payload_visual_review_required');
      targets.set(Id,Target);
    });
    links.write(await rels.async('string')).close();
    const drawing=new SaxesParser();
    placement.push(part);
    let coordinates=false,anchors=0,images=0;
    drawing.on('opentag',tag=>{
      const key=tag.name.split(':').at(-1)!;
      if(['sp','cxnSp','grpSp','graphicFrame','absoluteAnchor','srcRect','tile','oleObject'].includes(key))
        throw Error('xlsx_payload_visual_review_required');
      if(key==='oneCellAnchor'||key==='twoCellAnchor'){
        anchors++;
        placement.push(key,tag.attributes.editAs??'');
      }
      if(key==='xfrm'&&(tag.attributes.rot||tag.attributes.flipV||tag.attributes.flipH))
        throw Error('xlsx_payload_visual_review_required');
      if(key==='off')placement.push(tag.attributes.x??'',tag.attributes.y??'');
      if(key==='ext'&&tag.attributes.cx)placement.push(tag.attributes.cx,tag.attributes.cy??'');
      if(key==='blip'){
        const target=targets.get(tag.attributes['r:embed']??'');
        if(!target)throw Error('xlsx_payload_visual_review_required');
        images++;
        placement.push(target);
      }
      coordinates=['col','colOff','row','rowOff'].includes(key);
    });
    drawing.on('text',value=>{if(coordinates&&value.trim())placement.push(value.trim());});
    drawing.on('closetag',()=>{coordinates=false;});
    drawing.write(await zip.file(part)!.async('string')).close();
    if(!images||anchors!==images)throw Error('xlsx_payload_visual_review_required');
  }
  return JSON.stringify(placement);
}
