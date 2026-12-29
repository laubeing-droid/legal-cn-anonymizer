// Disposable synthetic CLI trial only. Observe the real SQLite call, without replacing its return or errors.
import {DatabaseSync} from 'node:sqlite';
import {existsSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.env.LCA_BARRIER;
const clock=()=>Number(process.hrtime.bigint()/1000n);
const pause=new Int32Array(new SharedArrayBuffer(4));
function notify(file,data){writeFileSync(join(root,file),JSON.stringify(data),{flag:'wx'});}
function awaitFlag(file){
  const deadline=clock()+12e6;
  while(!existsSync(join(root,file))){
    if(clock()>deadline) throw Error('barrier_timeout');
    Atomics.wait(pause,0,0,1);
  }
}
const exec=DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec=function(sql,...rest){
  if(!/BEGIN IMMEDIATE/i.test(sql)||!sql.includes('busy_timeout'))return exec.call(this,sql,...rest);
  notify('ready',{timeoutMs:Number(/busy_timeout\s*=\s*(\d+)/.exec(sql)?.[1])});
  awaitFlag('armed');
  const start=clock();
  notify('attempt',start);
  let locked=false;
  try {
    const v=exec.call(this,sql,...rest);
    locked=true;
    return v;
  }finally{
    const done=clock();
    notify('result',{locked,waitMicros:done-start});
    if(locked)awaitFlag('verified');
  }
};
