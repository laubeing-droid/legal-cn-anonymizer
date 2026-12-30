/**
 * T1：产出 4 §1 四性质 TypeScript Property-Test 断言套件
 * 运行：node --test test/ledger_properties.test.ts
 * 覆蓋：往返恒等 / 单射不撞 / 同名拆号 / 账本键封闭 / LNDoc 闭合 / 双账本隔离 / 精准反例
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkSeparatedValid,
  docTokensEqual,
  isCleanOn,
  isCompleteFor,
  isDisjointInjective,
  isLedgerKeyClosed,
  isReservedVar,
  isReversibleOn,
  isSurfaceReversibleOn,
  ledgerBwd,
  ledgerFwd,
  ledgerKeys,
  ledgerVals,
  lnDocInstantiate,
  lnDocIsClosed,
  lnDocRenderNominal,
  mkKey,
  plain,
  plainTexts,
  registerFresh,
  renderSurface,
  restore,
  restoreSeparated,
  scrub,
  sensitiveMentions,
  sensitiveSurfaces,
  slot,
  surfaceKeyEq,
  surfaceKeyId,
  type DocToken,
  type Ledger,
  type LNDoc,
  type SurfaceKey,
} from '../src/single_ledger.ts';
import { createPrng, runProperty, type Prng } from '../src/prng.ts';
import {
  commonWordHomonymFixture,
  dualLedgerFixture,
  homonymSplitFixture,
  incompleteLeakFixture,
  judgmentFixture,
  lnDocFixtures,
  splitTagCounterexampleFixture,
} from './fixtures.ts';

/* ---------------- 随机生成器（严格合法 + 受控缺陷） ---------------- */

const SAMPLE_SURFACES = [
  '张伟', '李明', '王芳', '陈晓东', '秦朗', '平安', '高峰', '周静',
  '海城星河科技有限公司', '星河科技', '明远建筑工程有限公司', '宏达物流集团',
  '老张', '中建三局', '南山商贸中心',
] as const;

const SAMPLE_PLAINS = [
  '原告', '被告', '本院认为', '借款金额50000元', '(2026)海民初1024号',
  '2025年3月1日', '平安无事', '用电高峰', '审判长：陈肃', '委托诉讼代理人：周衡',
  '其法定代表人', '该公司', '上述当事人', '双方同意调解',
] as const;

const SAMPLE_TAGS = ['plaintiff', 'defendant', 'thirdParty', 'guarantor', 'witness'] as const;

interface GeneratedCase {
  ledger: Ledger;
  doc: DocToken<SurfaceKey>[];
}

function genCompleteDisjointCase(rng: Prng): GeneratedCase {
  const numKeys = rng.int(1, 8);
  const keys: SurfaceKey[] = [];
  const usedKeyIds = new Set<string>();
  let attempt = 0;
  while (keys.length < numKeys && attempt < 50) {
    attempt++;
    const surf = rng.pick(SAMPLE_SURFACES);
    const tag = rng.bool(0.35) ? rng.pick(SAMPLE_TAGS) : null;
    const k = mkKey(surf, tag);
    const id = surfaceKeyId(k);
    if (!usedKeyIds.has(id)) {
      usedKeyIds.add(id);
      keys.push(k);
    }
  }
  const entries: Array<[SurfaceKey, string]> = keys.map((k, idx) => [k, `〈实体_${idx + 1}〉`]);
  const docLen = rng.int(2, 24);
  const doc: DocToken<SurfaceKey>[] = [];
  for (let i = 0; i < docLen; i++) {
    if (rng.bool(0.55)) {
      doc.push(slot(rng.pick(keys)));
    } else {
      doc.push(plain(rng.pick(SAMPLE_PLAINS)));
    }
  }
  return { ledger: { entries }, doc };
}

function genIncompleteDisjointCase(rng: Prng): GeneratedCase {
  const base = genCompleteDisjointCase(rng);
  const kept = base.ledger.entries.filter(() => rng.bool(0.6));
  return { ledger: { entries: kept }, doc: base.doc };
}

