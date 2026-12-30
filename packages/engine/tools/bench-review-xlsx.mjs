import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
const imp = (path) => import(pathToFileURL(resolve(path)));
const { createEngine, CodeLedger, ReviewSession, ReviewArchive } = await imp("src/index.ts");
const { prepareDocumentReview } = await imp("src/review/document.ts");
const ExcelJS = (await imp("node_modules/exceljs/excel.js")).default;
let t = performance.now(),
  cpu = process.cpuUsage();
function elapsed(stage, extra = {}) {
  const d = process.cpuUsage(cpu);
  console.log(
    JSON.stringify({
      stage,
      ms: Math.round(performance.now() - t),
      cpu: Math.round((d.user + d.system) / 1000),
      rss: Math.round(process.memoryUsage().rss / 1048576),
      ...extra,
    }),
  );
  t = performance.now();
  cpu = process.cpuUsage();
}
const ledger = new CodeLedger("performance"),
  engine = createEngine({ ledger });
for (const stage of ["cold", "warm"]) {
  const x = await engine.detectText("原告合成样本，社会保险纠纷。");
  if (!x.ner.available) throw Error(x.ner.reason);
  elapsed(stage);
}
const rows = Number(process.argv[2]) || 3000;
const w = new ExcelJS.Workbook(),
  sh = w.addWorksheet("样本");
sh.addRow(["当事对象", "联系方式", "日期", "金额", "备注"]);
for (let i = 0; i < rows; i++)
  sh.addRow(["合成样本" + i, "" + (13900000000 + i), "2026年2月1日", i + 100 + "元", "履行完毕"]);
const buffer = await w.xlsx.writeBuffer();
elapsed("sheet-generate");
const doc = await prepareDocumentReview(buffer, engine, ledger, "xlsx");
elapsed("sheet-parse");
const detection = await doc.detect((t, o) => {
  console.log("detect", t.length, o?.regions?.length);
  return engine.detectText(t, o);
});
if (!detection.ner.available) throw Error(detection.ner.reason);
const digest = createHash("sha256")
  .update(
    JSON.stringify(
      detection.spans.map((x) => [x.start, x.end, x.type, x.track, x.provenance, x.score, x.entropy]),
    ),
  )
  .digest("hex");
elapsed("sheet-detect", { spans: detection.spans.length, digest, ner: detection.nerMeta });
const session = new ReviewSession({
  text: doc.text,
  mode: "alias",
  detection,
  ledger,
  archive: ReviewArchive.loadOrCreate(null, "performance"),
});
const s = session.snapshot();
elapsed("sheet-session", { groups: s.groups.length });
const plan = session.buildPlan();
elapsed("sheet-plan");
if (process.argv[3] === "render") {
  const result = await doc.render(plan);
  elapsed("sheet-render", { length: result.bytes.length });
}
await engine.dispose();
