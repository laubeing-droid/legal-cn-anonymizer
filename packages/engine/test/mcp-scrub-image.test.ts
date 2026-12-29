// Ticket F15 acceptance (owner ruling 59 = the MCP face takes images): the
// pii_scrub_image entry over SYNTHETIC material only — text rendered to PNG
// with the in-repo NotoSansSC font plus a zxing-generated QR composited on
// the page. The kills are measured, never assumed: after the scrub an
// actual OCR pass finds no original text on the output and an actual decode
// attempt (generous recall knobs, ticket-20 convention) finds no symbol.
// The content-hash handle discipline and the counts-only response face are
// asserted: no original surface, no geometry, no vault path anywhere in a
// response; the full receipts (geometry + codes) stay vault-side.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import sharp from "sharp";
import { readBarcodes } from "zxing-wasm/reader";
import { writeBarcode } from "../tools/local-barcode-writer.ts";
import { OcrSession } from "../src/ocr/pipeline.ts";
import { createMcpCore, imageHandleFor, resolveWorkspaceImage, type McpCore } from "../src/index.ts";
import {findJobRecord} from '../src/mcp/jobs.ts';
import {verifyReviewApproval} from '../src/review/approval.ts';

// Ticket F7: the font master lives under models/ (model-release channel
// asset) — registered from the master copy directly (canvas glyph rendering).
const FONT_PATH = fileURLToPath(
  new URL("../../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", import.meta.url),
);
GlobalFonts.registerFromPath(FONT_PATH, "NotoSansSC");

// Synthetic surfaces (invented values; the id carries a valid GB 11643 check
// digit because the merged canon enforces the checksum).
const PHONE = "13812345678";
const ID = "110105199003074210";
const QR_PAYLOAD = "SYN-F15-律隐合成-QR-XYZ789";

async function qrPng(scale = 4): Promise<Buffer> {
  const w = await writeBarcode(QR_PAYLOAD, { format: "QRCode", scale });
  assert.equal(w.error, "", `QR writer error: ${w.error}`);
  assert.ok(w.image !== null, "QR writer returned no image");
  return Buffer.from(await new Uint8Array(await w.image.arrayBuffer()));
}

/** Synthetic page: two text lines of rule-detectable PII + a pasted QR. */
async function syntheticPage(): Promise<Buffer> {
  const W = 1000;
  const H = 380;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000000";
  ctx.font = "36px NotoSansSC";
  ctx.fillText(`联系电话${PHONE}`, 40, 80);
  ctx.fillText(`证件号${ID}`, 40, 170);
  const page = await sharp(canvas.toBuffer("image/png"))
    .composite([{ input: await qrPng(), left: 720, top: 220 }])
    .png()
    .toBuffer();
  return page;
}

function tempVault(): string {
  return mkdtempSync(join(tmpdir(), "lca-mcp-img-"));
}

function makeCore(vault: string, ner = false): McpCore {
  return createMcpCore({ vaultRoot: vault, ner });
}

interface CallResult {
  isError: boolean;
  payload: any;
  text: string;
}

async function call(core: McpCore, name: string, args?: Record<string, unknown>): Promise<CallResult> {
  const result = await core.callTool(name, args);
  return {
    isError: result.isError === true,
    payload: JSON.parse(result.content[0]!.text),
    text: result.content[0]!.text,
  };
}

async function ocrTextOf(image: Uint8Array): Promise<string> {
  const session = await OcrSession.create();
  try {
    const result = await session.ocrImage(image);
    return result.text;
  } finally {
    await session.dispose();
  }
}

async function decodeAttempt(image: Uint8Array): Promise<number> {
  // Generous recall knobs — the "undecodable" claim is measured, never
  // assumed (ticket-20 convention).
  const result = await readBarcodes(image, {
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
  });
  return result.length;
}

/** Actual HTTP operator mechanism; this test does not claim browser UI use.
 * The separate SDK/IAB process probe records the real browser interaction. */
