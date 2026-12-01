import {createMcpCore} from '../src/mcp/tools.ts';
import {startGateway} from '../src/gateway/gateway.ts';

// A real isolated gateway host keeps actual model workers out of the test runner.
const vaultRoot=process.argv[2]!;
const core=createMcpCore({vaultRoot});
let gateway:Awaited<ReturnType<typeof startGateway>>|undefined,closing=false;
async function close(){
 if(closing)return;closing=true;
 try{await gateway?.close()}finally{await core.close()}
 process.exit(0);
}
process.on('message',message=>{if(message==='close')void close().catch(error=>{console.error(error);process.exit(1)})});
process.on('disconnect',()=>{void close().catch(error=>{console.error(error);process.exit(1)})});
try{gateway=await startGateway({vaultRoot,adapter:'mcp',mcpCore:core});process.send?.({ready:true,pid:process.pid});}
catch(error){console.error(error);await core.close();process.exit(1)}
