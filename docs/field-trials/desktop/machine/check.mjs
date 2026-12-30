// Standalone synthetic acceptance. Never accept a path to an input document.
import {createHash, randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {spawn, execFileSync} from "node:child_process";
import {createReadStream, existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync} from "node:fs";
import {join, resolve} from "node:path";
import {tmpdir, availableParallelism, totalmem} from "node:os";
import {pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
import {createInterface} from "node:readline/promises";

const here = import.meta.dirname, win = process.platform === "win32";
const arg = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name)+1] : undefined;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const permissionMs = metrics => metrics.timing.powershellMs + metrics.timing.desktopMs;
const now = () => Math.round(performance.now());
const requireOk = value => { if (!value) { const error = Error("check"); Error.captureStackTrace(error, requireOk); throw error; } };
const phone = "13812345678", id = "110105199003074210", add = "橙色备忘录";
const paragraph = "本院经审理查明，原告张三与被告李四于二〇二四年签订房屋租赁合同，约定月租金四千五百元。" +
  "被告委托诉讼代理人为北京宏图科技有限公司职员林晓梅，到庭参加诉讼。" +
  "涉案房屋位于江州市临江区幸福路八十八号三栋二单元，建筑面积九十六平方米。" +
  "经查，甲公司与乙公司均确认合同编号HT-2024-0317项下欠款已部分清偿。" +
  "联系电话" + phone + "，证件号" + id + "，案号（2026）海民初1024号。";
