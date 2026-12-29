/**
 * PriorityChain TS 仲裁器：严格镜像 `AnonMathVerify/PriorityChain.lean`（施工单 v4.1 §0.5 站 3）。
 */

export type FieldDomain = 'structured' | 'semantic';

export interface FieldTag {
  readonly code: string;
  readonly domain: FieldDomain;
}

export type UniverseSignal =
  | { readonly kind: 'hit'; readonly tag: FieldTag }
  | { readonly kind: 'miss' };

export type ModelSignal =
  | { readonly kind: 'confident'; readonly tag: FieldTag }
  | { readonly kind: 'hesitant' }
  | { readonly kind: 'negative' };

export type ArbiterMode = 'lightweightOutbound' | 'strictReview';

export type ReceiptProvenance =
  | 'ruleOverride'
  | 'modelConfirmed'
  | 'defaultMasked'
  | 'notTriggered';

export type ArbiterDecision =
  | { readonly kind: 'act'; readonly tag: FieldTag; readonly provenance: ReceiptProvenance }
  | { readonly kind: 'maskFirstSend'; readonly provenance: ReceiptProvenance }
  | { readonly kind: 'holdForReview'; readonly provenance: ReceiptProvenance }
  | { readonly kind: 'keepUnchanged'; readonly provenance: ReceiptProvenance };

export function isProtected(d: ArbiterDecision): boolean {
  return d.kind !== 'keepUnchanged';
}

export function arbitrate(
  mode: ArbiterMode,
  u: UniverseSignal,
  m: ModelSignal,
): ArbiterDecision {
  if (u.kind === 'hit') {
    if (u.tag.domain === 'structured') {
      return { kind: 'act', tag: u.tag, provenance: 'ruleOverride' };
    }
    if (m.kind === 'confident' && m.tag.domain === 'semantic') {
      return { kind: 'act', tag: m.tag, provenance: 'modelConfirmed' };
    }
    return { kind: 'act', tag: u.tag, provenance: 'ruleOverride' };
  }
  // u.kind === 'miss' —— 宇宙未命中 ≠ 不存在，绝不否决模型笃定
  if (m.kind === 'confident') {
    return { kind: 'act', tag: m.tag, provenance: 'modelConfirmed' };
  }
  if (m.kind === 'hesitant') {
    return mode === 'lightweightOutbound'
      ? { kind: 'maskFirstSend', provenance: 'defaultMasked' }
      : { kind: 'holdForReview', provenance: 'defaultMasked' };
  }
  return { kind: 'keepUnchanged', provenance: 'notTriggered' };
}
