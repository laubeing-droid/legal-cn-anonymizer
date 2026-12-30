import {readFileSync} from 'node:fs';
import {parseCfb,rootStream} from '../src/writeback/cfb.ts';
/** Independent address check against MS-XLS 2.4.144/2.4.78; no cell values are logged. */
export function checkXlsIndexes(input:Uint8Array){
 const source=rootStream(parseCfb(input).root,'Workbook','Book');if(!source)throw new Error('workbook_stream_missing');const bytes=Buffer.from(source);
 const records:{id:number;offset:number;body:Buffer;sheet:number}[]=[];let sheet=-1;
 for(let at=0;at<bytes.length;){const id=bytes.readUInt16LE(at),length=bytes.readUInt16LE(at+2);if(at+4+length>bytes.length)throw new Error('record_truncated');const body=bytes.subarray(at+4,at+4+length);if(id===0x809&&body.readUInt16LE(2)===0x10)sheet++;records.push({id,offset:at,body,sheet});at+=4+length;}
 const positions=new Map(records.map(record=>[record.offset,record])),cellIds=new Set([0xfd,0x204,6,0x203,0x27e,0xbd,0x201,0x205,0xbe,0xd6]);
 let indexes=0,ibXFUnresolved=0,indexDbInvalid=0,dbCells=0,dbRowInvalid=0,cellPointersInvalid=0,rowCoordinateMismatch=0;
 const coordinates:string[]=[];
 for(const record of records){
  if(record.id===0x20b){
   indexes++;if(record.body.length<16||(record.body.length-16)%4)throw new Error('index_layout_invalid');const width=positions.get(record.body.readUInt32LE(12));if(width?.id!==0x55||width.sheet!==record.sheet)ibXFUnresolved++;
   for(let field=16;field<record.body.length;field+=4){const target=positions.get(record.body.readUInt32LE(field));if(target?.id!==0xd7||target.sheet!==record.sheet)indexDbInvalid++;}
  }
  if(record.id===0xd7){
   dbCells++;if(record.body.length<4||(record.body.length-4)%2)throw new Error('dbcell_layout_invalid');const delta=record.body.readUInt32LE(0);if(!delta){if(record.body.length!==4)dbRowInvalid++;continue;}
   const rowStart=record.offset-delta,row=positions.get(rowStart);if(row?.id!==0x208||row.sheet!==record.sheet){dbRowInvalid++;continue;}
   const firstCells=new Map<number,{row:number;col:number;offset:number}>();
   for(const cell of records.filter(item=>item.offset>rowStart&&item.offset<record.offset&&item.sheet===record.sheet&&cellIds.has(item.id))){const rowIndex=cell.body.readUInt16LE(0);if(!firstCells.has(rowIndex))firstCells.set(rowIndex,{row:rowIndex,col:cell.body.readUInt16LE(2),offset:cell.offset});}
   const expected=[...firstCells.values()];let current=row.offset+row.body.length+4;
   for(let field=4,ordinal=0;field<record.body.length;field+=2,ordinal++){
    current+=record.body.readUInt16LE(field);const cell=positions.get(current),wanted=expected[ordinal];
    if(!cell||!cellIds.has(cell.id)||cell.sheet!==record.sheet){cellPointersInvalid++;continue;}
    const rowIndex=cell.body.readUInt16LE(0),column=cell.body.readUInt16LE(2);if(!wanted||wanted.offset!==current)rowCoordinateMismatch++;
    coordinates.push(`${record.sheet}:${rowIndex}:${column}`);
   }
   if(expected.length!==(record.body.length-4)/2)rowCoordinateMismatch++;
  }
 }
 return{indexes,dbCells,ibXFUnresolved,indexDbInvalid,dbRowInvalid,cellPointersInvalid,rowCoordinateMismatch,firstCellCoordinates:coordinates};
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/check-xls-index.ts'))for(const path of process.argv.slice(2))console.log(JSON.stringify(checkXlsIndexes(readFileSync(path))));