const long = add + "\n" + Array.from({length: 12}, (_, i) => "第" + (i + 1) + "节。" + paragraph).join("\n");
const files = {
  txt: [Buffer.from(long)],
  docx: ["lease.docx", "d436b797d940086347492331b74c0ca70fe8105f2ca65c0afe2766b033d8eb02"],
  pdf: ["mixed.pdf", "3c69243aae2fa73679a50ab757f4f6784e1cff61015fab635ba91fb8fd67b7eb"],
};
function phase(row, name) {
  row.stage = name;
  console.log(row.kind.toUpperCase() + "　" + name);
}
function launch(root, dir, command, args, repeat = false, systemPaths = false) {
  const metric = join(dir, command + (repeat ? "-repeat.json" : ".json"));
  const env = {HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir, TEMP:dir, TMP:dir, TMPDIR:dir,
    LCA_VAULT_ROOT:join(dir, "vault"), LCA_RELEASE_CHANNEL:join(root, "models"), LCA_NO_BROWSER:"1",
    LCA_TRIAL_METRICS:metric};
  if (win) {
    // Compare the restricted child with a normal system environment. Do
    // not pass the real user profile, search path or any application keys.
    if (systemPaths) {
      for (const key of ["SystemDrive","ProgramFiles","ProgramFiles(x86)","ProgramW6432","ProgramData",
        "CommonProgramFiles","CommonProgramFiles(x86)","CommonProgramW6432","ALLUSERSPROFILE",
        "NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","OS","PATHEXT","PUBLIC"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
    }
    const system = join(process.env.SystemRoot, "System32");
    Object.assign(env, {SystemRoot:process.env.SystemRoot, WINDIR:process.env.SystemRoot,
      PATH:system + ";" + join(system, "WindowsPowerShell", "v1.0"), ComSpec:join(system,"cmd.exe")});
  } else env.PATH = "/usr/bin:/bin";
  const proc = spawn(join(root, win ? "node.exe" : "node"), [
    "--import", pathToFileURL(join(here, "meter.mjs")).href,
    join(root, "app", "dist", "cli", "lca.js"), command, ...args,
  ], {env, cwd:dir, stdio:["ignore","pipe","ignore"], windowsHide:true});
  const exited = new Promise(ok => {
    proc.once("error", () => ok(-1));
    proc.once("close", code => ok(code));
  });
  const cancel = () => proc.kill();
  process.once("exit", cancel);
  const stop = setTimeout(cancel, 10 * 60_000);
  exited.then(() => {
    clearTimeout(stop);
    process.removeListener("exit", cancel);
  });
  return {
    async endpoint() {
      let buf = "";
      for await (const chunk of proc.stdout.iterator({destroyOnReturn:false})) {
        buf += chunk;
        const match = command === "studio"
          ? buf.match(/(http:\/\/127\.0\.0\.1:\d+\/#\w{64})\r?\n/)
          : buf.match(/review panel: (http:\/\/127\.0\.0\.1:\d+(?:\/[a-f0-9]{64})?\/?)\r?\n/);
        if (match) return match[1].replace(/\/$/, "");
      }
      throw Error("not ready");
    },
    async finish() {
      proc.stdout.resume();
      const code = await exited;
      requireOk(code === 0);
      const result = JSON.parse(readFileSync(metric));
      requireOk(result.cpuMs > 0 && result.peakMiB > 0);
      return result;
    },
    async stop() {
      if (proc.exitCode === null && !proc.killed) cancel();
      await exited;
    },
  };
}

function wordBody(req, xml) {
  // Canonical aliases use angle brackets. Extract actual Word text, not
  // XML character references such as &lt;A&gt;.
  const parser = new (req("saxes").SaxesParser)({xmlns:true});
  const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const lines = [];
  let text = false;
  parser.on("opentag", tag => {
    if (tag.uri === word && tag.local === "p") lines.push("");
    text = tag.uri === word && tag.local === "t";
  });
  parser.on("text", value => { if (text) lines[lines.length-1] += value; });
  parser.on("closetag", () => { text = false; });
  parser.write(xml).close();
  requireOk(lines.length === 24);
  return lines.join("\n");
}

async function review(app, dir, input, output, row) {
  const {kind} = row;
  const matter = "synthetic-" + kind;
  const args = ["--in",input,"--out",output,"--matter",matter,"--mode","alias"];
  if (kind === "pdf") {
    const rules = join(dir,"local.json");
    writeFileSync(rules, JSON.stringify({schemaVersion:"custom-rules-v1",revision:0,rules:[],
      blacklist:["春江商贸有限公司"],whitelist:[]}), {flag:"wx"});
    args.push("--no-transcript","--rules",rules);
  }
  phase(row,"冷启动并识别");
  const start = now(), job = launch(app,dir,"review",args);
  const pages = [];
  try {
    const base = await job.endpoint();
    row.panelMs = now() - start;
    const call = async (path, body) => {
      const r = await fetch(base + "/api/" + path, {
        method:body ? "POST":"GET", body:body && JSON.stringify(body), redirect:"error",
        headers:{"x-lca-review":"1",origin:new URL(base).origin,"content-type":"application/json"},
        signal:AbortSignal.timeout(300_000),
      });
      requireOk(r.ok);
      return path.startsWith("page?") ? Buffer.from(await r.arrayBuffer()) : r.json();
    };
    let state = await call("state");
    row.firstReviewMs = now() - start;
    while (state.phase === "detecting") {
      await sleep(250);
      state = await call("state");
    }
    row.allReadyMs = now() - start;
    requireOk(!existsSync(output));
    const decision = data => call("decision",{revisionId:state.eventCount,...data});
    if (kind === "txt") {
      phase(row, "补遮、撤销、重做");
      const begin = now(), count = state.spans.length;
      requireOk(state.text === long);
      state = await decision({op:"patch_add",type:"name",action:"code",start:0,end:add.length});
      requireOk(state.spans.length === count + 1);
      state = await decision({op:"undo"});
      requireOk(state.spans.length === count);
      state = await decision({op:"redo"});
      requireOk(state.spans.some(s => s.surface === add && s.action === "code"));
      row.editMs = now() - begin;
    }
    phase(row, "按组或逐页复核");
    const begin = now();
    row.confirmations = 0;
    if (kind === "pdf") {
      requireOk(state.phase === "reviewing" && state.pages.length === 2);
      row.boxes = state.pages.map(page => page.boxes.length);
      for (const p of state.pages) {
        pages.push(await call("page?view=original&page=" + p.index));
        const preview = await call("page?view=preview&page=" + p.index + "&revision=" + p.revision);
        requireOk(p.boxes.length > 0 && !preview.equals(pages.at(-1)));
        state = await decision({op:"confirm",page:p.index,revision:p.revision});
        requireOk(state.pages[p.index].confirmed);
        row.confirmations++;
      }
    } else {
      row.spans = state.spans.length;
      requireOk(row.spans > 0);
      for (const g of state.groups) {
        state = await decision({op:"confirm_group",surface:g.surface,role:g.role});
        requireOk(g.indices.every(i => state.spans.some(s => s.index === i && s.confirmed)));
        row.confirmations++;
      }
    }
    row.reviewMs = now() - begin;
    requireOk(!existsSync(output));
    phase(row, "签署并导出");
    const t = now();
    const signed = await call("apply",{revisionId:state.eventCount});
    row.signAndExportMs = now() - t;
    if (kind === "pdf") requireOk(signed.pages === 2 && signed.outputSha256 === hash(readFileSync(output)));
    else requireOk(signed.ner.available && signed.verify.status === "pass" && signed.reviewState.applied);
    row.signedMs = now() - start;
    phase(row,"关闭复核并收集用量");
    await call("shutdown",{});
    row.process = await job.finish();
  } finally {
    await job.stop();
  }
  phase(row,"重开副本");
  const t = now(), data = readFileSync(output);
  row.outputBytes = data.length;
  row.outputHash = hash(data);
  const req = createRequire(join(app,"app","package.json"));
  let text;
  if (kind === "pdf") await checkPdf(app, req, data, pages);
  else {
    if (kind === "txt") text = data.toString();
    else {
      const doc = await req("jszip").loadAsync(data, {checkCRC32:true});
      const xml = await doc.file("word/document.xml").async("string");
      text = wordBody(req, xml);
      for (const file of Object.values(doc.files)) if (!file.dir) {
        const bytes = await file.async("nodebuffer");
        requireOk(!bytes.includes(phone) && !bytes.includes(id));
      }
    }
    const n = kind === "txt" ? 12 : 24;
    requireOk(![phone,id,add,"张三","李四","林晓梅","北京宏图科技有限公司"].some(s => text.includes(s)));
    for (const phrase of ["月租金四千五百元","（2026）海民初1024号"]) {
      requireOk(text.split(phrase).length === n + 1);
    }
    for (let i=1; i<=n; i++) requireOk(text.includes("第"+i+"节。"));
  }
  row.readbackMs = now() - t;
  if (kind !== "pdf") {
    phase(row,kind === "docx" ? "提取正文并还原代号" : "重新启动并还原");
    let sent = output, expected = readFileSync(input);
    if (kind === "docx") {
      const original = await req("jszip").loadAsync(expected);
      expected = Buffer.from(wordBody(req, await original.file("word/document.xml").async("string")));
      sent = join(dir,"body.txt");
      writeFileSync(sent,text,{flag:"wx"});
    }
    const path = join(dir,"local.txt"), t = now();
    const restore = launch(app,dir,"restore",["--matter",matter,"--in",sent,"--out",path]);
    try {
      row.restoreProcess = await restore.finish();
      requireOk(readFileSync(path).equals(expected));
      row.restoreMs = now() - t;
    } finally { await restore.stop(); }
  }
  row.totalMs = now() - start;
}

async function checkPdf(root, req, data, before) {
  const sharp = req("sharp");
  const {openPdf} = await import(pathToFileURL(join(root,"app/dist/writeback/pdf-read.js")));
  const {PDFDocument, PDFName} = req("@cantoo/pdf-lib");
  const doc = await PDFDocument.load(data,{updateMetadata:false});
  requireOk(doc.getPageCount() === 2 && !doc.getTitle() && !data.includes("Synthetic_0408_Content"));
  const pdf = await openPdf(data);
  try {
    requireOk(pdf.pageCount === 2 && !pdf.joinedText.trim());
    const rgb = image => sharp(image).removeAlpha().toColourspace("srgb").raw().toBuffer();
    for (const [i,page] of doc.getPages().entries()) {
      requireOk(!page.node.has(PDFName.of("Annots")));
      const a = await rgb(before[i]);
      const b = await rgb(await pdf.rasterizePage(i,[],{scale:2,jpegQuality:100,format:"png"}));
      requireOk(a.length === 3600000 && b.length === a.length);
      let ink = 0;
      for (let y=90; y<470; y++) for (let x=45; x<940; x++) {
        const p = 3*(1000*y+x);
        if (y<=160 && x>=180 && x<500 && a[p]<120) {
          ink++;
          requireOk(!(b[p] || b[p+1] || b[p+2]));
        }
        if ((y<=160 && x<140) || y>=180) requireOk(a[p] === b[p]);
      }
      requireOk(ink > 500);
    }
  } finally { await pdf.destroy(); }
}

async function checkStudio(root, systemPaths = false) {
  const dir = mkdtempSync(join(tmpdir(),"lca-start-"));
  try {
    const first = await emptyStudio(root,dir,false,systemPaths);
    if (!systemPaths && process.argv.includes("--compare-start")) first.reopened = await emptyStudio(root,dir,true);
    return first;
  } finally {
    rmSync(dir,{recursive:true,force:true,maxRetries:4});
  }
}
async function emptyStudio(root,dir,repeat,systemPaths) {
  const start = now(), job = launch(root,dir,"studio",[],repeat,systemPaths);
  try {
    const url = new URL(await job.endpoint());
    async function call(path) {
      const response = await fetch(url.origin + path, {method:"POST",redirect:"error",
        headers:{origin:url.origin, "x-lca-token":url.hash.slice(1)},signal:AbortSignal.timeout(30000)});
      requireOk(response.ok);
      return response.json();
    }
    const rows = await call("/list");
    requireOk(Array.isArray(rows) && rows.length === 0);
    const readyMs = now()-start;
    await call("/exit");
    return {readyMs, empty:true, process:await job.finish()};
  } finally {
    await job.stop();
  }
}
function desktop(root) {
  const temp = mkdtempSync(join(tmpdir(),"lca-host-"));
  const session = randomUUID().replaceAll("-","");
  const own = join(temp,"LCA-Smoke-"+session);
  try {
    const start = now();
    execFileSync(join(root,"LCA.exe"),["--desktop-smoke"],{cwd:root,stdio:"ignore",timeout:240000,
      env:{...process.env,TEMP:temp,TMP:temp,LCA_DESKTOP_TEST_SESSION:session,
        LCA_VAULT_ROOT:join(own,"vault")}});
    requireOk(existsSync(join(own,"vault")) && existsSync(join(own,"WebView2")));
    const stats = {passed:true, exerciseMs:now()-start};
    for (const step of ["open","reopen"]) {
      const log = join(own, step+".ms");
      if (!existsSync(log)) continue;
      const times = readFileSync(log,"utf8");
      requireOk(/^\d+,\d+,\d+$/.test(times));
      const [webViewMs,serviceMs,navigationMs] = times.split(",").map(Number);
      stats[step] = {webViewMs,serviceMs,navigationMs};
    }
    return stats;
  } finally {
    rmSync(temp,{recursive:true,force:true,maxRetries:8});
  }
}
function choose() {
  const shell = join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  return execFileSync(shell,["-NoProfile","-STA","-Command",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" +
    "Add-Type -AssemblyName System.Windows.Forms;$d=New-Object Windows.Forms.FolderBrowserDialog;" +
    "$d.ShowNewFolderButton=$false;if ($d.ShowDialog() -eq 'OK'){[Console]::Write($d.SelectedPath)}"],
    {encoding:"utf8",stdio:["ignore","pipe","ignore"]});
}
async function main() {
  const installed = arg("--root") || join(process.env.LOCALAPPDATA,"Programs","LegalCNAnonymizer");
  let old = arg("--old");
  console.log("仅复验随附合成材料，无需打开案卷。数分钟内完成，测试时间不含人工阅读。");
  if (win && process.argv.includes("--interactive")) {
    const input = createInterface({input:process.stdin,output:process.stdout});
    const answer = await input.question("需要与旧便携版比较吗？直接回车只验新版。输入 Y 后请选择可信的旧版程序目录。\n");
    input.close();
    if (answer.trim().toUpperCase() === "Y") {
      try { old = choose(); } catch { console.log("未能打开目录选择器。继续复验新版。"); }
    }
  }
  const out = mkdtempSync(join(resolve(arg("--out") || here),"result-"));
  const report = {platform:process.platform,arch:process.arch,logicalCPUs:availableParallelism(),
    memoryMiB:Math.round(totalmem()/1048576),runs:[]};
  const summary = [];
  const cases = Object.entries(files).map(([kind,[src,pin]]) => {
    const bytes = pin ? readFileSync(join(here,src)) : src;
    requireOk(!pin || pin === hash(bytes));
    return {kind, bytes};
  });
  for (const [label,path] of [["新版",installed],["旧版",old]]) {
    if (!path) continue;
    const env = resolve(path);
    const build = {label,rows:[]};
    report.runs.push(build);
    console.log("\n" + label);
    if (win && label === "新版" && (process.argv.includes("--interactive") || process.argv.includes("--host"))) {
      console.log("即将打开桌面版。请等待它自动检查合成样本并关闭窗口。");
      try {
        build.desktop = desktop(env);
        if (build.desktop.open && build.desktop.reopen) summary.push("窗口显示到首页载入 " +
          build.desktop.open.navigationMs+" 毫秒，重开 "+build.desktop.reopen.navigationMs+" 毫秒。");
        summary.push("新版桌面窗口打开、合成复核和退出共 "+build.desktop.exerciseMs+" 毫秒。");
      } catch (error) {
        build.desktop = {passed:false, exitCode:Number.isInteger(error.status) ? error.status : null};
        summary.push(error.status === 3 ? "桌面版仍在运行。请关闭后重试。" :
          error.status === 11 ? "请先安装 Microsoft Edge WebView2 运行时。" :
          "桌面窗口试验未通过，请核查安装目录、运行时和临时目录权限。");
        process.exitCode = 1;
      }
      console.log(summary.at(-1));
    }
    console.log("启动工作台并检查隔离资料库");
    try {
      const meta = join(env,"PORTABLE.json");
      if (existsSync(meta)) {
        const {sourceRevision} = JSON.parse(readFileSync(meta));
        if (/^[a-f0-9]{40}$/.test(sourceRevision)) build.revision = sourceRevision;
      }
      build.studio = await checkStudio(env);
      const line = label+" 工作台服务启动并读取空历史 "+build.studio.readyMs+" 毫秒。";
      summary.push(line);
      console.log(line);
      if (build.studio.reopened) {
        const { readyMs, process: metrics } = build.studio.reopened;
        const details = "同一空库重开 " + readyMs + " 毫秒，首次及重开的权限进程等待 " +
          permissionMs(build.studio.process) + " / " + permissionMs(metrics) + " 毫秒。";
        summary.push(details);
        const mode = build.studio.process.timing.desktopCalls ? "Desktop" : "PowerShell";
        if (process.env.GITHUB_ACTIONS) console.log("::notice title=Machine studio "+mode+"::"+line+details);
        if (win) {
          build.systemPaths = await checkStudio(env,true);
          const comparison = "保留 Windows 系统目录变量，另建临时配置和空库 " +
            build.systemPaths.readyMs + " 毫秒，权限进程等待 " + permissionMs(build.systemPaths.process) + " 毫秒。";
          summary.push(comparison);
          if (process.env.GITHUB_ACTIONS) console.log("::notice title=Machine system "+mode+"::"+comparison);
        }
      }
    } catch {
      if (process.env.GITHUB_ACTIONS) console.log("::error title=Machine::studio startup");
      build.studio = {empty:false};
      process.exitCode = 1;
      summary.push(label+" 工作台启动或隔离检查未通过。");
      console.log(summary.at(-1));
    }
    for (const {kind,bytes} of cases) {
      const row = {kind,inputHash:hash(bytes),passed:false};
      const dir = mkdtempSync(join(tmpdir(),"lca-trial-"));
      const input = join(dir,"original."+kind), output = join(dir,"copy."+kind);
      build.rows.push(row);
      try {
        phase(row,"检查程序和样本");
        build.cliHash ??= hash(readFileSync(join(env,"app/dist/cli/lca.js")));
        writeFileSync(input,bytes,{flag:"wx"});
        await review(env,dir,input,output,row);
        row.sourceIntact = readFileSync(input).equals(bytes);
        requireOk(row.sourceIntact && existsSync(join(dir,"vault")));
        writeFileSync(join(out,label+"-合成副本."+kind), readFileSync(output), {flag:"wx"});
        row.passed = true;
      } catch (error) {
        row.failureLine = Number(/check\.mjs:(\d+):/.exec(error.stack)?.[1] ?? 0);
        row.errorType = error.name;
        row.sourceIntact = existsSync(input) && readFileSync(input).equals(bytes);
      } finally {
        try { rmSync(dir,{recursive:true,force:true,maxRetries:4}); }
        catch { row.cleanupFailed = true; row.passed = false; row.stage = "清理合成临时资料"; }
      }
      const line = label+" "+kind.toUpperCase()+"　"+(row.passed
        ? "通过。可开始核对 "+row.firstReviewMs+" 毫秒，签署写出累计 "+row.signedMs+
          " 毫秒，CPU "+row.process.cpuMs+" 毫秒，峰值 "+row.process.peakMiB+" MiB。"
        : "未通过。请检查「"+row.stage+"」阶段。");
      console.log(line);
      summary.push(line);
      const prefix = row.process?.timing?.desktopCalls ? "Machine " : "Machine standalone ";
      if (process.env.GITHUB_ACTIONS) console.log("::"+(row.passed?"notice":"error")+" title="+prefix+kind+"::"+line+" line="+(row.failureLine??0));
      if (row.passed && process.env.GITHUB_ACTIONS) {
        console.log("::notice title="+prefix+"phases "+kind+"::"+JSON.stringify({
          ...row.process.timing, panelMs:row.panelMs, firstReviewMs:row.firstReviewMs,
          restoreMs:row.restoreMs, restoreShellMs:row.restoreProcess?.timing.powershellMs,
        }));
      }
      if (!row.passed) process.exitCode = 1;
    }
    try {
      const sum = createHash("sha256");
      for await (const chunk of createReadStream(join(env,"models/ner-cn-v3/model_int8pc.onnx"))) sum.update(chunk);
      build.modelHash = sum.digest("hex");
    } catch { build.modelHash = null; }
  }
  const rows = report.runs.flatMap(r => r.rows);
  const checks = [...rows.map(r => r.passed), ...report.runs.map(r => r.studio.empty),
    ...report.runs.filter(r => r.desktop).map(r => r.desktop.passed)];
  report.failures = checks.filter(pass => !pass).length;
  report.passed = checks.length - report.failures;
  writeFileSync(join(out,"report.json"), JSON.stringify(report,null,2)+"\n",{flag:"wx"});
  writeFileSync(join(out,"结果.txt"), "\uFEFF"+summary.join("\r\n")+"\r\n",{flag:"wx"});
  console.log("\n通过 "+report.passed+"，未通过 "+report.failures+"。结果和已验合成副本保存在本次新建目录。");
  if (process.argv.includes("--interactive")) console.log(out);
}
main().catch(() => {
  console.error("未能完成复验，请确认测试包已完整解压到可写目录、程序完整且磁盘空间充足。");
  process.exitCode = 1;
});
