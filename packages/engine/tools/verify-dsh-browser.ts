// Integration harness, independent of a private host checkout. The plugin is
// mounted by Cordis using the actual SDK. Only the host route/slot adapters
// are supplied here. Real HTTP, Chromium, model, signature and restore viewer.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const deps = process.env.LCA_DSH_TEST_DEPS;
if (!deps) throw new Error('Set LCA_DSH_TEST_DEPS to the isolated SDK installation directory');
const host = resolve(deps);
const require = createRequire(join(host, 'package.json'));
const { Context } = require('@deepseek-ai/cordis');
const { chromium } = require('playwright-core');
const { buildSync } = require('esbuild');
const root = resolve(process.argv[2] ?? join(import.meta.dirname, '../../..'));
const fixture = mkdtempSync(join(host, 'local-dsh-'));
const pluginDir = join(fixture, 'bundle');
cpSync(join(root, 'dsh-bundle'), pluginDir, { recursive:true });
const script = buildSync({
  stdin:{ contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    window.__ModuleLoader__ = { load({factory}) {
      const plugin = factory(() => React);
      plugin.apply({slots:{
        inject(_name, mount) { mount(); },
        register({name}, component) {
          if (name === 'sidebar.pages')
            createRoot(document.querySelector('main')).render(React.createElement(component));
        }
      }});
    }};
  `, resolveDir:host }, bundle:true, write:false, minify:true,
}).outputFiles[0].text + '\n' + readFileSync(join(pluginDir,'client/client.js'),'utf8');
const routes = new Map(), tools = new Map();
const ctx = new Context();
ctx.provide('tools',{ register(tool:any) { tools.set(tool.name,tool); } });
ctx.provide('connection',{ fetch:{ register(route:any) {
  routes.set(route.path, route);
  return () => { routes.delete(route.path); };
} } });
const plugin = await import(pathToFileURL(join(pluginDir, 'index.js')).href);
const scope = ctx.plugin(plugin, { anonymizerRoot:root, vaultDir:join(fixture,'vault') });
let origin = '';
const server = createServer(async (req,res) => {
  if (!origin || 'http://' + req.headers.host !== origin) { res.writeHead(403).end(); return; }
  if (req.url==='/') {
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    res.end('<!doctype html><style>body{font:16px sans-serif;margin:12px;color:#24332f;--ds-border:#cad5d2}main{max-width:550px;margin:auto}</style><main></main><script src="/client.js"></script>');
    return;
  }
  if (req.url==='/client.js') { res.writeHead(200,{'content-type':'text/javascript'}); res.end(script); return; }
  const route = routes.get(req.url);
  if (!route?.methods.includes(req.method)) { res.writeHead(404).end(); return; }
  const body:Buffer[]=[];
  for await (const chunk of req) body.push(chunk);
  const response = await route.fetch(new Request(origin+req.url,{method:req.method,
    headers:req.headers as Record<string,string>, ...(body.length?{body:Buffer.concat(body)}:{})}));
  res.writeHead(response.status,Object.fromEntries(response.headers));
  res.end(await response.text());
});
let browser;
try {
  for (let i=0;i<200 && routes.size<3;i++) await new Promise(r=>setTimeout(r,50));
  assert.equal(routes.size,3);
  assert.equal(tools.size,2);
  const scrub = tools.get('pii_scrub_text');
  await assert.rejects(()=>scrub.execute({text:123}), /text/);
  await assert.rejects(()=>scrub.execute({text:'合成测试',jobId:'job_test'}), /scrub_text_or_job_required/);
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const addr=server.address(); assert.ok(addr && typeof addr==='object');
  origin='http://127.0.0.1:'+addr.port;
  const endpoint = origin+'/api/legal-cn-anonymizer/';
  assert.equal((await (await fetch(endpoint+'state')).json()).configured,true);
  const foreign = await fetch(endpoint+'scrub',{method:'POST',headers:{Origin:'https://example.invalid'},body:'{}'});
  assert.equal(foreign.status,403);
  browser = await chromium.launch({ executablePath:process.env.LCA_CHROMIUM ?? '/usr/bin/chromium',headless:true });
  const context=await browser.newContext({viewport:{width:420,height:720},locale:'zh-CN'});
  context.setDefaultTimeout(90000);
  const page=await context.newPage();
  await page.goto(origin);
  const screen = async (name:string) => {
    if (!process.env.LCA_DSH_SCREENSHOTS) return;
    mkdirSync(process.env.LCA_DSH_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:join(process.env.LCA_DSH_SCREENSHOTS,name+'.png'),fullPage:true});
  };
  const input=page.locator('textarea');
  await input.waitFor();
  await screen('dsh-start');
  const text='本院经审理查明，甲公司委托代理人为北京宏图科技有\n限公司职员，负责对接工程结算事宜。合成合同：联系邮箱 agent@example.invalid，联系电话13812345678。合同金额100.25元，签订日期2024年5月6日。';
  await input.fill(text);
  await page.getByRole('button',{name:'开始识别'}).click();
  const reviewLink=page.getByRole('link',{name:/打开本地复核/});
  await reviewLink.waitFor();
  const jobId=await page.locator('input').inputValue();
  const pending=await scrub.execute({jobId});
  assert.ok(pending.status==='review_required' && !('sanitizedText' in pending));
  assert.ok(!JSON.stringify(scrub.output.render({},pending)).includes(pending.reviewUrl));
  await page.getByRole('button',{name:'领取签署稿'}).click();
  await page.getByRole('status').filter({hasText:/请打开复核页/}).waitFor();
  const popup=page.waitForEvent('popup');
  await reviewLink.click();
  const review=await popup;
  await review.setViewportSize({width:1320,height:860});
  const sign=review.locator('[data-act="sign"]');
  await sign.waitFor();
  let confirmed=0;
  while (!await sign.isEnabled() && confirmed<12) {
    const response=review.waitForResponse((r:any)=>r.request().method()==='POST');
    await review.locator('[data-act="confirm"]').click();
    assert.ok((await response).ok());
    await review.waitForLoadState('networkidle');
    confirmed++;
  }
  assert.ok(confirmed>0 && await sign.isEnabled());
  await sign.click();
  const signed=review.waitForResponse((r:any)=>r.request().method()==='POST');
  await review.locator('[data-act="doExport"]').click();
  assert.ok((await signed).ok());
  const delivery=page.waitForResponse((r:any)=>r.url()===endpoint+'scrub');
  await page.getByRole('button',{name:'领取签署稿'}).click();
  const delivered=await (await delivery).json();
  assert.equal(delivered.status,'done',delivered.error);
  await input.waitFor();
  const masked=await input.inputValue();
  assert.ok(!masked.includes('13812345678')&&!masked.includes('agent@example.invalid'));
  assert.ok(masked.includes('100.25元')&&masked.includes('2024年5月6日'));
  assert.ok(masked.includes('〔1〕\n')&&masked.includes('〔2〕'));
  await assert.rejects(scrub.execute({jobId}), /job_already_received/);
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'保存签署稿'}).click();
  const copy=await download;
  assert.ok(!copy.suggestedFilename().includes(jobId));
  assert.ok(readFileSync(await copy.path(),'utf8')===masked);
  const mapHandle=await page.locator('input').inputValue();
  assert.ok(mapHandle===jobId+'.map.json');
  const restoreResponse=page.waitForResponse((r:any)=>r.url()===endpoint+'rehydrate');
  await page.getByRole('button',{name:'生成本机还原稿'}).click();
  const restoreReady=await (await restoreResponse).json();
  assert.equal(restoreReady.status,'done',restoreReady.error);
  const viewer=page.waitForEvent('popup');
  await page.getByRole('link',{name:/在本机查看还原稿/}).click();
  const result=await viewer;
  assert.ok((await result.locator('body').textContent())===text);
  const restore=tools.get('pii_rehydrate_text');
  const token=await restore.execute({text:masked,mapHandle});
  assert.ok(token.status==='done' && !('restoredText' in token));
  assert.ok(!JSON.stringify(restore.output.render({},token)).includes(token.restoreUrl));
  const amount='9007199254740993.20', structured='{"items":[ "PHONE_1", '+amount+' ]}';
  const json=await restore.execute({text:structured,mapHandle});
  assert.ok((await (await fetch(json.restoreUrl)).text())===structured.replace('PHONE_1','13812345678'));
  const matters=join(fixture,'vault','matters');
  const dshMatter=readdirSync(matters).find(dir=>existsSync(join(matters,dir,'jobs',mapHandle)));
  assert.ok(dshMatter);
  const map=join(matters,dshMatter,'jobs',mapHandle);
  const altered=JSON.parse(readFileSync(map,'utf8'));
  altered.tokens.PHONE_1.surface='******';
  writeFileSync(map,JSON.stringify(altered));
  await assert.rejects(restore.execute({text:masked,mapHandle}), /signed_mapping_mismatch/);
  await scope.dispose();
  assert.equal(routes.size,0);
  await assert.rejects(fetch(token.restoreUrl,{signal:AbortSignal.timeout(3000)}));
  console.log(JSON.stringify({mounted:'Cordis',sdk:true,browser:'Chromium',reviewed:confirmed,
    preSignDelivery:false,signedDelivery:true,signedDownload:true,exactRestore:true,folded:true,amountLexeme:true,alteredMapRejected:true,unmounted:true,externalHost:false}));
} finally {
  await browser?.close();
  if (routes.size) await scope.dispose();
  server.close(); server.closeAllConnections();
  rmSync(fixture,{recursive:true,force:true});
}
