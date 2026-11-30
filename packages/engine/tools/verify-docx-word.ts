// Ticket-4 acceptance: open the sanitized docx in real Word via COM and check
// the layout-trace-free contract end to end. Machine assertions (structure
// counts, zip re-parse, text round-trip, cleanup numbers) live in
// test/docx-writeback.test.ts; this script adds the Word-native view:
//   - Documents.Open succeeds on the sanitized package (no repair prompt path)
//   - Comments.Count / Revisions.Count == 0 (original carries 1 + tracked del)
//   - Tables.Count / Paragraphs.Count identical to the original
//   - Word-visible text carries the masks and none of the original surfaces
// One Word instance per file: Word COM on this host is unstable when opening
// two documents in one instance (RPC channel dies mid-run, 0x800706Bx), so
// each file is probed in its own instance; Quit failures after successful
// data collection are recorded but not fatal. Exit 0 on pass, 1 on failure.
// Synthetic material only.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

import JSZip from "jszip";

import { createEngine, scrubDocxBuffer } from "../src/index.ts";

const W_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const PHONE = "13812345678";
const PHONE_HIDDEN = "13900139000";
const ID = "110105199003074210";

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>` +
  `<w:p><w:r><w:t>原告张伟，联系电话</w:t></w:r>` +
  `<w:r><w:t>138</w:t></w:r><w:r><w:t>1234</w:t></w:r><w:r><w:t>5678</w:t></w:r>` +
  `<w:r><w:t>，证件号</w:t></w:r><w:r><w:t>${ID}</w:t></w:r>` +
  `<w:r><w:t>，地址A&amp;B路1号。</w:t></w:r></w:p>` +
  `<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4153"/></w:tabs></w:pPr>` +
  `<w:r><w:t>案号</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>（2026）海民初1024号。</w:t></w:r></w:p>` +
  `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>邮箱test.user@example.com</w:t></w:r></w:p></w:tc>` +
  `<w:tc><w:p><w:r><w:t>备用手机13900011222</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
  `<w:p><w:del w:id="1" w:author="审阅者" w:date="2026-01-01T00:00:00Z">` +
  `<w:r><w:delText>已撤销段落：另一手机号${PHONE_HIDDEN}</w:delText></w:r></w:del>` +
  `<w:r><w:t>结尾段落。</w:t></w:r></w:p>` +
  `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>批注锚定段。</w:t></w:r>` +
  `<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="a3"/></w:rPr>` +
  `<w:commentReference w:id="0"/></w:r></w:p>` +
  `</w:body></w:document>`;

const COMMENTS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments ${W_NS}><w:comment w:id="0" w:author="审阅者" w:date="2026-01-01T00:00:00Z" w:initials="sh"><w:p><w:r><w:t>批注内容：核对张伟证件信息</w:t></w:r></w:p></w:comment></w:comments>`;

const SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${W_NS}><w:trackChanges/><w:defaultTabStop w:val="420"/></w:settings>`;

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` +
  `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
  `</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
  `<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`;

async function buildOriginal(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", ROOT_RELS_XML);
  zip.file("word/document.xml", DOCUMENT_XML);
  zip.file("word/comments.xml", COMMENTS_XML);
  zip.file("word/settings.xml", SETTINGS_XML);
  zip.file("word/_rels/document.xml.rels", DOC_RELS_XML);
  return zip.generateAsync({ type: "uint8array" });
}