async function reviewAndReceive(core:McpCore,payload:any,page:Uint8Array,vault:string){
 assert.equal(payload.schemaVersion,'pii-scrub-image-v2');assert.equal(payload.state,'reviewing');assert.equal(payload.deliveryAvailable,false);assert.equal('document'in payload,false);assert.ok(payload.reviewUrl);
 const early=await call(core,'pii_receive_sanitized_document',{jobId:payload.jobId});assert.equal(early.isError,true);assert.equal(early.payload.error.code,'job_not_ready');
 const url=payload.reviewUrl,origin=new URL(url).origin,state=await(await fetch(url+'api/state')).json(),post=(route:string,body:unknown)=>fetch(url+'api/'+route,{method:'POST',headers:{origin,'x-lca-review':'1','content-type':'application/json'},body:JSON.stringify(body)});
 assert.ok(state.pages[0].boxes.filter((box:any)=>box.kind==='ocr').length>=2);assert.ok(state.pages[0].boxes.some((box:any)=>box.kind==='barcode'));
 await fetch(url+'api/page?page=0&view=original');await fetch(url+`api/page?page=0&revision=${state.pages[0].revision}`);assert.equal((await post('decision',{op:'confirm',page:0,revision:state.pages[0].revision})).status,200);
 const applied=await post('apply',{});assert.equal(applied.status,200,JSON.stringify(await applied.json()));
 const resumed=await call(core,'pii_resume_task',{jobId:payload.jobId});assert.equal(resumed.isError,false);assert.equal(resumed.payload.state,'sanitized');
 const received=await call(core,'pii_receive_sanitized_document',{jobId:payload.jobId});assert.equal(received.isError,false);const bytes=Buffer.from(received.payload.document.imageBase64,'base64');assert.equal(createHash('sha256').update(bytes).digest('hex'),received.payload.outputSha256);assert.equal(received.payload.document.mediaType,'image/png');
 const {record}=findJobRecord(vault,payload.jobId);const approval=verifyReviewApproval(vault,page,bytes,undefined,record.matterId),plan=JSON.parse(approval.body.plan!);assert.equal(plan.verification.status,'pass');assert.equal(plan.verification.productionQualification,false);assert.equal(plan.pages[0].confirmedRevision,plan.pages[0].revision);assert.equal(plan.verification.reports[0].initial.primaryNer.available,true);
 const duplicate=await call(core,'pii_receive_sanitized_document',{jobId:payload.jobId});assert.equal(duplicate.payload.error.code,'job_already_received');return bytes;
}

test('pii_scrub_image base64: real NER, local signed review before one PNG receive; measured OCR and QR removal',async()=>{
 const vault=tempVault(),core=makeCore(vault,true);
 try{const page=await syntheticPage(),result=await call(core,'pii_scrub_image',{matterId:'img1',mode:'full',imageBase64:page.toString('base64')});assert.equal(result.isError,false,result.text);for(const value of[PHONE,ID,QR_PAYLOAD,vault,'"boxes"','"imageBase64"'])assert.equal(result.text.includes(value),false);
 const output=await reviewAndReceive(core,result.payload,page,vault),ocr=await ocrTextOf(output);assert.equal(ocr.includes(PHONE),false);assert.equal(ocr.includes(ID),false);assert.equal(await decodeAttempt(output),0);
 }finally{await core.close();rmSync(vault,{recursive:true,force:true});}
});