function genRandomLNDoc(rng: Prng, ledgerLen: number, depth = 0): LNDoc {
  if (depth >= 3) {
    const choice = rng.int(0, 2);
    if (choice === 0) return { kind: 'keepLit', s: rng.pick(SAMPLE_PLAINS) };
    if (choice === 1) return { kind: 'bvar', slotIdx: rng.int(0, ledgerLen + 2) };
    return { kind: 'fvar', residue: rng.pick(SAMPLE_SURFACES) };
  }
  const kind = rng.int(0, 4);
  if (kind === 0) return { kind: 'keepLit', s: rng.pick(SAMPLE_PLAINS) };
  if (kind === 1) return { kind: 'bvar', slotIdx: rng.int(0, ledgerLen + 2) };
  if (kind === 2) return { kind: 'fvar', residue: rng.pick(SAMPLE_SURFACES) };
  if (kind === 3) {
    return {
      kind: 'seq',
      d1: genRandomLNDoc(rng, ledgerLen, depth + 1),
      d2: genRandomLNDoc(rng, ledgerLen, depth + 1),
    };
  }
  const nSlots = rng.int(0, 4);
  const slots: number[] = [];
  for (let i = 0; i < nSlots; i++) slots.push(rng.int(0, ledgerLen + 2));
  return { kind: 'rel', tag: 'Claim', slots, vals: ['10000'] };
}

/* ========================================================================
 * A. 合成法律文书夹具确定性断言（A1–A8）
 * ======================================================================== */

test('A1 [夹具·判决书] 按写法分记全称/简称不并槽，四性质全过，法官律师保留原文', () => {
  const { ledger, jcSameLinks, doc } = judgmentFixture;
  assert.equal(isCompleteFor(ledger, doc), true);
  assert.equal(isDisjointInjective(ledger, doc), true);
  assert.equal(isReversibleOn(ledger, doc), true);
  assert.equal(isCleanOn(ledger, doc), true);
  assert.equal(isLedgerKeyClosed(ledger, doc), true);

  // 全称与简称拥有不同纯代号，不并槽；SameEntityLink 只在旁路记录
  assert.notEqual(ledgerFwd(ledger, mkKey('海城星河科技有限公司')), ledgerFwd(ledger, mkKey('星河科技')));
  assert.equal(jcSameLinks.length, 1);
  assert.equal(jcSameLinks[0]!.lhsId, '〈法人A〉');
  assert.equal(jcSameLinks[0]!.rhsId, '〈法人B〉');

  // 脱敏稿中保留法官/律师/案号/金额，且不含当事人真名
  const sanText = scrub(ledger, doc).map((t) => (t.kind === 'plain' ? t.text : t.val)).join('');
  assert.ok(sanText.includes('(2026)海民初1024号'));
  assert.ok(sanText.includes('审判长：陈肃'));
  assert.ok(sanText.includes('1200000元'));
  assert.ok(!sanText.includes('海城星河科技有限公司'));
  assert.ok(!sanText.includes('星河科技'));
  assert.ok(!sanText.includes('张伟'));
});

test('A2 [夹具·#15同名拆号] 原告张伟与被告张伟拆为两纯代号，词元级分得清、文本级双回张伟', () => {
  const { plaintiff, defendant, ledger, doc } = homonymSplitFixture;
  assert.equal(isCompleteFor(ledger, doc), true);
  assert.equal(isDisjointInjective(ledger, doc), true);
  assert.equal(isReversibleOn(ledger, doc), true);
  assert.equal(isCleanOn(ledger, doc), true);

  const uP = ledgerFwd(ledger, plaintiff);
  const uD = ledgerFwd(ledger, defendant);
  assert.equal(uP, '〈原告A〉');
  assert.equal(uD, '〈被告A〉');
  assert.notEqual(uP, uD);

  // 反向查账精准区隔 splitTag
  assert.deepEqual(ledgerBwd(ledger, uP!), plaintiff);
  assert.deepEqual(ledgerBwd(ledger, uD!), defendant);

  // 表面文本还原双双翻回“张伟”
  const restoredText = renderSurface(restore(ledger, scrub(ledger, doc))).join('');
  assert.equal(restoredText, '原告张伟诉被告张伟民间借贷纠纷一案，张伟提交借条称张伟借款50000元。');
});