function parsePsJson(proc: { stdout: string | undefined; stderr: string | undefined }): Record<string, unknown> {
  const stdout = (proc.stdout ?? "").trim();
  const jsonLine = stdout.split("\n").findLast((l) => l.startsWith("{"));
  if (jsonLine === undefined) {
    return { opened: false, error: `no_ps_json: ${(proc.stderr ?? "").trim().slice(0, 300)}` };
  }
  try {
    return JSON.parse(jsonLine) as Record<string, unknown>;
  } catch (error) {
    return {
      opened: false,
      error: `ps_json_parse: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

interface WordProbe {
  counts: boolean;
  text?: Record<string, string>;
}

function probeInWord(label: string, path: string, probe: WordProbe): Record<string, unknown> {
  const countLines = `
  $result.paras = $doc.Paragraphs.Count
  $result.tables = $doc.Tables.Count
  $result.comments = $doc.Comments.Count
  $result.revisions = $doc.Revisions.Count`;
  const textLines = probe.text === undefined
    ? ""
    : Object.entries(probe.text)
        .map(
          ([alias, needle]) =>
            `  $result.${alias} = $text.Contains('${needle.replace(/'/g, "''")}')`,
        )
        .join("\n");
  const readText = probe.text === undefined ? "" : "  $text = $doc.Content.Text\n";
  const ps = `
$ErrorActionPreference = 'Stop'
$result = @{ label='${label}'; opened=$false }
$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  try { $word.DisplayAlerts = 0 } catch {}
  $doc = $word.Documents.Open('${path.replace(/\\/g, "\\\\")}', $false, $true)
${probe.counts ? countLines : ""}
${readText}${textLines}
  $doc.Close($false)
  $result.opened = $true
} catch {
  $result.error = [string]$_.Exception.Message
} finally {
  if ($word -ne $null) { try { $word.Quit() } catch { $result.quitError = 'quit_failed' } }
}
$result | ConvertTo-Json -Compress
`;
  const proc = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    timeout: 120000,
  });
  return { label, ...parsePsJson(proc) };
}

async function main(): Promise<void> {
  const original = await buildOriginal();

  const engine = createEngine({ mode: "partial", ner: false });
  let result;
  try {
    // The comment cleanup is a ticket-13 switch (default OFF = kept state,
    // covered by test/docx-parts.test.ts). This script is the ticket-4
    // acceptance face ("delText/清批注 + layout trace-free in Word"), so it
    // opts into the removal switch to exercise that face end to end in Word.
    result = await scrubDocxBuffer(original, engine, { removeComments: true });
  } finally {
    await engine.dispose();
  }

  const dir = mkdtempSync(join(tmpdir(), "docx-word-check-"));
  const originalPath = join(dir, "fixture-original.docx");
  const sanitizedPath = join(dir, "fixture-sanitized.docx");
  writeFileSync(originalPath, Buffer.from(original));
  writeFileSync(sanitizedPath, Buffer.from(result.docx));

  const originalProbe = probeInWord("original", originalPath, {
    counts: true,
    text: { origTextHasPhone: PHONE },
  });
  const sanitizedProbe = probeInWord("sanitized", sanitizedPath, {
    counts: true,
    text: {
      textHasMask: "138****5678",
      textHasIdMask: "110105********4210",
      textHasPhone: PHONE,
      textHasHiddenPhone: PHONE_HIDDEN,
    },
  });
  rmSync(dir, { recursive: true, force: true });

  const word = { sanitized: sanitizedProbe, original: originalProbe };
  const checks: Array<[string, boolean]> = [];
  checks.push(["word_opened_original", originalProbe.opened === true]);
  checks.push(["word_opened_sanitized", sanitizedProbe.opened === true]);
  if (originalProbe.opened === true && sanitizedProbe.opened === true) {
    checks.push(["tables_equal", sanitizedProbe.tables === originalProbe.tables]);
    checks.push(["paragraphs_equal", sanitizedProbe.paras === originalProbe.paras]);
    checks.push([
      "comments_cleared",
      sanitizedProbe.comments === 0 && originalProbe.comments === 1,
    ]);
    checks.push([
      "revisions_cleared",
      sanitizedProbe.revisions === 0 && originalProbe.revisions >= 1,
    ]);
    checks.push(["text_has_mask", sanitizedProbe.textHasMask === true]);
    checks.push(["text_has_id_mask", sanitizedProbe.textHasIdMask === true]);
    checks.push(["text_original_phone_absent", sanitizedProbe.textHasPhone === false]);
    checks.push(["text_hidden_phone_absent", sanitizedProbe.textHasHiddenPhone === false]);
    checks.push(["original_kept_for_compare", originalProbe.origTextHasPhone === true]);
  }

  const pass = checks.every(([, ok]) => ok);
  process.stdout.write(
    `${JSON.stringify({ pass, checks, word, writeback: result.writeback }, null, 2)}\n`,
  );
  process.exit(pass ? 0 : 1);
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `word check failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
