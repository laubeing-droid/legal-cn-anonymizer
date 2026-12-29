// Review-loop session (ticket 6): the interactive human-review state machine
// between detection and rendering. Detection runs once (engine.detectText);
// the reviewer then works the hit panel — grouped hits, box-select patching,
// per-span annotations, per-entity code editing with the code table, undo /
// redo, whitelist exemptions — and the session compiles the decisions into a
// RenderPlan that the engine renders exactly as reviewed.
//
// Every decision appends an archived event (decision-event archive); exempt
// decisions register the surface in the whitelist, which later sessions of
// the same matter inherit (the span starts exempt). Undo/redo restores the
// decision state (annotation edits; code renames are code-table edits with
// their own UNIQUE-guarded ledger history, not part of the annotation undo).
//
// The session is engine-free (unit-testable without a model): apply goes
// through the server layer, which calls engine.scrubText(text, {plan}).

import { ordinaryIdentity, adjustmentWindow } from "./adjust.ts";
import { patchRanges } from "./patch-ranges.ts";
import { sha } from "./edition.ts";
import { actionFor, type Action, type Mode } from "../modes.ts";
import { loadCanon, type Canon } from "../rules/canon.ts";
import { roleTagFor, WRITING_PROPAGATION_CONFLICT_REASON, type DetectResult, type DetectedSpan, type RenderPlan, type RenderPlanSpan, type SpanProvenance } from "../engine.ts";
import { renderMask } from "../writeback/text.ts";
import { pieceCode, renderCode } from "../writeback/gaps.ts";
import { companyBase } from "../rules/organizations.ts";
import { CodeLedger, surfaceKeyId, type SurfaceKey } from "../ledger/ledger.ts";
import { fitsColumn, type ReviewColumn } from "./phone-column.ts";
import { ReviewArchive } from "./archive.ts";
import { REVIEW_STATE_SCHEMA } from "./types.ts";

export const REVIEW_ACTIONS: readonly Action[] = [
  "code",
  "partialMask",
  "fullMask",
  "erase",
  "keep",
];

export type SpanStatus = "active" | "exempt" | "dropped";

export interface PatchSpan {
  readonly start: number;
  readonly end: number;
  readonly type: string;
  readonly label: string;
  readonly action: Action;
  readonly role: string | null;
}

interface DecisionState {
  /** Whitelisted surfaces (this session's truth; inherited entries included). */
  whitelist: string[];
  /** Per-instance annotation removals (false positives). */
  drop: Set<number>;
  /** Per-span action overrides (annotate). */
  actions: Map<number, Action>;
  bounds: Map<number, {start:number; end:number}>;
  /** Box-select patch additions (manual spans with an explicit action). */
  patches: PatchSpan[];
}

export interface ReviewSpanView {
  /** Local panel only. Same renderer as apply, including folded fields. */
  preview?: string;
  adjustable?: true;
  adjustedFrom?: {start: number; end: number};
  sourceSpans?: DetectedSpan["sourceSpans"];
  reviewRequired?: boolean;
  score?: number;
  entropy?: number;
  index: number;
  start: number;
  end: number;
  surface: string;
  type: string;
  typeLabel: string;
  /** Honest station-3 trigger path (three-tier receipt labels) or the human
   *  decision marker for box-select patches. */
  provenance: SpanProvenance;
  ruleId?: string;
  /** Ticket F3: "id_checksum_mismatch" on checksumCandidate spans — the panel
   *  can show why this hit is only a review candidate. */
  reason?: string;
  action: Action;
  status: SpanStatus;
  /** Allocated code for active code-action spans (edited in the panel). */
  code: string | null;
  role: string | null;
  /** 票36 (按实体确认粒度): false while the span still lacks its per-span
   *  human confirm event (the ticket-29 watermark). Exempt/dropped spans and
   *  confirmed actives are true. View-only: the gate itself stays
   *  pendingConfirmationFrames / assertReviewComplete, byte-for-byte. */
  confirmed?: boolean;
}

export interface ReviewGroup {
  type: string;
  label: string;
  count: number;
  indices: number[];
  /** Ticket 29: the entity identity — the writing (写法) and the role tag
   *  (角色), exactly the ledger SurfaceKey split. confirm_group names these. */
  surface: string;
  role: string | null;
}

export interface CodeTableRow {
  code: string;
  surface: string;
  prefix: string;
  occurrences: Record<string, number>;
  /** Live logical code uses, including unrendered review changes. */
  inDocument: number;
  /** First occurrence offset in the reviewed text (panel locate-original). */
  firstOffset: number | null;
}

export interface TypeOption {
  key: string;
  label: string;
  track: "replace" | "mask" | "keep";
}

export interface ReviewSnapshot {
  schemaVersion: typeof REVIEW_STATE_SCHEMA;
  matterId: string;
  mode: Mode;
  applied: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** The reviewed original — served to the local panel only, never leaves
   *  the anonymizer process / vault boundary. */
  text: string;
  spans: ReviewSpanView[];
  groups: ReviewGroup[];
  codeTable: CodeTableRow[];
  whitelist: string[];
  events: ReviewSnapshotEvents;
  eventCount: number;
  types: TypeOption[];
}

type ReviewSnapshotEvents = ReturnType<ReviewArchive["eventsView"]>;

export interface ReviewSessionOptions {
  text: string;
  detection: DetectResult;
  mode: Mode;
  ledger: CodeLedger;
  archive: ReviewArchive;
  /** File label for ledger occurrence bookkeeping. */
  file?: string;
  undoLimit?: number;
}

function cloneState(state: DecisionState): DecisionState {
  return {
    whitelist: [...state.whitelist],
    drop: new Set(state.drop),
    actions: new Map(state.actions),
    bounds: new Map(state.bounds),
    patches: state.patches.map((patch) => ({ ...patch })),
  };
}

function serializeState(state: DecisionState): string {
  return JSON.stringify({
    whitelist: state.whitelist,
    drop: [...state.drop],
    actions: [...state.actions],
    bounds: [...state.bounds],
    patches: state.patches,
  });
}