test('A3 [夹具·精准反例] 仅满足 ②不撞 时，账外带 splitTag 槽位击穿词元级 ③可逆（表面文本仍可逆）', () => {
  const { ledger, doc } = splitTagCounterexampleFixture;
  assert.equal(isDisjointInjective(ledger, doc), true, '空账本平凡满足 ②不撞');
  assert.equal(isCompleteFor(ledger, doc), false, '账本未齐');
  assert.equal(isReversibleOn(ledger, doc), false, '词元级 restore 丢失 splitTag，必为反例！');
  assert.equal(isSurfaceReversibleOn(ledger, doc), true, '但表面文本渲染仍恒等');
  assert.equal(isCleanOn(ledger, doc), false, '漏记真名必击穿 ④净');
});

test('A4 [夹具·常用词同名] “平安/高峰”仅换被认成提及的 slot，普通词原样保留', () => {
  const { ledger, doc } = commonWordHomonymFixture;
  assert.equal(isCompleteFor(ledger, doc), true);
  assert.equal(isDisjointInjective(ledger, doc), true);
  assert.equal(isReversibleOn(ledger, doc), true);
  assert.equal(isCleanOn(ledger, doc), true);

  const sanText = scrub(ledger, doc).map((t) => (t.kind === 'plain' ? t.text : t.val)).join('');
  assert.ok(sanText.includes('原告：〈原告A〉'));
  assert.ok(sanText.includes('被告：〈被告A〉'));
  assert.ok(sanText.includes('双方在用电高峰期平安完成交接。'));
});

test('A5 [夹具·账不齐逆否] 漏记案外人陈晓东必然击穿 ④净 与账本键封闭', () => {
  const { ledger, doc } = incompleteLeakFixture;
  assert.equal(isDisjointInjective(ledger, doc), true);
  assert.equal(isCompleteFor(ledger, doc), false);
  assert.equal(isCleanOn(ledger, doc), false);
  assert.equal(isLedgerKeyClosed(ledger, doc), false);
  const sanSlots = scrub(ledger, doc).filter((t) => t.kind === 'slot').map((t) => t.val);
  assert.ok(sanSlots.includes('陈晓东'), '未入账写法在 scrub 输出中直接裸留');
});

test('A6 [夹具·双账本隔离] 上游“张某某”还原恒标 lossySource，绝不混充本机真名', () => {
  assert.equal(checkSeparatedValid(dualLedgerFixture), true);
  assert.deepEqual(restoreSeparated(dualLedgerFixture, '〈原告A〉'), ['张伟', 'rawOriginal']);
  assert.deepEqual(restoreSeparated(dualLedgerFixture, '〈上游自然人1〉'), ['张某某', 'lossySource']);
  assert.deepEqual(restoreSeparated(dualLedgerFixture, '〈上游机构1〉'), ['某建筑公司', 'lossySource']);
  assert.equal(restoreSeparated(dualLedgerFixture, '〈不存在〉'), null);
});

test('A7 [夹具·LNDoc闭合] 闭合 AST 可渲染与实例化；含 fvar 或越界下标必 fail-closed 拒签', () => {
  const { ledger, closedDoc, openDocWithFvar, outOfBoundsDoc } = lnDocFixtures;
  assert.equal(lnDocIsClosed(ledger.entries.length, closedDoc), true);
  assert.equal(lnDocRenderNominal(ledger, closedDoc), '〈原告A〉起诉Claim(〈原告A〉,〈被告A〉)');
  assert.equal(lnDocInstantiate(ledger, closedDoc), '张伟起诉Claim(张伟,明远建筑工程有限公司)');

  assert.equal(lnDocIsClosed(ledger.entries.length, openDocWithFvar), false);
  assert.equal(lnDocRenderNominal(ledger, openDocWithFvar), null, '含 fvar 拒绝签发闭稿');

  assert.equal(lnDocIsClosed(ledger.entries.length, outOfBoundsDoc), false);
  assert.equal(lnDocRenderNominal(ledger, outOfBoundsDoc), null, '越界 bvar 拒绝签发');
  assert.equal(lnDocInstantiate(ledger, outOfBoundsDoc), null);
});

