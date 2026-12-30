import test from 'node:test';
import assert from 'node:assert/strict';
import type {OcrImageResult} from '../src/ocr/pipeline.ts';
import {pageContinuations} from '../src/review/continuation.ts';
import {inkBounds} from '../src/review/ink.ts';
import {fullyCovered} from '../src/review/visual.ts';

function page(...runs: [number,string][]): OcrImageResult {
  const lines=runs.map(([y,text])=>({text,score:1,angleFlipped:false,alternatives:[],
    box:{x0:20,y0:y,x1:100,y1:y+20}}));
  const lineStarts:number[]=[];
  let offset=0;
  for(const line of lines){lineStarts.push(offset);offset+=line.text.length+1;}
  return {width:700,height:1000,lines,lineStarts,text:lines.map(l=>l.text).join('\n'),timings:{detMs:1,recMs:1,clsMs:1}};
}

test('a running head cannot release a mandatory fragment or turn titles into masks',()=>{
  const left=page([830,'付款人'],[905,'南 山商贸']);
  const right=page([24,'第 2 页'],[55,'履约记录'],[111,'附表二'],[162,'有限公司'],[200,'2024年6月']);
  const names=new Set(['南山商贸有限公司']);
  const pages=[left,right];
  for(const readback of [false,true]){
    const hits=pageContinuations(pages,['南山商贸有限公司'],new Set(),readback);
    assert.deepEqual(hits.map(h=>[h.index,h.box.y0,h.mandatory]),[[0,905,true],[1,162,true]]);
    assert.deepEqual(pageContinuations(pages,[],new Set(),readback),[]);
  }
  assert.deepEqual(pageContinuations(pages,[],names).map(h=>h.mandatory),[false,false]);
  for(const other of [page([86,'另一个合同'],[124,'有限公司']),page([120,'有限公司应付款']),page([705,'有限公司'])]){
    assert.deepEqual(pageContinuations([left,other],[],names),[]);
  }
  assert.deepEqual(pageContinuations([page([450,'南山商贸']),right],[],names),[]);
});

test('a required visual fragment may be covered by multiple rectangles but never with a gap',()=>{
  const rect=(x:number,y:number,width:number,height:number)=>({x,y,width,height,shape:'rect' as const});
  const field=rect(2,3,10,8);
  const left=rect(2,3,4,8), top=rect(6,3,6,4);
  assert.ok(fullyCovered(field,[top,left,rect(6,7,6,4)]));
  assert.ok(!fullyCovered(field,[top,left,rect(6,8,6,4)]));
  assert.ok(!fullyCovered(field,[top,left,rect(7,7,6,4)]));
  assert.ok(!fullyCovered(field,[]));
});

test('remove only uniform pale margins around handwriting, including a one-level difference',()=>{
  const rgb=Buffer.alloc(40*32*3,252);
  const region={x0:1,x1:39,y0:1,y1:30};
  assert.deepEqual(inkBounds(rgb,40,region),region);
  rgb[(17*40+21)*3+1]=251;
  assert.deepEqual(inkBounds(rgb,40,region),{x0:17,x1:26,y0:13,y1:22});
  rgb[(28*40+37)*3+2]=0;
  assert.deepEqual(inkBounds(rgb,40,region),{x0:17,x1:39,y0:13,y1:30});
  rgb.fill(200);
  assert.deepEqual(inkBounds(rgb,40,region),region);
});
