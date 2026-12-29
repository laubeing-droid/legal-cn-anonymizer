/** One page's reversible edits only. A history entry never holds pixels,
 * secrets, a preview state, or a reviewer confirmation. */
export class VisualHistory {
  #edits: Array<{ apply: () => void; revert: () => void }> = [];
  #cursor = 0;

  get canUndo() { return this.#cursor > 0; }
  get canRedo() { return this.#cursor < this.#edits.length; }

  change(apply: () => void, revert: () => void) {
    apply();
    this.#edits.length = this.#cursor;
    this.#edits.push({ apply, revert });
    if (this.#edits.length > 30) this.#edits.shift();
    this.#cursor = this.#edits.length;
  }

  undo() {
    if (!this.canUndo) throw Error("visual_undo_empty");
    this.#edits[--this.#cursor]!.revert();
  }

  redo() {
    if (!this.canRedo) throw Error("visual_redo_empty");
    this.#edits[this.#cursor++]!.apply();
  }
}