/* ========================================================================
 * B. 属性测试组（P1–P10：每项 500 轮确定性种子随机用例，共 5000 轮）
 * ======================================================================== */

const TRIALS = 500;

test(`P1 [属性·往返恒等强形式] ①齐 ∧ ②不撞 ⇒ restore(scrub(doc)) == doc (${TRIALS} trials)`, () => {
  const rep = runProperty('P1-roundtrip-strong', 2026112601, TRIALS, genCompleteDisjointCase, ({ ledger, doc }) => {
    if (!isCompleteFor(ledger, doc) || !isDisjointInjective(ledger, doc)) {
      return 'generator precondition violated';
    }
    return isReversibleOn(ledger, doc) ? true : 'restore(scrub(doc)) != doc';
  });
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P2 [属性·往返精准充要界] 仅 ②不撞 ⇒ 表面文本往返恒成立；词元级往返 ⇔ 账外全 splitTag=null (${TRIALS} trials)`, () => {
  const rep = runProperty('P2-roundtrip-iff-boundary', 2026112602, TRIALS, genIncompleteDisjointCase, ({ ledger, doc }) => {
    if (!isDisjointInjective(ledger, doc)) return 'generator precondition violated';
    if (!isSurfaceReversibleOn(ledger, doc)) return 'surface roundtrip failed under IsDisjointInjective';
    const keySet = new Set(ledgerKeys(ledger).map(surfaceKeyId));
    const outsideAllNone = sensitiveMentions(doc).every(
      (k) => keySet.has(surfaceKeyId(k)) || k.splitTag === null,
    );
    const rev = isReversibleOn(ledger, doc);
    return rev === outsideAllNone
      ? true
      : `iff mismatch: isReversibleOn=${rev}, outsideAllNone=${outsideAllNone}`;
  });
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P3 [属性·单射不撞] fwd/bwd 双向互逆、无保留变量、无原文碰撞 (${TRIALS} trials)`, () => {
  const rep = runProperty('P3-bijective-fresh', 2026112603, TRIALS, genCompleteDisjointCase, ({ ledger, doc }) => {
    if (!isDisjointInjective(ledger, doc)) return 'disjoint-injective failed';
    const sens = sensitiveSurfaces(doc);
    const pln = plainTexts(doc);
    for (const [k, u] of ledger.entries) {
      if (ledgerFwd(ledger, k) !== u) return `fwd(${surfaceKeyId(k)}) != ${u}`;
      const back = ledgerBwd(ledger, u);
      if (back === null || !surfaceKeyEq(back, k)) return `bwd(${u}) != ${surfaceKeyId(k)}`;
      if (isReservedVar(u)) return `reserved var collision: ${u}`;
      if (sens.has(u) || pln.has(u)) return `freshness collision: ${u}`;
    }
    // 任意两个不同键对应的未知数必不同
    for (let i = 0; i < ledger.entries.length; i++) {
      for (let j = i + 1; j < ledger.entries.length; j++) {
        const [k1, u1] = ledger.entries[i]!;
        const [k2, u2] = ledger.entries[j]!;
        if (surfaceKeyEq(k1, k2)) return 'duplicate keys';
        if (u1 === u2) return 'duplicate vals';
      }
    }
    return true;
  });
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P4 [属性·#15同名拆号] 2~6 个同名不同 splitTag 主体必获相异纯代号且还原同回原名 (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P4-homonym-splitting',
    2026112604,
    TRIALS,
    (rng) => {
      const surface = rng.pick(SAMPLE_SURFACES);
      const count = rng.int(2, 6);
      const keys: SurfaceKey[] = Array.from({ length: count }, (_, idx) =>
        mkKey(surface, `role_${idx}`),
      );
      const ledger: Ledger = {
        entries: keys.map((k, idx) => [k, `〈角色号_${idx + 1}〉`]),
      };
      const doc: DocToken<SurfaceKey>[] = keys.flatMap((k) => [plain('：'), slot(k)]);
      return { surface, keys, ledger, doc };
    },
    ({ surface, keys, ledger, doc }) => {
      if (!isDisjointInjective(ledger, doc)) return 'not disjoint-injective';
      const ids = keys.map((k) => ledgerFwd(ledger, k));
      if (ids.some((id) => id === null)) return 'missing fwd';
      if (new Set(ids).size !== keys.length) return 'homonym split collided into same UnknownId';
      if (!isReversibleOn(ledger, doc)) return 'token-level restore failed';
      const restoredSlots = restore(ledger, scrub(ledger, doc))
        .filter((t) => t.kind === 'slot')
        .map((t) => t.val.surface);
      if (!restoredSlots.every((s) => s === surface)) return 'surface render mismatch';
      return true;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P5 [属性·账本键封闭与④净] ①齐 ∧ ②不撞 ⇒ ④净 ∧ 所有输出 slot 封闭于 L.vals 且 bwd 命中 L.keys (${TRIALS} trials)`, () => {
  const rep = runProperty('P5-clean-and-closed', 2026112605, TRIALS, genCompleteDisjointCase, ({ ledger, doc }) => {
    if (!isCleanOn(ledger, doc)) return 'IsCleanOn failed';
    if (!isLedgerKeyClosed(ledger, doc)) return 'LedgerKeyClosed failed';
    return true;
  });
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P6 [属性·逆否推论] 从文档提及集合中随机删掉任一账本条目必击穿 ④净 (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P6-contrapositive-leak',
    2026112606,
    TRIALS,
    (rng) => {
      let c = genCompleteDisjointCase(rng);
      while (sensitiveMentions(c.doc).length === 0) c = genCompleteDisjointCase(rng);
      const dropKey = rng.pick(sensitiveMentions(c.doc));
      const brokenLedger: Ledger = {
        entries: c.ledger.entries.filter(([k]) => !surfaceKeyEq(k, dropKey)),
      };
      return { dropKey, brokenLedger, doc: c.doc };
    },
    ({ dropKey, brokenLedger, doc }) => {
      if (isCompleteFor(brokenLedger, doc)) return 'still complete after dropping used key';
      if (isCleanOn(brokenLedger, doc)) return 'clean remained true despite missing key!';
      const rawSlots = scrub(brokenLedger, doc)
        .filter((t) => t.kind === 'slot')
        .map((t) => t.val);
      if (!rawSlots.includes(dropKey.surface)) return 'dropped surface did not appear in scrub output';
      return true;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P7 [属性·增量按写法登记] registerFresh 永不自动并槽且保持 ②不撞 (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P7-incremental-register',
    2026112607,
    TRIALS,
    (rng) => {
      const c = genCompleteDisjointCase(rng);
      const freshKey = mkKey(`新增写法_${rng.int(1000, 9999)}`, rng.bool() ? 'extra' : null);
      const freshId = `〈新增代号_${rng.int(1000, 9999)}〉`;
      return { c, freshKey, freshId };
    },
    ({ c, freshKey, freshId }) => {
      const next = registerFresh(c.ledger, freshKey, freshId);
      if (next.entries.length !== c.ledger.entries.length + 1) return 'entry count did not increment';
      if (!isDisjointInjective(next, c.doc)) return 'registerFresh broke IsDisjointInjective';
      if (ledgerFwd(next, freshKey) !== freshId) return 'fresh key not retrievable';
      return true;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P8 [属性·LNDoc闭合充要性] lnDocIsClosed(len, d) ⇔ (lnDocRenderNominal(L, d) !== null) (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P8-lndoc-closure-iff',
    2026112608,
    TRIALS,
    (rng) => {
      const c = genCompleteDisjointCase(rng);
      const lnDoc = genRandomLNDoc(rng, c.ledger.entries.length);
      return { ledger: c.ledger, lnDoc };
    },
    ({ ledger, lnDoc }) => {
      const closed = lnDocIsClosed(ledger.entries.length, lnDoc);
      const nom = lnDocRenderNominal(ledger, lnDoc);
      const inst = lnDocInstantiate(ledger, lnDoc);
      if (closed !== (nom !== null)) {
        return `closure iff violated: closed=${closed}, renderNominal=${nom}`;
      }
      if (closed && inst === null) {
        return 'closed LNDoc failed instantiate';
      }
      return true;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P9 [属性·双账本隔离] 不交双账本下，上游占位符还原恒带 lossySource (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P9-dual-ledger-isolation',
    2026112609,
    TRIALS,
    (rng) => {
      const c = genCompleteDisjointCase(rng);
      const upCount = rng.int(1, 4);
      const upstreamAnon = Array.from({ length: upCount }, (_, i) => [
        `上游某_${i}`,
        `〈上游占位_${i}〉`,
        'lossySource' as const,
      ] as const);
      return { localReversible: c.ledger, upstreamAnon };
    },
    (sep) => {
      if (!checkSeparatedValid(sep)) return 'separated ledger validity failed';
      for (const [surf, u] of sep.upstreamAnon) {
        const res = restoreSeparated(sep, u);
        if (res === null || res[0] !== surf || res[1] !== 'lossySource') {
          return `upstream restore mismatch for ${u}: ${JSON.stringify(res)}`;
        }
      }
      for (const [k, u] of sep.localReversible.entries) {
        const res = restoreSeparated(sep, u);
        if (res === null || res[0] !== k.surface || res[1] !== 'rawOriginal') {
          return `local restore mismatch for ${u}: ${JSON.stringify(res)}`;
        }
      }
      return true;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test(`P10 [负向属性·破坏性注入] 注入保留变量/重复键/重复值/原文碰撞时 ②不撞 必判 false (${TRIALS} trials)`, () => {
  const rep = runProperty(
    'P10-negative-disjoint-injection',
    2026112610,
    TRIALS,
    (rng) => {
      const c = genCompleteDisjointCase(rng);
      const faultKind = rng.int(0, 4);
      const entries = [...c.ledger.entries];
      if (faultKind === 0) {
        // 注入保留变量 X/Y/Z
        entries[0] = [entries[0]![0], rng.pick(['X', 'Y', 'Z'])];
      } else if (faultKind === 1) {
        // 注入重复键
        entries.push([entries[0]![0], '〈重复键占位〉']);
      } else if (faultKind === 2) {
        // 注入重复值
        entries.push([mkKey('额外新主体'), entries[0]![1]]);
      } else if (faultKind === 3) {
        // 注入与原文敏感字面碰撞的值
        const sens = [...sensitiveSurfaces(c.doc)];
        const target = sens.length > 0 ? rng.pick(sens) : 'X';
        entries[0] = [entries[0]![0], target];
      } else {
        // 注入与普通文本碰撞的值
        const plns = [...plainTexts(c.doc)];
        const target = plns.length > 0 ? rng.pick(plns) : 'Y';
        entries[0] = [entries[0]![0], target];
      }
      return { faultKind, ledger: { entries }, doc: c.doc };
    },
    ({ faultKind, ledger, doc }) => {
      return isDisjointInjective(ledger, doc) === false
        ? true
        : `faultKind=${faultKind} escaped isDisjointInjective check!`;
    },
  );
  assert.equal(rep.passed, true, JSON.stringify(rep));
});

test('A8 [校验·值域确定性] 种子 42 两次运行生成序列完全一致（可复现性保障）', () => {
  const r1 = createPrng(42);
  const r2 = createPrng(42);
  for (let i = 0; i < 100; i++) {
    assert.equal(r1.int(0, 100000), r2.int(0, 100000));
  }
  assert.equal(ledgerVals(judgmentFixture.ledger).length, 4);
});
