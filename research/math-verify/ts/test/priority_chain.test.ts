/**
 * T3 / §3：站 3 三级优先链可机测断言套件
 * 覆盖：结构化字段规则必赢 / 语义字段模型赢 / 宇宙未命中绝不否决模型笃定 /
 * 轻档犹豫先遮再发 / 回执三档诚实溯源 / 单向覆盖单调性（全真值表穷举验证）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arbitrate,
  isProtected,
  type ArbiterMode,
  type FieldTag,
  type ModelSignal,
  type UniverseSignal,
} from '../src/priority_chain.ts';

const STRUCTURED_TAGS: readonly FieldTag[] = [
  { code: 'id_card', domain: 'structured' },
  { code: 'phone_mobile', domain: 'structured' },
  { code: 'bank_card', domain: 'structured' },
  { code: 'unified_social_credit', domain: 'structured' },
  { code: 'case_no', domain: 'structured' },
];

const SEMANTIC_TAGS: readonly FieldTag[] = [
  { code: 'PER', domain: 'semantic' },
  { code: 'ORG', domain: 'semantic' },
  { code: 'address', domain: 'semantic' },
];

const ALL_TAGS: readonly FieldTag[] = [...STRUCTURED_TAGS, ...SEMANTIC_TAGS];
const ALL_MODES: readonly ArbiterMode[] = ['lightweightOutbound', 'strictReview'];

const ALL_UNIVERSE_SIGNALS: readonly UniverseSignal[] = [
  { kind: 'miss' },
  ...ALL_TAGS.map((tag): UniverseSignal => ({ kind: 'hit', tag })),
];

const ALL_MODEL_SIGNALS: readonly ModelSignal[] = [
  { kind: 'negative' },
  { kind: 'hesitant' },
  ...ALL_TAGS.map((tag): ModelSignal => ({ kind: 'confident', tag })),
];

test('PC-1 [结构化字段规则必赢] 字段宇宙命中结构化字段时，无视模型一切输出一律 ruleOverride', () => {
  for (const mode of ALL_MODES) {
    for (const tu of STRUCTURED_TAGS) {
      for (const m of ALL_MODEL_SIGNALS) {
        const res = arbitrate(mode, { kind: 'hit', tag: tu }, m);
        assert.deepEqual(res, { kind: 'act', tag: tu, provenance: 'ruleOverride' });
      }
    }
  }
});

test('PC-2 [语义字段模型赢] 语义字段上模型笃定时按模型定并标 modelConfirmed', () => {
  for (const mode of ALL_MODES) {
    for (const tm of SEMANTIC_TAGS) {
      // 无论宇宙未命中还是语义词表命中，语义字段模型笃定均由模型定
      for (const tu of SEMANTIC_TAGS) {
        const resHit = arbitrate(mode, { kind: 'hit', tag: tu }, { kind: 'confident', tag: tm });
        assert.deepEqual(resHit, { kind: 'act', tag: tm, provenance: 'modelConfirmed' });
      }
      const resMiss = arbitrate(mode, { kind: 'miss' }, { kind: 'confident', tag: tm });
      assert.deepEqual(resMiss, { kind: 'act', tag: tm, provenance: 'modelConfirmed' });
    }
  }
});

test('PC-3 [T3单向性铁律] 字段宇宙未命中绝不否决模型笃定（未命中 ≠ 不存在）', () => {
  for (const mode of ALL_MODES) {
    for (const tm of ALL_TAGS) {
      const res = arbitrate(mode, { kind: 'miss' }, { kind: 'confident', tag: tm });
      assert.deepEqual(res, { kind: 'act', tag: tm, provenance: 'modelConfirmed' });
      assert.equal(isProtected(res), true);
    }
  }
});

test('PC-4 [规则覆盖犹豫] 模型犹豫时，任意字段宇宙确定性命中均覆盖为 ruleOverride', () => {
  for (const mode of ALL_MODES) {
    for (const tu of ALL_TAGS) {
      const res = arbitrate(mode, { kind: 'hit', tag: tu }, { kind: 'hesitant' });
      assert.deepEqual(res, { kind: 'act', tag: tu, provenance: 'ruleOverride' });
    }
  }
});

test('PC-5 [犹豫兜底与三档诚实回执] 轻档犹豫先遮再发标 defaultMasked，严审档挂起复核标 defaultMasked', () => {
  assert.deepEqual(
    arbitrate('lightweightOutbound', { kind: 'miss' }, { kind: 'hesitant' }),
    { kind: 'maskFirstSend', provenance: 'defaultMasked' },
  );
  assert.deepEqual(
    arbitrate('strictReview', { kind: 'miss' }, { kind: 'hesitant' }),
    { kind: 'holdForReview', provenance: 'defaultMasked' },
  );
});

test('PC-6 [全真值表穷举·诚实溯源 + 单向单调性] 全部输入组合零违约', () => {
  let checked = 0;
  for (const mode of ALL_MODES) {
    for (const u of ALL_UNIVERSE_SIGNALS) {
      for (const m of ALL_MODEL_SIGNALS) {
        checked++;
        const d = arbitrate(mode, u, m);
        // 诚实回执溯源不变量
        if (d.provenance === 'ruleOverride') assert.equal(u.kind, 'hit');
        if (d.provenance === 'modelConfirmed') assert.equal(m.kind, 'confident');
        if (d.provenance === 'defaultMasked') {
          assert.equal(u.kind, 'miss');
          assert.equal(m.kind, 'hesitant');
        }
        if (d.provenance === 'notTriggered') {
          assert.equal(u.kind, 'miss');
          assert.equal(m.kind, 'negative');
        }
        // 单向单调性：从 miss 增强到任意 hit 绝不退化为 keepUnchanged
        if (u.kind === 'miss' && isProtected(d)) {
          for (const tu of ALL_TAGS) {
            const strengthened = arbitrate(mode, { kind: 'hit', tag: tu }, m);
            assert.equal(isProtected(strengthened), true);
          }
        }
      }
    }
  }
  assert.ok(checked >= 150, `expected exhaustive matrix check, got ${checked}`);
});