test('pii_scrub_image workspace: real primary NER, immutable original, persisted signed plan and no early binary',async()=>{
 const vault=tempVault(),core=makeCore(vault,true);
 try{const page=await syntheticPage(),workspace=join(vault,'mcp','workspace');mkdirSync(workspace,{recursive:true});const source=join(workspace,'synthetic.png');writeFileSync(source,page);const registered=resolveWorkspaceImage(vault);assert.equal(imageHandleFor(registered.sha256),registered.handle);
 const result=await call(core,'pii_scrub_image',{matterId:'img2',mode:'full',imageRef:registered.handle});assert.equal(result.isError,false,result.text);assert.equal(result.text.includes(PHONE),false);assert.equal(result.text.includes(QR_PAYLOAD),false);
 const output=await reviewAndReceive(core,result.payload,page,vault);assert.equal(await decodeAttempt(output),0);assert.equal((await ocrTextOf(output)).includes(PHONE),false);assert.equal(readFileSync(source).equals(page),true);const {record}=findJobRecord(vault,result.payload.jobId);assert.equal(record.mediaKind,'image');assert.equal(record.state,'delivered');assert.ok(existsSync(join(vault,'matters','img2','jobs',`${record.jobId}.review-plan.json`)));
 }finally{await core.close();rmSync(vault,{recursive:true,force:true});}
});
test("pii_scrub_image named errors: mutual exclusion, unknown/ambiguous/empty workspace, unreadable, off-format", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const page = await syntheticPage();
    const base64 = Buffer.from(page).toString("base64");

    // Both inputs at once = named rejection, never a guess.
    const both = await call(core, "pii_scrub_image", { matterId: "img3", imageBase64: base64, imageRef: "img_0123456789abcdef" });
    assert.equal(both.isError, true);
    assert.equal(both.payload.error.code, "bad_argument");

    // Neither input + empty workspace = named emptiness.
    const neither = await call(core, "pii_scrub_image", { matterId: "img3" });
    assert.equal(neither.isError, true);
    assert.equal(neither.payload.error.code, "workspace_image_empty");

    // Unknown handle = named.
    mkdirSync(join(vault, "mcp", "workspace"), { recursive: true });
    writeFileSync(join(vault, "mcp", "workspace", "a.png"), page);
    writeFileSync(join(vault, "mcp", "workspace", "b.png"), page);
    const ambiguous = await call(core, "pii_scrub_image", { matterId: "img3" });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.payload.error.code, "workspace_image_ambiguous");

    const unknown = await call(core, "pii_scrub_image", { matterId: "img3", imageRef: "img_ffffffffffffffff" });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.payload.error.code, "workspace_image_not_found");

    // Malformed handle = named (handle shape is part of the discipline).
    const malformed = await call(core, "pii_scrub_image", { matterId: "img3", imageRef: "../../../etc/passwd" });
    assert.equal(malformed.isError, true);
    assert.equal(malformed.payload.error.code, "workspace_image_not_found");

    // Undecodable bytes = named at the outer boundary.
    const junk = await call(core, "pii_scrub_image", {
      matterId: "img3",
      imageBase64: Buffer.from("this is not an image", "utf8").toString("base64"),
    });
    assert.equal(junk.isError, true);
    assert.equal(junk.payload.error.code, "image_unreadable");

    // Off-format container (TIFF) = named, ticket-9 scope is jpg/png.
    const tiff = await sharp(await syntheticPage()).tiff().toBuffer();
    const offFormat = await call(core, "pii_scrub_image", {
      matterId: "img3",
      imageBase64: Buffer.from(tiff).toString("base64"),
    });
    assert.equal(offFormat.isError, true);
    assert.equal(offFormat.payload.error.code, "image_unsupported_format");
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test("pii_get_capabilities: inputFormat declares utf8-text AND image (ticket F15 ②)", async () => {
  const vault = tempVault();
  const core = makeCore(vault);
  try {
    const { payload } = await call(core, "pii_get_capabilities");
    assert.ok(
      Array.isArray(payload.inputFormat) && payload.inputFormat.includes("utf8-text") && payload.inputFormat.includes("image"),
      `inputFormat=${JSON.stringify(payload.inputFormat)}`,
    );
    const names = core.listTools().map((tool) => tool.name);
    assert.ok(names.includes("pii_scrub_image"), "pii_scrub_image must be listed");
    const tool = core.listTools().find((tool) => tool.name === "pii_scrub_image")!;
    const schema = tool.inputSchema as { required: string[]; properties: Record<string, unknown> };
    assert.deepEqual(schema.required, ["matterId"]);
    assert.ok("imageBase64" in schema.properties && "imageRef" in schema.properties);
  } finally {
    await core.close();
    rmSync(vault, { recursive: true, force: true });
  }
});