function parseState(raw: string): DecisionState {
  const parsed = JSON.parse(raw) as {
    whitelist: string[];
    drop: number[];
    actions: [number, Action][];
    bounds: [number, {start:number; end:number}][];
    patches: PatchSpan[];
  };
  return {
    whitelist: parsed.whitelist,
    drop: new Set(parsed.drop),
    actions: new Map(parsed.actions),
    bounds: new Map(parsed.bounds),
    patches: parsed.patches,
  };
}

// Name spans have no rule category (NER/grammar-only per the field universe);
// the patch chooser still offers them.
const NAME_TYPE_OPTION: TypeOption = { key: "name", label: "姓名", track: "replace" };

const NER_TYPE_FALLBACK_LABELS: Record<string, string> = {
  name: "姓名",
  project: "项目",
  org_suffix: "机构名",
  address_label: "住址",
};

export class ReviewSession {
  readonly text: string;
  readonly mode: Mode;
  readonly matterId: string;
  applied = false;

  private readonly detection: DetectResult;
  private readonly detected: DetectedSpan[];
  private readonly frameMembers = new Map<number, number[]>();
  private state: DecisionState;
  private readonly undoStack: string[] = [];
  private readonly redoStack: string[] = [];
  private readonly undoLimit: number;
  private readonly canon: Canon;
  private readonly ledger: CodeLedger;
  private readonly patchOwner = Symbol();
  private readonly archive: ReviewArchive;
  private readonly file: string;

  constructor(options: ReviewSessionOptions) {
    if (
      options.ledger.matterId !== options.archive.matterId &&
      options.ledger.matterId.length > 0
    ) {
      throw new Error(
        `review_matter_mismatch: ledger=${options.ledger.matterId} archive=${options.archive.matterId}`,
      );
    }
    this.text = options.text;
    this.mode = options.mode;
    this.ledger = options.ledger;
    this.archive = options.archive;
    this.file = options.file ?? "";
    this.canon = loadCanon();
    this.detection = options.detection;
    this.detected = [...options.detection.spans];
    this.detected.forEach((span, i) => {
      if (!span.frame) return;
      const start = span.start - span.frame.offset;
      const members = this.frameMembers.get(start) ?? [];
      members.push(i);
      this.frameMembers.set(start, members);
    });
    this.undoLimit = options.undoLimit ?? 100;
    this.matterId = options.archive.matterId;
    // Inherited whitelist: surfaces exempted in earlier sessions of this
    // matter start exempt here (no new events — the exemption is archived).
    this.state = {
      whitelist: [...this.archive.whitelistSurfaces()],
      drop: new Set(),
      actions: new Map(),
      bounds: new Map(),
      patches: [],
    };
    this.archive.append(
      "session_open",
      undefined,
      {
        mode: this.mode,
        detectedSpans: this.detected.length,
        inheritedWhitelist: this.state.whitelist.length,
      },
      "engine",
    );
    this.archive.save();
    this.syncAllocations();
  }

  // ── views ────────────────────────────────────────────────────────────────

  /** A completed local review must explicitly address every remaining hit.
   * Any later edit invalidates previous confirmations, including undo/redo.
   * Ticket 30: the pending set is exposed as frames (index + offsets, never
   * surfaces) for the structured interception detail; the gate itself keeps
   * its exact contract. */
  pendingConfirmationFrames(): { index: number; start: number; end: number }[] {
    return this.pending(this.spansView());
  }
  private pending(views:readonly ReviewSpanView[]) {
    const events = this.archive.eventsView();
    // 票36 fix over the ticket-29 watermark: the confirm_group MARKER (and
    // every later batch marker) must not shadow earlier batches' per-span
    // confirms — with two or more groups the old "last non-confirm event"
    // watermark made every prior batch count as unconfirmed again and the
    // entity walk could never complete. The watermark is the last decision
    // that is neither a confirm nor a group marker; any annotate/exempt/
    // drop/patch/undo after a batch still invalidates its confirms.
    const changed = events.findLast(event => event.kind !== "confirm" && event.kind !== "confirm_group")?.seq ?? 0;
    const confirmed = new Set(events.filter(event => event.seq > changed && event.actor === "human" && event.kind === "confirm")
      .map(event => JSON.stringify([event.target?.index, event.target?.start, event.target?.end])));
    return views
      .filter(view => view.status === "active")
      .filter(view => !confirmed.has(JSON.stringify([view.index, view.start, view.end])))
      .map(view => ({ index: view.index, start: view.start, end: view.end }));
  }

  assertReviewComplete(): void {
    const pending = this.pendingConfirmationFrames();
    if (pending.length > 0) {
      throw new Error(`review_confirmation_required: ${pending[0]!.index}`);
    }
  }

  private writing(index: number, span: {start: number; end: number}) {
    const frame = this.detected[index]?.frame;
    // Spreadsheet positions are non-contiguous and may have locator labels
    // between them. Keep each edit local, but group and name the whole value.
    if (frame?.cells) return {start:span.start,end:span.end,
      surface:frame.cells.map(c => this.text.slice(c.start,c.end)).join("\t")};
    const start = span.start - (frame?.offset ?? 0);
    const end = frame ? start + frame.length : span.end;
    return { start, end, surface: this.text.slice(start, end) };
  }

  private members(index: number): number[] {
    const span = this.detected[index];
    if (!span?.frame) return [index];
    return this.frameMembers.get(span.start - span.frame.offset)!;
  }

  private statusOf(index: number, surface: string): SpanStatus {
    if (this.state.whitelist.includes(surface)) return "exempt";
    if (this.state.drop.has(index)) return "dropped";
    return "active";
  }

