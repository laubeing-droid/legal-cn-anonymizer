import type { ImageMaskBox } from '../writeback/image.ts';
import type { VisualBox } from './visual.ts';
import type { openStudioDraft } from './draft.ts';

type Store = NonNullable<ReturnType<typeof openStudioDraft>>;
type Page = { digest: string; width: number; height: number; boxes: VisualBox[] };
type Entry = { page: number; digest: string; width: number; height: number; boxes: ImageMaskBox[] };
type Draft = { schema: 'manual-boxes-v1'; inputSha256: string; pageCount: number; pages: Entry[] };

export function validManualBox(box: ImageMaskBox, width: number, height: number) {
  return box?.shape === 'rect' && [box.x, box.y, box.width, box.height].every(Number.isFinite)
    && box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0
    && box.x + box.width <= width && box.y + box.height <= height;
}

// The signed edition binds settings and recipient. Only positive manual
// additions can be replayed. Raster identity is checked after fresh detection.
export class VisualDraft {
  #store: Store;
  #source: string;
  #count: number;
  #pages = new Map<number, Entry>();
  #restored = 0;
  #invalid = false;
  #skipped: number[] = [];
  #writeFailed = false;
  #saved = false;

  constructor(store: Store, inputSha256: string, pageCount: number) {
    this.#store = store;
    this.#source = inputSha256;
    this.#count = pageCount;
    try {
      const draft = store.load() as Draft | undefined;
      if (draft === undefined) return;
      if (draft.schema !== 'manual-boxes-v1' || draft.inputSha256 !== inputSha256
        || draft.pageCount !== pageCount || !Array.isArray(draft.pages)) throw Error('visual_draft_invalid');
      for (const entry of draft.pages) {
        const { page, digest, width, height, boxes } = entry;
        if (!Number.isSafeInteger(page) || page < 0 || page >= pageCount || this.#pages.has(page)
          || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)
          || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
          || !Array.isArray(boxes) || !boxes.every(box => validManualBox(box, width, height)
            && Object.keys(box).length === 5)) throw Error('visual_draft_invalid');
        this.#pages.set(page, { page, digest, width, height, boxes });
      }
    } catch {
      this.#pages.clear();
      this.#invalid = true;
    }
  }

  restore(index: number, page: Page): ImageMaskBox[] {
    const entry = this.#pages.get(index);
    if (!entry) return [];
    if (entry.digest !== page.digest || entry.width !== page.width || entry.height !== page.height) {
      this.#skipped.push(index + 1);
      this.#pages.delete(index);
      return [];
    }
    this.#restored += entry.boxes.length;
    return entry.boxes;
  }

  save(index: number, { digest, width, height, boxes }: Page) {
    // Later PDF pages may still be in flight. Never replace their saved
    // entries with the empty recognition placeholders of this run.
    const additions = boxes.filter(b => b.kind === 'manual' && b.decision === 'mask')
      .map(({ x, y, width, height }) => ({ x, y, width, height, shape: 'rect' as const }));
    if (additions.length) this.#pages.set(index, { page: index, digest, width, height, boxes: additions });
    else if (!this.#pages.delete(index) && !this.#writeFailed) return;
    try {
      if (!this.#pages.size) this.#store.clear();
      else this.#store.save({ schema: 'manual-boxes-v1', inputSha256: this.#source, pageCount: this.#count,
        pages: [...this.#pages.values()] } satisfies Draft);
      this.#saved = true;
      this.#writeFailed = false;
    } catch {
      this.#writeFailed = true;
    }
  }

  status() {
    return { restored: this.#restored, invalid: this.#invalid, skipped: [...this.#skipped],
      saved: this.#saved, writeFailed: this.#writeFailed };
  }
}
