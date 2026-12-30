import { openStudioDraft } from "./draft.ts";
import type { DocxImageReview } from "./docx-images.ts";
import type { ReviewSession } from "./session.ts";
import type { ImageMaskBox } from "../writeback/image.ts";

type Embedded = { index: number; part: string; width: number; height: number; boxes: ImageMaskBox[] };
type Draft = { text: ReturnType<ReviewSession["protectionDraft"]>; images: Embedded[] };

export function textDraft(root: string, edition: string | undefined, session: ReviewSession,
                          headings?: readonly {start:number; end:number}[], images?: DocxImageReview) {
  const store = openStudioDraft(root, session.matterId, edition, "text");
  if (!store) return;
  let note = "", pending = false;
  const check = "请重新核对，保留、确认和签署需另行决定。";
  try {
    const saved = store.load() as Draft | undefined;
    if (saved) {
      pending = true;
      let {restored, skipped} = session.recoverProtection(saved.text, headings);
      const pages = images?.snapshot().images;
      for (const item of saved.images) {
        const page = pages?.[item.index];
        if (!images || !page || page.part !== item.part || page.width !== item.width || page.height !== item.height) {
          skipped += item.boxes.length;
          continue;
        }
        for (const box of item.boxes) {
          images.decision({ op:"add", image:item.index, revision:page.revision++, box });
          restored++;
        }
      }
      if (restored || skipped) note = `已恢复 ${restored} 处补遮。` +
        (skipped ? `${skipped} 处与本次识别冲突，未恢复。` : "") + check;
    }
  } catch {
    pending = true;
    note = "未能完整恢复补遮，请对照原件逐处检查。";
  }
  return {
    get note() { return note; },
    save() {
      try {
        const text = session.protectionDraft();
        const pages = (images?.snapshot().images ?? []).map(({index, part, width, height, boxes}) => ({
          index, part, width, height, boxes: boxes.filter(b => b.kind === "manual" && b.decision === "mask")
            .map(({shape,x,y,width,height}) => ({shape,x,y,width,height})),
        })).filter(item => item.boxes.length);
        const count = text.edits.length + text.masks.length + text.erasures.length +
          pages.reduce((n,p) => n + p.boxes.length, 0);
        if (count) store.save({text, images: pages} satisfies Draft);
        else if (pending) store.clear();
        pending = count > 0;
        note = count ? `已在本机暂存 ${count} 处补遮。重开后需重新核对。` : "";
      } catch {
        note = "补遮暂存失败。请勿退出，检查本机可用空间和写入权限。";
      }
    },
  };
}
