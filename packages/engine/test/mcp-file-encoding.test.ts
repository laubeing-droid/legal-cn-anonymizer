import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scanWorkspace} from '../src/mcp/jobs.ts';
import {VaultMap} from '../src/compat/vaultmap.ts';
test('MCP refuses actual malformed UTF8 document bytes instead of silently replacing them',()=>{
 const root=mkdtempSync(join(tmpdir(),'lca-mcp-encoding-'));mkdirSync(join(root,'mcp/workspace'),{recursive:true});const path=join(root,'mcp/workspace/synthetic.txt');
 writeFileSync(path,'\ufeff合成材料。');assert.ok(scanWorkspace(root)[0].content==='合成材料。');
 writeFileSync(path,Buffer.from([0x53,0x59,0xff,0x4e]));assert.throws(()=>scanWorkspace(root),{code:'document_encoding_invalid'});
});
test('v1 mapping refuses malformed UTF8 inside a JSON string',()=>{
 const root=mkdtempSync(join(tmpdir(),'lca-map-encoding-')),path=join(root,'synthetic.map.json');
 const valid=JSON.stringify({vaultengine_map_version:1,policy:'balanced',tokens:{PHONE_1:{surface:'\ufffd',category:'contact',kind:'cn-mobile',count:1,aliases:[]}}});
 const bytes=Buffer.from(valid),at=bytes.indexOf(Buffer.from('\ufffd'));assert.ok(at>=0);writeFileSync(path,Buffer.concat([bytes.subarray(0,at),Buffer.from([0xff]),bytes.subarray(at+3)]));assert.throws(()=>VaultMap.load(path));
});