  private viewOf(
    index: number,
    start: number,
    end: number,
    type: string,
    typeLabel: string,
    provenance: SpanProvenance,
    ruleId: string | undefined,
    role: string | null,
    defaultAction: Action,
  ): ReviewSpanView {
    const surface = this.text.slice(start, end);
    const writing = this.writing(index, { start, end });
    const status = this.statusOf(index, writing.surface);
    const action = this.state.actions.get(index) ?? defaultAction;
    const display = status === "active" && action === "code"
      ? this.ledger.fwd({ surface: writing.surface, splitTag: role }) : null;
    const frame = this.detected[index]?.frame;
    const code = display === null ? null : frame ? pieceCode(display, frame.part) : renderCode(surface, display);
    const preview = status !== "active" ? surface : action === "code" ? code ?? "" :
      renderMask(frame && action === "partialMask" ? "fullMask" : action, type, surface);
    return {
      index,
      start,
      end,
      surface,
      type,
      typeLabel,
      provenance,
      ...(ruleId !== undefined ? { ruleId } : {}),
      action,
      status,
      code,
      preview,
      role,
    };
  }

  spansView(): ReviewSpanView[] {
    const views: ReviewSpanView[] = [];
    this.detected.forEach((span, i) => {
      const bounds = this.state.bounds.get(i);
      const { start, end, role } = this.spanAt(i);
      const view = this.viewOf(
        i,
        start,
        end,
        span.type,
        span.codeLabel,
        bounds ? "manual" : span.provenance,
        bounds ? undefined : span.ruleId,
        role,
        this.reviewDefaultActionFor(span),
      );
      if (ordinaryIdentity(span)) view.adjustable = true;
      if (bounds) {
        views.push({ ...view, adjustedFrom: { start: span.start, end: span.end }, reviewRequired: true });
        return;
      }
      views.push({ ...view, ...(span.reason !== undefined ? { reason: span.reason } : {}), sourceSpans: span.sourceSpans, reviewRequired: span.reviewRequired, score: span.score, entropy: span.entropy });
    });
    this.state.patches.forEach((patch, j) => {
      const index = this.detected.length + j;
      views.push(
        this.viewOf(
          index,
          patch.start,
          patch.end,
          patch.type,
          patch.label,
          "manual",
          undefined,
          patch.role,
          patch.action,
        ),
      );
    });
    return views;
  }

