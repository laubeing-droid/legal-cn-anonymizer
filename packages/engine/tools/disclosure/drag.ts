// Only an in-memory synthetic Chromium page. Never reads a real file,
// system clipboard, live browser session, display, or microphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { distribution } from "./codec.ts";
import { PDFDocument } from "@cantoo/pdf-lib";
const require = createRequire(resolve(process.env.LCA_BROWSER_DEPS ?? ".", "package.json"));
const browser = await require("playwright-core").chromium.launch({
  executablePath: process.env.LCA_CHROMIUM ?? "/usr/bin/chromium",
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
let network = 0;
page.on("request", () => network++);
const delays: number[] = [],
  events: { phase: string; handle: string; x: number; y: number }[] = [];
let bytes = 0;
await page.exposeFunction("receiver", (wire: string) => {
  const b = Buffer.from(wire);
  const data = JSON.parse(b.toString());
  assert.deepEqual(Object.keys(data).sort(), ["control", "handle", "phase", "x", "y"]);
  assert.ok(["pick", "over", "drop", "cancel"].includes(data.phase));
  assert.equal(data.control, "load");
  assert.ok(/^[a-f0-9]{32}$/.test(data.handle));
  assert.ok([data.x, data.y].every((n) => Number.isInteger(n) && n >= 0 && n <= 100));
  assert.ok(!/[\u4e00-\u9fff]|\.pdf|file:|text\/|base64|title|path/i.test(wire));
  bytes += b.length;
  events.push(data);
  return { action: data.phase, ref: data.handle };
});
let stage = "fixture";
try {
  await page.setContent(`<!doctype html><style>button{display:block;margin:30px;width:180px;height:75px}#target{position:absolute;left:400px;top:60px;width:300px;height:200px;border:1px solid}</style><title>甲案 私有目录</title>
 <button id="a" aria-label="甲案 证据.pdf" draggable="true">证据.pdf</button>
 <button id="b" aria-label="乙案 证据.pdf" draggable="true">证据.pdf</button>
 <main id="target">拖到此处</main><output></output>`);
  const cdp = await page.context().newCDPSession(page);
  const ax = JSON.stringify(await cdp.send("Accessibility.getFullAXTree"));
  assert.ok(ax.includes("甲案") && ax.includes("乙案"));
  const docs: Record<string, string> = {};
  for (const id of ["a", "b"]) {
    const doc = await PDFDocument.create();
    doc.addPage([160, 100]).drawText("Synthetic " + id, { x: 12, y: 55, size: 14 });
    docs[id] = await doc.saveAsBase64();
  }
  assert.notEqual(docs.a, docs.b);
  await page.evaluate((samples: Record<string, string>) => {
    const w = window as any;
    const target = document.getElementById("target")!;
    const files = new Map(
      ["a", "b"].map((id) => [
        id,
        new File([Uint8Array.from(atob(samples[id]!), (s) => s.charCodeAt(0))], "证据.pdf", {
          type: "application/pdf",
        }),
      ]),
    );
    const tokens = new Map<string, string>();
    let key = "",
      over = false,
      dropped = false;
    const state = (w.trial = {
      read: [] as string[],
      bypass: 0,
      stale: 0,
      times: [] as number[],
      queue: [] as Promise<unknown>[],
      local: 0,
      esc: 0,
      validReplies: 0,
      authorized: true,
    });
    function send(phase: string, event: DragEvent) {
      if (!state.authorized) return;
      const rect = target.getBoundingClientRect();
      const limit = (n: number) => Math.min(100, Math.max(0, Math.round(100 * n)));
      const packet = {
        phase,
        control: "load",
        handle: key,
        x: limit((event.clientX - rect.left) / rect.width),
        y: limit((event.clientY - rect.top) / rect.height),
      };
      const t = performance.now(),
        current = key;
      state.queue.push(
        w.receiver(JSON.stringify(packet)).then((reply: any) => {
          state.times.push(performance.now() - t);
          // This response carries no file, path or authority to open arbitrary files.
          if (reply.ref === current && reply.action === phase) state.validReplies++;
        }),
      );
    }
    for (const id of ["a", "b"]) {
      const button = document.getElementById(id)!;
      button.addEventListener("dragstart", (e) => {
        state.local++;
        key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
          v.toString(16).padStart(2, "0"),
        ).join("");
        tokens.set(key, id);
        dropped = over = false;
        const t = e.dataTransfer!;
        const path = "模拟/" + id + "/证据.pdf";
        t.setData("text/plain", path);
        t.setData("text/uri-list", "file:///" + path);
        t.setData("text/html", "<b>" + path + "</b>");
        t.setData("application/x-synthetic", key);
        // Positive control. Forwarding generic fields or the file would reveal them.
        if (
          t.getData("text/plain").includes("证据") &&
          t.getData("text/html").includes("证据") &&
          t.getData("text/uri-list").includes("证据")
        )
          state.bypass++;
        send("pick", e);
      });
      button.addEventListener("dragend", (e) => {
        if (!dropped) {
          state.esc++;
          send("cancel", e);
        }
        tokens.delete(key);
        if (!tokens.has(key)) state.stale++;
      });
    }
    target.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (!over) {
        send("over", e);
        over = true;
      }
    });
    target.addEventListener("drop", (e) => {
      e.preventDefault();
      const lookup = e.dataTransfer!.getData("application/x-synthetic");
      const id = tokens.get(lookup);
      if (!id || lookup !== key) return;
      dropped = true;
      const binary = files.get(id)!;
      state.queue.push(
        binary.arrayBuffer().then((data) => {
          const raw = atob(samples[id]!);
          state.read.push(
            data.byteLength === raw.length && new Uint8Array(data).every((v, i) => v === raw.charCodeAt(i))
              ? id
              : "wrong",
          );
          document.querySelector("output")!.textContent = binary.name;
        }),
      );
      send("drop", e);
    });
    w.finish = async () => {
      await Promise.all(state.queue);
      return { ...state, queue: undefined };
    };
  }, docs);
  const perform = async (id: string, esc: boolean) => {
    const source = await page.locator("#" + id).boundingBox();
    await page.mouse.move(source.x + 40, source.y + 24);
    await page.mouse.down();
    await page.mouse.move(385, 120, { steps: 7 });
    await page.mouse.move(512, 154, { steps: 4 });
    await page.mouse.move(520, 160);
    if (esc) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  stage = "first case";
  await perform("a", false);
  stage = "second case cancelled";
  await perform("b", true);
  stage = "same filename";
  await perform("b", false);
  stage = "sharing stopped";
  await page.evaluate(() => {
    (window as any).trial.authorized = false;
  });
  await perform("a", false);
  stage = "recipient";
  const result = await page.evaluate(async () => await (window as any).finish());
  assert.deepEqual(result.read, ["a", "b", "a"]);
  assert.equal(result.esc, 1);
  assert.equal(result.stale, 4);
  assert.equal(result.bypass, 4);
  assert.equal(network, 0);
  assert.equal(result.validReplies, events.length);
  assert.deepEqual(
    events.map((e) => e.phase),
    ["pick", "over", "drop", "pick", "over", "cancel", "pick", "over", "drop"],
  );
  assert.equal(new Set(events.map((e) => e.handle)).size, 3);
  assert.ok(
    events.filter((e) => e.phase === "drop").every((e) => e.x! > 0 && e.x! < 100 && e.y! > 0 && e.y! < 100),
  );
  delays.push(...result.times.map((t: number) => +t.toFixed(3)));
  console.log(
    JSON.stringify(
      {
        synthetic: true,
        driver: "chromium",
        attempts: result.local,
        distinctSyntheticPDFs: Object.keys(docs).length,
        correctLocalDrops: result.read.length,
        cancels: result.esc,
        controlPackets: events.length,
        controlBytes: bytes,
        uniqueEphemeralHandles: 3,
        expiredAfterDrag: result.stale,
        visibleInLocalAccessibility: true,
        visibleInLocalDragTypes: result.bypass,
        attachmentBytesAtReceiver: 0,
        network,
        roundtripMs: distribution(delays),
      },
      null,
      2,
    ),
  );
} catch {
  console.error("Synthetic drag failed", stage);
  process.exitCode = 1;
} finally {
  await browser.close();
}
