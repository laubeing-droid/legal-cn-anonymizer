import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createEngine} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {parseCfb,rootStream,writeCfb} from '../src/writeback/cfb.ts';
import {prepareXlsReview} from '../src/review/xls.ts';

// Mutate an actual Office-generated synthetic workbook; never mock the parser or engine.
const source=process.argv[2];if(!source)throw new Error('synthetic_fixture_path_required');
const cfb=parseCfb(readFileSync(source)),original=Buffer.from(rootStream(cfb.root,'Workbook')!);
const records:{id:number;offset:number;length:number;sheet:number}[]=[];let sheet=-1;
for(let offset=0;offset<original.length;){const id=original.readUInt16LE(offset),length=original.readUInt16LE(offset+2);if(id===0x809&&original.readUInt16LE(offset+6)===0x10)sheet++;records.push({id,offset,length,sheet});offset+=4+length;}
const index=records.find(record=>record.id===0x20b)!,otherDb=records.find(record=>record.id===0xd7&&record.sheet!==index.sheet)!,db=records.find(record=>record.id===0xd7)!;
assert.ok(index&&otherDb&&db,'actual fixture contains multiple indexed sheets');
const draws=records.filter(record=>record.id===0xec),drawing=Buffer.concat(draws.map(record=>original.subarray(record.offset+4,record.offset+4+record.length)));let description=-1;
function walk(start:number,end:number):void{for(let at=start;at<end;){const flags=drawing.readUInt16LE(at),id=drawing.readUInt16LE(at+2),next=at+8+drawing.readUInt32LE(at+4);if((flags&15)===15)walk(at+8,next);else if(id===0xf00b){for(let i=0;i<flags>>>4;i++)if((drawing.readUInt16LE(at+8+i*6)&0x3fff)===0x381)description=at+8+i*6;}at=next;}}
walk(0,drawing.length);assert.ok(description>=0,'actual fixture contains OfficeArt description metadata');
let descriptionOffset=-1,cursor=0;for(const record of draws){if(description>=cursor&&description<cursor+record.length)descriptionOffset=record.offset+4+description-cursor;cursor+=record.length;}assert.ok(descriptionOffset>=0);
const controls=[
 {name:'INDEX cross-sheet DBCell',code:'xls97_index_cross_sheet_target',mutate:(bytes:Buffer)=>bytes.writeUInt32LE(otherDb.offset,index.offset+20)},
 {name:'DBCell non-header row target',code:'xls97_dbcell_row_target_invalid',mutate:(bytes:Buffer)=>bytes.writeUInt32LE(bytes.readUInt32LE(db.offset+4)+1,db.offset+4)},
 {name:'unknown OfficeArt complex hyperlink',code:'xls97_drawing_complex_payload_review_required',mutate:(bytes:Buffer)=>bytes.writeUInt16LE((bytes.readUInt16LE(descriptionOffset)&0xc000)|0x382,descriptionOffset)},
 {name:'truncated OfficeArt complex metadata',code:'xls97_drawing_property_truncated',mutate:(bytes:Buffer)=>bytes.writeUInt32LE(bytes.readUInt32LE(descriptionOffset+2)+10000,descriptionOffset+2)},
];
const ledger=new CodeLedger('xls-native-negative'),engine=createEngine({ner:false,ledger});
try{for(const control of controls){const bytes=Buffer.from(original);control.mutate(bytes);const input=writeCfb({...cfb.root,children:cfb.root.children!.map(node=>node.name==='Workbook'?{...node,data:bytes}:node)});await assert.rejects(prepareXlsReview(input,engine,ledger),{message:control.code});console.log(JSON.stringify({name:control.name,expectedCode:control.code,blocked:true,actualPrimaryNer:false}));}console.log(JSON.stringify({tests:controls.length,pass:controls.length,fail:0,fixture:'actual Office-generated synthetic XLS',productionDeliveryAccepted:false}));}finally{await engine.dispose()}