  // Ticket 29 (清单按实体分组): the checklist groups by writing + role — the
  // same key the ledger uses (按写法记、同名按角色拆号), so one group is one
  // entity and confirm_group maps onto one ledger unknown. Spans of the same
  // writing under different roles (原告张伟 vs 被告张伟) are different groups.
  private groupViews(views: readonly ReviewSpanView[]): ReviewGroup[] {
    const groups = new Map<string, ReviewGroup>();
    for (const view of views) {
      if (view.status === "dropped") continue;
      const {surface} = this.writing(view.index, view);
      const key = surfaceKeyId({surface,splitTag:view.role});
      const group = groups.get(key) ?? {
        type: view.type,
        label: view.role !== null ? `${view.role}·${surface}` : surface,
        count: 0,
        indices: [],
        surface,
        role: view.role,
      };
      group.count += 1;
      group.indices.push(view.index);
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  private codeTableView(views: readonly ReviewSpanView[]): CodeTableRow[] {
    const live = new Map<string, {firstOffset: number, inDocument: number}>();
    for (const view of views) {
      if (view.status !== "active" || view.action !== "code") continue;
      if ((this.detected[view.index]?.frame?.part ?? 0) !== 0) continue;
      const writing = this.writing(view.index, view);
      const key = surfaceKeyId({ surface: writing.surface, splitTag: view.role });
      const row = live.get(key) ?? {firstOffset: writing.start, inDocument: 0};
      row.firstOffset = Math.min(row.firstOffset, writing.start);
      row.inDocument++;
      live.set(key, row);
    }
    return this.ledger.entriesView().map((entry) => {
      return {
        code: entry.display,
        surface: entry.surface,
        prefix: entry.prefix,
        occurrences: { ...entry.occurrences },
        ...(live.get(surfaceKeyId(entry)) ?? {firstOffset: null, inDocument: 0}),
      };
    });
  }

  typeOptions(): TypeOption[] {
    const out: TypeOption[] = [];
    for (const [key, category] of this.canon.categories) {
      if (!category.enabled) continue;
      out.push({ key, label: category.label, track: category.track });
    }
    out.push(NAME_TYPE_OPTION, { key: "project", label: "项目", track: "replace" });
    return out;
  }

  archiveRevision(): number { return this.archive.eventsCount(); }
  /** Compact reply for confirmation actions only. Same per-occurrence
   * archive on disk. Send the visible changes and log metadata to the tab. */
  confirmationDelta(revision:number) {
    const events=this.archive.eventsView().slice(revision);
    const changed=events.filter(e=>e.kind==="annotate");
    const views=changed.length?this.spansView():[];
    return {
      confirmationEvents:events.map(({kind,ts,actor,seq})=>({kind,ts,actor,seq})),
      confirmedIndices:events.filter(e=>e.kind==="confirm").map(e=>e.target!.index),
      annotations:changed.map(e=>views[Number(e.target!.index)]),
      eventCount:this.archiveRevision(),
      canUndo:this.undoStack.length>0,canRedo:this.redoStack.length>0,
    };
  }

  snapshot(): ReviewSnapshot {
    // 票36: decorate each span with its confirmation state so the
    // entity-granular panel can show 待确认/已确认 honestly, without
    // re-deriving the ticket-29 watermark in page script. A frozen (applied)
    // session has no pending frames — the apply event is the watermark and
    // nothing can be edited anymore.
    const views = this.spansView();
    const pending = this.applied ? new Set<number>() : new Set(this.pending(views).map((frame) => frame.index));
    const spans = views.map((view) => ({ ...view, confirmed: !pending.has(view.index) }));
    return {
      schemaVersion: REVIEW_STATE_SCHEMA,
      matterId: this.matterId,
      mode: this.mode,
      applied: this.applied,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      text: this.text,
      spans,
      groups: this.groupViews(spans),
      codeTable: this.codeTableView(spans),
      whitelist: this.archive.whitelistSurfaces(),
      events: this.archive.eventsView(),
      eventCount: this.archive.eventsCount(),
      types: this.typeOptions(),
    };
  }

  // ── decision operations (each appends an archive event) ──────────────────

  private guardEditable(): void {
    if (this.applied) throw new Error("review_applied");
  }

  private pushUndo(): void {
    this.undoStack.push(serializeState(this.state));
    if (this.undoStack.length > this.undoLimit) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  private spanAt(index: number): { start: number; end: number; type: string; typeLabel: string; role: string | null } {
    if (!Number.isSafeInteger(index) || index < 0) throw new Error("review_bad_span_index");
    if (index < this.detected.length) {
      const span = this.detected[index]!;
      const { start, end } = this.state.bounds.get(index) ?? span;
      // Match a manual addition at this location. A right-edge edit
      // alone must not lose a role inherited from another occurrence.
      const role = span.type === "name" && start !== span.start
        ? roleTagFor(this.canon, this.text, start)
        : span.role;
      return { start, end, type: span.type, typeLabel: span.codeLabel, role };
    }
    const patch = this.state.patches[index - this.detected.length];
    if (patch === undefined) throw new Error(`review_bad_span_index: ${index}`);
    return { start: patch.start, end: patch.end, type: patch.type, typeLabel: patch.label, role: patch.role };
  }

  /** Reviewer confirms a hit as-is (audit-only event, no state change). */
  confirm(index: number): void {
    this.guardEditable();
    // As in annotate/drop, one logical selection may have multiple physical
    // pieces. Record each piece so an audit never loses the actual offsets.
    this.archive.appendBatch(()=>{
      for (const member of this.members(index)) {
        const span = this.spanAt(member);
        this.archive.append("confirm", {
          index: member,
          start: span.start,
          end: span.end,
          type: span.type,
          surface: this.text.slice(span.start, span.end),
        });
      }
    });
  }

  /** Ticket 29 (按实体确认): one decision for the whole entity group. It
   *  records one archived confirm event per ACTIVE span of the group —
   *  assertReviewComplete keeps requiring per-span events, and each one is
   *  individually queryable in the archive (事件档逐处可查). Dropped and
   *  exempt members already carry their own decision events. */
  confirmGroup(surface: string, role: string | null): void {
    this.guardEditable();
    const members = this.spansView().filter(
      (view) => view.status === "active" && this.writing(view.index, view).surface === surface && view.role === role,
    );
    if (members.length === 0) {
      // No surfaces in the message (the writing never enters logs/errors).
      throw new Error("review_unknown_group");
    }
    // The group marker precedes the per-span confirms so the
    // assertReviewComplete watermark (last non-confirm event) stays behind
    // the confirm events it must see.
    this.archive.appendBatch(()=>this.recordGroup(surface,role,members));
  }

  private recordGroup(surface:string,role:string|null,members:ReviewSpanView[],scope?:object) {
    this.archive.append("confirm_group", { surface, group: { role } }, { count: members.length, ...(scope?{scope}:{}) });
    for (const view of members) {
      this.archive.append("confirm", {
        index: view.index,
        start: view.start,
        end: view.end,
        type: view.type,
        surface,
        group: { role },
      });
    }
  }

  /** Show up to four distinct narrative facts in reading order. Membership
   * stays fixed across compact confirm replies. Never infer a user's choice
   * on the remaining rows from a decision on one of them. */
  factPages(views: readonly ReviewSpanView[]): number[][] {
    const ordered = views.slice().sort((a, b) => a.start - b.start);
    const counts = new Map<string, number>();
    for (const v of views) counts.set(v.surface, (counts.get(v.surface) ?? 0) + 1);
    const pages: number[][] = [];
    let end = -1;
    for (const [i, v] of ordered.entries()) {
      const alone = end <= v.start && v.end <= (ordered[i + 1]?.start ?? Infinity);
      end = Math.max(end, v.end);
      if (!alone || (v.type !== "date" && v.type !== "money") || counts.get(v.surface) !== 1 ||
          v.status !== "active" || v.role !== null || v.provenance !== "ruleOverride" ||
          v.reviewRequired !== false || v.reason || v.adjustedFrom || this.state.actions.has(v.index) ||
          this.detected[v.index]?.frame || this.detected[v.index]?.track !== "keep" ||
          v.action !== "keep" || v.preview !== v.surface || v.sourceSpans?.length !== 1) continue;
      const source = v.sourceSpans[0]!;
      if (source.start !== v.start || source.end !== v.end || source.type !== v.type ||
          source.ruleId !== v.ruleId || v.ruleId !== (v.type === "date" ? "date.cn" : "money.arabic")) continue;
      // Only ordinary spacing before a unit is optional. Never join digits.
      if (!fitsColumn(v.type, v.surface.replace(/[ 　]+(?=元)/u, ""))) continue;
      const before = this.text.slice(Math.max(0, v.start - 40), v.start);
      const after = this.text.slice(v.end, v.end + 12);
      if (/出生|生于|生日|生辰|户籍|证件|身份证|护照|账号|卡号|病历|birth|dob/iu.test(before + after)) continue;
      if (v.type === "date") {
        const labelled = /(?:签订|签署|订立|到期|开庭|立案|判决|支付|交付|截至|收据|还款|履行|收款|付款|转账)(?:日期|日|时间)?[为于：: ]*$/u.test(before);
        const event = /(?:于|自)[ ]*$/u.test(before) && /^[前后起 ]*(?:签订|支付|交付|开庭|到期|还款|履行|收款|付款|转账)/u.test(after);
        if (!labelled && !event) continue;
      } else if (!/(?:金额|价款|租金|支付|尚欠|合计|还款|付款|借款|本金|利息|欠款|违约金)[为共计：: ]*$/u.test(before)) continue;
      if (!pages.length || pages[pages.length - 1]!.length === 4) pages.push([]);
      pages[pages.length - 1]!.push(v.index);
    }
    return pages.filter(page => page.length >= 2 && page.every(i => views[i]!.confirmed === false));
  }

  confirmFacts(id: string): void {
    this.guardEditable();
    const views = this.spansView();
    const pending = new Set(this.pending(views).map(v => v.index));
    for (const view of views) view.confirmed = !pending.has(view.index);
    const page = this.factPages(views).find(indices => indices.join("-") === id);
    if (!page) throw Error("review_revision_stale");
    this.archive.appendBatch(() => {
      for (const index of page) {
        const v = views[index]!;
        this.recordGroup(v.surface, null, [v], { type: v.type, action: "keep", count: page.length });
      }
    });
  }

  /** A human can accept one proposed action for a bounded column of mobile
   * numbers or explicitly retain a column of unchanged business facts.
   * The closure captures only this preview at this revision.
   * There is no list-of-indices confirmation API and no implicit approval. */
  previewColumn(column:ReviewColumn,from:number,to:number,action:'code'|'fullMask'|'keep'){
    this.guardEditable();
    const {type}=column;
    const phone=type==='phone';
    const ruleId=phone?'phone.mobile':type==='date'?'date.cn':'money.arabic';
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<column.first||to>column.last||from>to||
       (phone?!['code','fullMask'].includes(action):action!=='keep'))throw Error('review_phone_range_invalid');
    const revision=this.archiveRevision(),views=this.spansView();
    const pending=new Set(this.pending(views).map(v=>v.index));
    const byStart=new Map<number,ReviewSpanView>(),occurrences=new Map<string,number>();
    // A second candidate touching this cell invalidates the column shortcut,
    // including a non-identical, overlapping lower-priority candidate.
    const ordered=views.slice().sort((a,b)=>a.start-b.start);
    let right=-1;
    for(const [i,v] of ordered.entries()){
      if(v.start>=right&&v.end<=(ordered[i+1]?.start??Infinity))byStart.set(v.start,v);
      right=Math.max(right,v.end);
      occurrences.set(v.surface,(occurrences.get(v.surface)??0)+1);
    }
    const groups=new Map<string,ReviewSpanView[]>(),issues:{row:number;last:number;reason:string}[]=[];
    const rows:{row:number;index:number;replacement:string}[]=[];
    let next=from;
    for(const c of column.cells){
      if(c.row<from||c.row>to)continue;
      if(c.row<next)throw Error('review_phone_range_invalid');
      if(c.row>next)issues.push({row:next,last:c.row-1,reason:'空白、公式或没有可复核文字'});
      next=c.row+1;
      const v=byStart.get(c.start);
      const ordinary=v&&!c.risk&&v.end===c.end&&v.type===type&&v.ruleId===ruleId&&
        v.provenance==='ruleOverride'&&v.reviewRequired===false&&!v.reason&&v.role===null&&
        !this.detected[v.index]?.frame&&v.sourceSpans?.length===1&&
        v.sourceSpans[0]!.start===v.start&&v.sourceSpans[0]!.end===v.end&&
        v.sourceSpans[0]!.type===type&&v.sourceSpans[0]!.ruleId===ruleId&&fitsColumn(type,v.surface);
      if(!ordinary||!pending.has(v.index)||this.state.actions.has(v.index)||
        (phone?!['code','fullMask','partialMask'].includes(v.action)||action==='code'&&(!v.code||v.action!=='code')
          :v.action!=='keep'||this.detected[v.index]?.track!=='keep'||v.preview!==v.surface)){
        const reason=!ordinary?'非单一同类值、存在冲突或识别有疑问':
          !pending.has(v.index)?'已有决定或豁免':'已单独调整或处置不一致';
        issues.push({row:c.row,last:c.row,reason});
        continue;
      }
      const members=groups.get(v.surface)??[];
      members.push(v);
      groups.set(v.surface,members);
      rows.push({row:c.row,index:v.index,replacement:action==='keep'?v.surface:action==='code'?v.code!:renderMask('fullMask','phone',v.surface)});
    }
    if(next<=to)issues.push({row:next,last:to,reason:'空白、公式或没有可复核文字'});
    // A value appearing in another range or under a different decision
    // cannot be confirmed by selecting only one part of its entity group.
    for(const [value,members] of groups)if(members.length!==occurrences.get(value))groups.delete(value);
    const selected=rows.filter(item=>{
      if(groups.has(views[item.index]!.surface))return true;
      issues.push({row:item.row,last:item.row,reason:'范围外重复或相同值有其他决定'});
      return false;
    });
    issues.sort((a,b)=>a.row-b.row);
    const changed=selected.filter(r=>views[r.index]!.action!==action);
    const summary={selected,issues,groups:groups.size,changed:changed.length,
      reset:changed.length?views.filter(v=>v.status==='active'&&!pending.has(v.index)).length:0};
    const commit=()=>{
      this.guardEditable();
      if(this.archiveRevision()!==revision||!groups.size)throw Error('review_revision_stale');
      this.archive.appendBatch(()=>{
        for(const {index} of changed){
          const v=views[index]!;
          this.archive.append('annotate',{index,surface:v.surface,from:v.action,to:action});
        }
        const scope={sheet:column.sheet,column:column.column,from,to,type,action};
        for(const [surface,members] of groups)this.recordGroup(surface,null,members,scope);
      });
      this.pushUndo();
      for(const {index} of changed)this.state.actions.set(index,action);
    };
    return {summary,commit};
  }

  /** Whitelist exemption: the surface is archived and every span of the same
   *  writing becomes exempt (span status exempt, plan keeps it untouched). */
  exempt(index: number): void {
    this.guardEditable();
    const span = this.spanAt(index);
    const {surface} = this.writing(index, span);
    if (this.state.whitelist.includes(surface)) throw new Error("review_already_exempt");
    this.pushUndo();
    this.state.whitelist.push(surface);
    this.archive.replaceWhitelist(this.state.whitelist);
    this.archive.append("exempt", { index, surface, type: span.type });
    this.archive.save();
    this.syncAllocations();
  }

  unexempt(index: number): void {
    this.guardEditable();
    const span = this.spanAt(index);
    const {surface} = this.writing(index, span);
    if (!this.state.whitelist.includes(surface)) throw new Error("review_not_exempt");
    this.pushUndo();
    this.state.whitelist = this.state.whitelist.filter((s) => s !== surface);
    this.archive.replaceWhitelist(this.state.whitelist);
    this.archive.append("unexempt", { index, surface, type: span.type });
    this.archive.save();
    this.syncAllocations();
  }

  /** Remove one annotation instance (false positive); whitelist untouched. */
  drop(index: number): void {
    this.guardEditable();
    const span = this.spanAt(index);
    if (this.state.drop.has(index)) throw new Error("review_already_dropped");
    this.pushUndo();
    for (const member of this.members(index)) this.state.drop.add(member);
    this.archive.append("drop", {
      index,
      start: span.start,
      end: span.end,
      type: span.type,
      surface: this.text.slice(span.start, span.end),
    });
    this.archive.save();
  }

  /** Change the disposition of one span (标注可改): code / masks / erase / keep. */
  annotate(index: number, action: Action): void {
    this.annotateMany([index], action);
  }

  /** A bulk change edits proposals only. Validate the entire selection before
   * touching state, keep a single undo step and archive every changed frame. */
  annotateMany(indices: number[], action: Action): void {
    this.guardEditable();
    if (!REVIEW_ACTIONS.includes(action)) throw new Error("review_bad_action");
    if (!Array.isArray(indices) || !indices.length ||
        indices.some(i => !Number.isSafeInteger(i) || i < 0 || i >= this.detected.length + this.state.patches.length)) {
      throw new Error("review_bad_span_index");
    }
    const members = new Set(indices.flatMap(i => this.members(i)));
    this.pushUndo();
    for (const index of members) {
      const {start, end} = this.spanAt(index);
      const previous = this.state.actions.get(index) ?? this.defaultActionFor(index);
      this.state.actions.set(index, action);
      this.archive.append("annotate", {
        index, surface: this.text.slice(start, end), from: previous, to: action,
      });
    }
    this.archive.save();
    this.syncAllocations();
  }

  private defaultActionFor(index: number): Action {
    if (index < this.detected.length) {
      return this.reviewDefaultActionFor(this.detected[index]!);
    }
    return this.state.patches[index - this.detected.length]!.action;
  }

  /** Ticket 28 (R12): in alias mode the review default proposes codes for
   *  every active track — model-source spans must not land as star rows in
   *  代号模式; rule hits already proposed codes there, so this only rescues the
   *  model tier. Other modes keep the pre-28 review default (partial ->
   *  partialMask, full -> fullMask, blank -> erase): the masked/partial-mode
   *  restore contracts stay irreversible. actionForDetection itself is
   *  untouched — the non-review scrub path still masks first.
   *  Ticket 29: a keep-conflict propagated candidate (R13) defaults to keep —
   *  the machine cannot judge birth date vs legal event date, so the default
   *  preserves the standing keep decision and the human flips the disposition
   *  when the conflict really is a birth date (确认后全遮). */
  private reviewDefaultActionFor(span: DetectedSpan): Action {
    if (span.counselMask) return "fullMask";
    if (span.track === "keep") return "keep";
    if (span.ruleId?.startsWith("blacklist") && this.mode === "partial") return "fullMask";
    if (span.reason === WRITING_PROPAGATION_CONFLICT_REASON) return "keep";
    if (this.mode === "alias") return "code";
    return actionFor(this.mode, span.track);
  }

  /** One edit, one undo frame. Keep the original detection immutable. A
   * correction never creates a release exemption, approval or reusable draft. */
  adjust(index: number, start: number, end: number,
         headings: readonly {start:number; end:number}[] = []) {
    this.guardEditable();
    const views = this.spansView();
    const span = views[index];
    const limits = Number.isSafeInteger(index) && span && adjustmentWindow(this.text, span, views, headings);
    if (!limits || !span || !limits.cuts.includes(start) || !limits.cuts.includes(end) ||
        start >= end || start >= limits.end || end <= limits.start ||
        (span.start === start && span.end === end) || this.state.whitelist.includes(this.text.slice(start, end)))
      throw Error("review_adjust_invalid");
    this.archive.appendBatch(() => {
      this.archive.append("annotate", {index, start, end, type:span.type},
        {operation:"adjust", previousStart:span.start, previousEnd:span.end});
    });
    this.pushUndo();
    if (start === limits.start && end === limits.end) this.state.bounds.delete(index);
    else this.state.bounds.set(index, {start, end});
    this.syncAllocations();
  }

  /** Box-select patch (框选补标): a human-marked span with an explicit
   *  disposition. Must sit inside the text and must not overlap any rendered
   *  or exempt span (only removed annotations free the range; an exemption
   *  must be lifted first — fail-closed named error). */
  patchAdd(input: Pick<PatchSpan, "start" | "end" | "type" | "action">,
           all?: { headings?: readonly { start: number; end: number }[]; count: number }): void {
    this.guardEditable();
    const { start, end, type, action } = input;
    const first = this.checkedPatch(input);
    const views = this.spansView();
    for (const view of views) {
      if (view.status !== "dropped" && start < view.end && view.start < end) {
        throw Error(`review_patch_overlap: [${start},${end}) overlaps [${view.start},${view.end})`);
      }
    }
    let patches = [first];
    if (all) {
      const term = this.text.slice(start, end);
      const ranges = patchRanges(this.text, term, views, all.headings);
      if (all.count !== ranges.length || !ranges.some(r => r.start === start) ||
          !term.trim() || /[\r\n\t]/.test(term) || !["code","fullMask","erase"].includes(action)) {
        throw Error("review_bad_patch_range");
      }
      patches = ranges.map(range => this.checkedPatch({ ...range, type, action }));
    }
    this.commitPatches(patches, "human");
  }

  private checkedPatch({ start, end, type, action }: Pick<PatchSpan, "start" | "end" | "type" | "action">): PatchSpan {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > this.text.length) {
      throw new Error(`review_bad_patch_range: [${start},${end})`);
    }
    if (!REVIEW_ACTIONS.includes(action)) throw new Error(`review_bad_action: ${action}`);
    const label = this.labelForType(type);
    if (label === null) throw new Error(`review_unknown_type: ${type}`);
    const role = type === "name" ? roleTagFor(this.canon, this.text, start) : null;
    return { start, end, type, label, action, role };
  }

  private commitPatches(patches: PatchSpan[], actor: "engine" | "human") {
    this.archive.appendBatch(() => {
      for (const {start, end, type, action} of patches)
        this.archive.append("patch_add", {start, end, type, action}, undefined, actor);
    });
    this.pushUndo();
    for (const patch of patches) this.state.patches.push(patch);
    this.syncAllocations();
  }

  // No surfaces, aliases, release decisions, drops or exemptions in the draft.
  private structureDigest?: string;
  private structure() {
    return this.structureDigest ??= sha(JSON.stringify([sha(this.text), this.mode, this.detected.map(s =>
      [s.start, s.end, s.type, s.track, s.frame, s.role, s.reason, s.ruleId, s.counselMask])]));
  }

  protectionDraft() {
    const edits: Pick<PatchSpan, "start" | "end" | "type" | "action">[] = [];
    const masks: number[] = [], erasures: number[] = [];
    for (const [index, action] of this.state.actions) {
      const span = this.detected[index];
      if (!span || this.state.bounds.has(index) || this.statusOf(index, this.writing(index, span).surface) !== "active") continue;
      if (action === "fullMask") masks.push(index);
      if (action === "erase") erasures.push(index);
    }
    this.state.patches.forEach(({start, end, type, action}, i) => {
      const index = this.detected.length + i;
      const disposition = this.state.actions.get(index) ?? action;
      if (this.statusOf(index, this.text.slice(start, end)) === "active" &&
          ["fullMask", "erase", "code"].includes(disposition))
        edits.push({start, end, type, action: disposition});
    });
    return { structure: this.structure(), edits, masks, erasures };
  }

  recoverProtection(draft: ReturnType<ReviewSession["protectionDraft"]>,
                    headings: readonly {start: number; end: number}[] = []) {
    this.guardEditable();
    if (draft.structure !== this.structure()) throw Error("draft_structure");
    const views = this.spansView();
    const occupied: (ReviewSpanView | {start:number;end:number})[] =
      [...views, ...headings].sort((a,b) => a.start - b.start);
    const patches: PatchSpan[] = [];
    let skipped = 0, i = 0, last = 0;
    const actions = new Map<number, Action>();
    for (const [indices, action] of [[draft.masks, "fullMask"], [draft.erasures, "erase"]] as const) {
      for (const index of indices) {
        if (!this.detected[index] || views[index]?.status !== "active") { skipped++; continue; }
        for (const member of this.members(index)) actions.set(member, action);
      }
    }
    for (const edit of draft.edits.sort((a,b) => a.start - b.start)) {
      const patch = this.checkedPatch(edit);
      if (!["fullMask","erase","code"].includes(patch.action)) throw Error("draft_action");
      while (occupied[i] && occupied[i]!.end <= patch.start) i++;
      const existing = occupied[i];
      if ((existing && existing.start < patch.end) || patch.start < last ||
          this.state.whitelist.includes(this.text.slice(patch.start,patch.end))) {
        if (existing && "index" in existing && existing.provenance === "manual" &&
            existing.status === "active" && existing.start === patch.start && existing.end === patch.end &&
            existing.type === patch.type) actions.set(existing.index, patch.action);
        else skipped++;
        continue;
      }
      patches.push(patch);
      last = patch.end;
    }
    if (patches.length) this.commitPatches(patches, "engine");
    if (actions.size) {
      this.archive.appendBatch(() => {
        for (const [index,to] of actions)
          this.archive.append("annotate", {index, from: views[index]!.action, to}, undefined, "engine");
      });
      this.pushUndo();
      for (const [index,to] of actions) this.state.actions.set(index, to);
      this.syncAllocations();
    }
    return { restored: patches.length + actions.size, skipped };
  }

  private labelForType(type: string): string | null {
    const category = this.canon.categories.get(type);
    if (category !== undefined) return category.label;
    return NER_TYPE_FALLBACK_LABELS[type] ?? null;
  }

  /** Per-entity code edit (逐实体编辑代号) and code-table inline edit: a
   *  ledger rename with UNIQUE guards; the rename syncs to every file that
   *  shares the ledger. Not part of annotation undo/redo. */
  renameCode(current: string, display: string): string {
    this.guardEditable();
    const renamed = this.ledger.rename(current, display);
    this.archive.append("rename_code", { from: current, to: renamed });
    this.archive.save();
    return renamed;
  }

  undo(): void {
    this.guardEditable();
    if (this.undoStack.length === 0) throw new Error("review_undo_empty");
    this.redoStack.push(serializeState(this.state));
    const oldPatches = this.state.patches;
    this.state = parseState(this.undoStack.pop()!);
    this.archive.replaceWhitelist(this.state.whitelist);
    this.archive.append("undo", undefined, { stack: this.undoStack.length }, "engine");
    this.archive.save();
    // Patches append in groups. A previous occurrence of the same writing
    // can still own the proposal after the newest group has been undone.
    if (oldPatches.length > this.state.patches.length) {
      const key = (p: PatchSpan) => surfaceKeyId({ surface:this.text.slice(p.start,p.end), splitTag:p.role });
      const retained = new Set(this.state.patches.map(key));
      for (const patch of oldPatches.slice(this.state.patches.length)) {
        const id = key(patch);
        if (!retained.has(id)) this.ledger.withdrawPatch(id, this.patchOwner);
      }
    }
    this.syncAllocations();
  }

  redo(): void {
    this.guardEditable();
    if (this.redoStack.length === 0) throw new Error("review_redo_empty");
    this.undoStack.push(serializeState(this.state));
    this.state = parseState(this.redoStack.pop()!);
    this.archive.replaceWhitelist(this.state.whitelist);
    this.archive.append("redo", undefined, { stack: this.undoStack.length }, "engine");
    this.archive.save();
    this.syncAllocations();
  }

  /** Pre-allocate codes for active code-action spans so the panel shows and
   *  edits codes before anything renders. Uncounted: the render pass books
   *  the real occurrence (double counting would falsify the code table). */
  private syncAllocations(): void {
    const variants: {key:SurfaceKey; prefix:string; owner:symbol|undefined}[] = [];
    for (const view of this.spansView()) {
      if (view.status !== "active" || view.action !== "code" || this.detected[view.index]?.frame?.part) continue;
      const key: SurfaceKey = { surface: this.writing(view.index, view).surface, splitTag: view.role };
      const owner = view.index >= this.detected.length ? this.patchOwner : undefined;
      const prefix = view.role ?? view.typeLabel;
      if (!view.code && companyBase(key.surface)) variants.push({key,prefix,owner});
      else this.ledger.allocateFor(key, prefix, this.file, false, owner);
    }
    // Full and wrapped forms may occur in either order. Keep every writing
    // independent for confirmation, exceptions, renaming and restoration.
    for (const {key,prefix,owner} of variants) this.ledger.allocateFor(key, prefix, this.file, false, owner);
  }

  /** Compile the reviewed decisions into the render plan for the engine.
   *  The plan is sorted by start (patches may sit before detected spans) —
   *  the writeback consumes sorted disjoint spans. */
  /** Ticket 28 (回执诚实): a span whose action the human moved away from the
   *  machine's review proposal is receipted as "manual" — never masquerading
   *  as a machine confirmation. Same-value annotations keep the machine
   *  label; checksumCandidate spans keep their own human-decision label
   *  (the ticket-F3 receipt contract); box-select patches are "manual" from
   *  the start. */
  private receiptProvenance(view: ReviewSpanView): SpanProvenance {
    const detected = view.index < this.detected.length ? this.detected[view.index] : undefined;
    if (
      detected !== undefined &&
      this.state.actions.has(view.index) &&
      detected.provenance !== "checksumCandidate" &&
      view.action !== this.reviewDefaultActionFor(detected)
    ) {
      return "manual";
    }
    return view.provenance;
  }

  buildPlan(): RenderPlan {
    // A folded field is one decision and one ledger occurrence. Keep every
    // physical frame in the confirmation gate; emit the complete range once.
    const views = this.spansView().filter(view => view.status === "active" && (!this.detected[view.index]?.frame?.part || this.detected[view.index]?.frame?.cells))
      .map(view => ({ ...view, ...this.writing(view.index, view) }));
    const spans: RenderPlanSpan[] = views.map((view) => ({
      ...(this.detected[view.index]?.frame?.cells ? {cellFrame:this.detected[view.index]!.frame} : {}),
      start: view.start,
      end: view.end,
      type: view.type,
      action: view.action,
      provenance: this.receiptProvenance(view),
      sourceSpans: view.sourceSpans,
      reviewRequired: view.reviewRequired,
      score: view.score,
      entropy: view.entropy,
      ...(view.ruleId !== undefined ? { ruleId: view.ruleId } : {}),
      ...(view.reason !== undefined ? { reason: view.reason } : {}),
      codeLabel: view.typeLabel,
      role: view.role,
    }));
    // Ticket 29 keep-conflict resolution (R13, 交人裁). The candidate carries
    // the human's verdict on a keep-rule overlap:
    //   final action keep  — the candidate yields and is not planned: keep
    //     renders the surface unchanged, so the standing keep span keeps
    //     covering the range byte-for-byte (propagation never cuts a keep
    //     span on its own).
    //   final action != keep — the reviewer's explicit flip (receipted
    //     manual) supersedes the intersecting keep-action spans: fully
    //     covered ones drop, partially crossed ones shrink to their
    //     remainders (确认后全遮 with the legal-event dates around it
    //     untouched). Everything else still fails the plan overlap check.
    const isKeepConflict = (index: number): boolean => {
      const detected = this.detected[index];
      return (
        detected !== undefined &&
        detected.provenance === "writingPropagation" &&
        detected.reason === WRITING_PROPAGATION_CONFLICT_REASON
      );
    };
    const plan: RenderPlanSpan[] = [];
    const keepSpans: RenderPlanSpan[] = [];
    const flips: RenderPlanSpan[] = [];
    views.forEach((view, i) => {
      const span = spans[i]!;
      if (isKeepConflict(view.index)) {
        if (span.action === "keep") return; // the candidate yields; keep keeps covering
        flips.push(span);
        return;
      }
      if (span.action === "keep") keepSpans.push(span);
      else plan.push(span);
    });
    for (const flip of flips.sort((a, b) => a.start - b.start)) {
      for (let i = keepSpans.length - 1; i >= 0; i -= 1) {
        const keep = keepSpans[i]!;
        if (!(keep.start < flip.end && flip.start < keep.end)) continue;
        keepSpans.splice(i, 1);
        if (keep.start < flip.start) keepSpans.push({ ...keep, end: flip.start });
        if (flip.end < keep.end) keepSpans.push({ ...keep, start: flip.end });
      }
    }
    const sorted = [...plan, ...flips, ...keepSpans].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      if (cur.start < prev.end) {
        throw new Error(
          `review_plan_overlap: [${prev.start},${prev.end}) vs [${cur.start},${cur.end})`,
        );
      }
    }
    return {
      spans: sorted,
      exemptions: this.spansView().filter(view => view.status !== "active").map(view => ({ start: view.start, end: view.end })),
      ner: this.detection.ner,
      ...(this.detection.nerMeta !== undefined ? { nerMeta: this.detection.nerMeta } : {}),
    };
  }

  /** Freeze the session after the apply step and archive the apply event. */
  markApplied(counts: Record<string, number>, output: string): void {
    if (this.applied) throw new Error("review_applied");
    this.applied = true;
    this.archive.append("apply", undefined, { counts, output }, "engine");
    this.archive.save();
  }

  /** Persist the code table (called at apply and at session close so panel
   *  renames survive even without an apply). */
  saveLedger(path: string): string {
    return this.ledger.save(path);
  }
}
