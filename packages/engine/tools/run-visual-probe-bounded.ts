import {spawn} from 'node:child_process';
import {openSync,closeSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
const root=resolve(import.meta.dirname,'../../../../施工门禁'),log=resolve(root,'prod-visual-perception-second-child.log'),record=resolve(root,'prod-visual-perception-second-process.json'),fd=openSync(log,'wx');
const child=spawn(process.execPath,[resolve(import.meta.dirname,'verify-visual-perception.ts')],{cwd:resolve(import.meta.dirname,'../../../..'),windowsHide:true,stdio:['ignore',fd,fd]});closeSync(fd);
writeFileSync(record,JSON.stringify({status:'running',pid:child.pid,log,stdio:'dedicated file handles, no inherited PowerShell pipes',windowsHide:true},null,2));console.log(JSON.stringify({stage:'own_child_started',pid:child.pid,log}));
const timer=setTimeout(()=>{writeFileSync(record,JSON.stringify({status:'timed_out',pid:child.pid,exitCode:'UNKNOWN',log,forcedStopRequested:true},null,2));child.kill();process.exitCode=1;},180000);
child.once('error',error=>{clearTimeout(timer);writeFileSync(record,JSON.stringify({status:'failed_to_start',error:error.name,log},null,2));process.exitCode=1;});
child.once('exit',(code,signal)=>{clearTimeout(timer);const result={status:code===0?'pass':'failed',pid:child.pid,exitCode:code,signal,log};writeFileSync(record,JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=code===0?0:1;});
