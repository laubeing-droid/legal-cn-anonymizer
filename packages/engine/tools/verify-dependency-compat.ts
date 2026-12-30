import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {parse} from 'yaml';
const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet('Synthetic');ws.addRows([[1],[2],[3]]);
ws.addConditionalFormatting({ref:'A1:A3',rules:[{type:'iconSet',iconSet:'3Triangles',priority:1,cfvo:[{type:'percent',value:0},{type:'percent',value:33},{type:'percent',value:67}]}]});
const bytes=await wb.xlsx.writeBuffer();const reload=new ExcelJS.Workbook();await reload.xlsx.load(bytes);
assert.equal(reload.getWorksheet(1)!.getCell('A3').value,3);assert.equal(reload.getWorksheet(1)!.conditionalFormattings.length,1);
let controlled=false;try{parse('['.repeat(5000)+'1'+']'.repeat(5000));}catch(error){controlled=error instanceof Error&&error.name==='YAMLParseError';}
assert.equal(controlled,true);console.log(JSON.stringify({actualXlsxUuidConditionalFormattingRoundtrip:true,yamlDeepInputControlled:true,outputBytes:bytes.byteLength}));
