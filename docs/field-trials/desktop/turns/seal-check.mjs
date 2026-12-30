// Node 26 from repo root. Probability-map postprocessing only, no image or model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';

const path = 'packages/engine/src/seal/detect.ts';
const revision = '71315848bc4b260562e3d17ea59d5751b284d218';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const baseline = execFileSync('git', ['show', revision + ':' + path], {encoding: 'utf8'});
assert.equal(sha(baseline), '3a381563b2463882ad6b97e63898c769df41ed07d76097ac952210fab3c7bdb1');

// Expose only two private functions in memory without editing either implementation.
async function load(source, name) {
  const url = pathToFileURL(path).href + '?seal-check=' + name;
  const hook = registerHooks({
    load(id, context, next) {
      if (id !== url) return next(id, context);
      return {format: 'module-typescript', shortCircuit: true,
        source: source + '\nexport { traceLoops, decodePolygons };\n'};
    },
  });
  try {
    const m = await import(url);
    return {name, source: sha(source), trace: m.traceLoops,
      decode: ({prob,w,h}, cap) => m.decodePolygons(prob,h,w,1190,1684,
        cap ? {...m.SEAL_DETECT_DEFAULTS, maxCandidates: cap} : m.SEAL_DETECT_DEFAULTS)};
  } finally {
    hook.deregister();
  }
}
const old = await load(baseline, 'baseline');
const updated = process.argv.includes('--baseline-only') ? undefined : await load(readFileSync(path, 'utf8'), 'candidate');
if (updated) assert.notEqual(old.source, updated.source, 'candidate source unchanged');
const runs = updated ? [old,updated] : [old];
const hashes = runs.map(() => createHash('sha256'));
const counts = {exhaustive:0, targeted:0, seeded:0, maps:0, loops:0, points:0};
function check(bin,w,h,tag,group) {
  const loops = runs.map((run,index) => {
    const copy = bin.slice();
    const list = run.trace(copy,w,h);
    assert.deepEqual(copy,bin,tag + ' changed input');
    hashes[index].update(JSON.stringify([w,h,tag,list])+'\n');
    return list;
  });
  if (updated) assert.deepEqual(loops[1],loops[0],tag + ' changed ordered paths or area');
  counts[group]++;
  for (const {points,area} of loops[0]) {
    let twice = 0, a = points.at(-1);
    for (const b of points) {
      assert.ok(b.x>=0 && b.x<w && b.y>=0 && b.y<h,tag);
      twice += (b.y-a.y)*(a.x+b.x);
      a = b;
    }
    assert.equal(twice/2,area,tag+' inconsistent signed area');
    counts.loops++;
    counts.points+=points.length;
  }
  return loops[0].length;
}

for (let h=1; h<=4; ++h) for (let w=1; w<=4; ++w) {
  const pixels = new Uint8Array(w*h);
  for (let mask=0; mask<2**pixels.length; ++mask) {
    for (let i=0; i<pixels.length; ++i) pixels[i]=(mask>>i)&1;
    check(pixels,w,h,w+'x'+h+'#'+mask,'exhaustive');
  }
}
const patterns = {
  frame: ['1111111','1000001','1000001','1000001','1111111'],
  touchingHoles: ['11111111','10001111','10001111','11110001','11110001','11111111'],
  slit: ['1110111','1000001','1000001','1000001','1111111'],
  island: ['111111111','100000001','101111101','101000101','101000101','101111101','100000001','111111111'],
  diagonal: ['11100000','11100000','00011100','00011100','00000011','00000011'],
  bridges: ['110110111','110110111','111111111','000000000','111000011','111000011'],
  checker: Array.from({length:24},(_,y)=>y%2?'0101010101010101':'1010101010101010'),
};
for (const [tag,rows] of Object.entries(patterns)) {
  const w=rows[0].length, h=rows.length;
  const bits=Uint8Array.from(rows.join(''),Number);
  assert.equal(bits.length,w*h);
  check(bits,w,h,tag,'targeted');
  check(bits.map(b=>b^1),w,h,tag+'-inverted','targeted');
}
let seed=0x31415926;
const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
for (let i=0;i<144;++i) {
  const w=5+Math.floor(random()*41),h=5+Math.floor(random()*41);
  const density=[.015,.17,.43,.53,.69,.95][i%6];
  const pixels=Uint8Array.from({length:w*h},()=>Number(random()<density));
  check(pixels,w,h,'seeded-'+i,'seeded');
}

const w=640,h=768;
function map(name, stamps=[]) {
  const prob=new Float32Array(w*h);
  for (const [cx,cy,rx,ry] of stamps) {
    for (let y=Math.max(0,cy-ry); y<=Math.min(h-1,cy+ry); ++y)
      for (let x=Math.max(0,cx-rx); x<=Math.min(w-1,cx+rx); ++x) {
        const r=((x-cx)/rx)**2+((y-cy)/ry)**2;
        if (r<=1 && r>=.125) prob[y*w+x]=r>.962 ? .22 : .935;
      }
  }
  return {name,w,h,prob};
}
const maps=[map('empty'),map('stamps',[[144,92,70,64],[350,381,83,58],[590,452,78,84],[41,706,63,55],[343,719,46,46]])];
const fixtures=maps.map(item=>{
  const {name,w,h,prob}=item;
  const loops=check(Uint8Array.from(prob,p=>Number(p>.2)),w,h,name,'maps');
  const reference=old.decode(item);
  if (name==='stamps') assert.ok(reference.length>=3);
  else assert.equal(reference.length,0);
  for (const run of runs) {
    assert.deepEqual(run.decode(item),reference,name+' decoded polygons');
    assert.deepEqual(run.decode(item,2),old.decode(item,2),name+' limited candidates');
  }
  return {name,w,h,loops,regions:reference.length,probabilityHash:sha(new Uint8Array(prob.buffer)),
    outputHash:sha(JSON.stringify(reference))};
});
const drivers=runs.map((r,i)=>({name:r.name,source:r.source,loopHash:hashes[i].digest('hex')}));
const pairs=maps.map(item=>{
  const data=runs.map(run=>({name:run.name,wallMs:[],cpuMs:[]}));
  for(let i=0;i<12;++i) {
    for (let j=0;j<runs.length;++j) {
      const ix=i%2 ? runs.length-j-1 : j;
      const before=process.cpuUsage(),start=performance.now();
      const output=runs[ix].decode(item);
      const elapsed=performance.now()-start, cpu=process.cpuUsage(before);
      assert.equal(sha(JSON.stringify(output)),fixtures.find(f=>f.name===item.name).outputHash);
      data[ix].wallMs.push(+elapsed.toFixed(3));
      data[ix].cpuMs.push((cpu.user+cpu.system)/1000);
    }
  }
  for (const row of data) {
    const sorted=row.wallMs.toSorted((a,b)=>a-b);
    row.medianMs=+((sorted[5]+sorted[6])/2).toFixed(3);
    row.meanCpuMs=+(row.cpuMs.reduce((a,b)=>a+b,0)/row.cpuMs.length).toFixed(3);
  }
  return {name:item.name,data};
});
console.log(JSON.stringify({scope:'decodePolygons only, synthetic probability maps, alternating order',
  revision,node:process.version,cpus:availableParallelism(),counts,drivers,fixtures,pairs},null,2));
