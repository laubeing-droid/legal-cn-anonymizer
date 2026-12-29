// ExcelJS serializes every picture's a:xfrm as four zeroes, even when the
// cell anchor is intact. Reconstruct only these four numeric DrawingML
// coordinates. Do not transplant the source XML, labels or relationships.
import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { sheetImageLayout } from "../review/recipient.ts";

const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const sheet = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const empty = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm>';

function unsupported(): never {
  throw new Error("xlsx_payload_visual_review_required");
}

function number(value?: string): number {
  if (!value || !/^(0|[1-9]\d{0,13})$/.test(value) || Number(value) > 27273042316900) unsupported();
  return Number(value);
}

function transforms(xml: string): string[] {
  const parser = new SaxesParser({ xmlns: true });
  const result: string[] = [];
  const stack: string[] = [];
  let inside = false, pictures = 0;
  let offset: [number, number] | undefined;
  let extent: [number, number] | undefined;
  parser.on("doctype", unsupported);
  parser.on("error", unsupported);
  parser.on("opentag", tag => {
    const { local, uri, attributes } = tag;
    if (inside) {
      if (uri !== drawing || stack.at(-1) !== "xfrm" || Object.keys(attributes).length !== 2) unsupported();
      if (local === "off" && !offset) offset = [number(attributes.x?.value), number(attributes.y?.value)];
      else if (local === "ext" && offset && !extent)
        extent = [number(attributes.cx?.value), number(attributes.cy?.value)];
      else unsupported();
    } else if (local === "xfrm") {
      if (uri !== drawing || Object.keys(attributes).length ||
          !/^wsDr\/(one|two)CellAnchor\/pic\/spPr$/.test(stack.join("/"))) unsupported();
      inside = true;
      offset = extent = undefined;
    } else if (local === "pic") {
      if (uri !== sheet) unsupported();
      pictures++;
    }
    stack.push(local);
  });
  parser.on("closetag", () => {
    if (stack.pop() !== "xfrm") return;
    if (!offset || !extent || (!extent[0] || !extent[1]) && [...offset, ...extent].some(Boolean)) unsupported();
    result.push(`<a:xfrm><a:off x="${offset[0]}" y="${offset[1]}"/><a:ext cx="${extent[0]}" cy="${extent[1]}"/></a:xfrm>`);
    inside = false;
  });
  parser.write(xml).close();
  if (!pictures || result.length !== pictures) unsupported();
  return result;
}

export async function restorePictureTransforms(source: JSZip, output: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(output);
  const expected = await sheetImageLayout(source);
  if (await sheetImageLayout(zip) === expected) return output;
  for (const path of Object.keys(source.files).filter(name => /^xl\/drawings\/drawing\d+\.xml$/.test(name))) {
    const replacements = transforms(await source.file(path)!.async("string"));
    const part = zip.file(path) ?? unsupported();
    const segments = (await part.async("string")).split(empty);
    if (segments.length !== replacements.length + 1) unsupported();
    zip.file(path, segments.map((s, i) => s + (replacements[i] ?? "")).join(""));
  }
  // Existing checks on image bytes and the final, reviewed package still
  // run. A changed relationship, cell offset, anchor or ordering is fatal.
  if (await sheetImageLayout(zip) !== expected) unsupported();
  return zip.generateAsync({ type: "uint8array" });
}
