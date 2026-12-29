/**
 * 合成法律文书测试夹具（严守品牌封禁纪律：仅使用完全虚构的中性名称，零真实案件数据，零竞品品牌字样）。
 */

import {
  mkKey,
  plain,
  slot,
  type DocToken,
  type Ledger,
  type LNDoc,
  type SameEntityLink,
  type SeparatedAnonymizationLedgers,
  type SurfaceKey,
} from '../src/single_ledger.ts';

/** 夹具 1：民事判决书（按写法分记全称与简称 + SameEntityLink 旁路给 JC + 法官/律师/案号/金额不动） */
export const judgmentFixture = (() => {
  const fullOrg = mkKey('海城星河科技有限公司');
  const shortOrg = mkKey('星河科技');
  const repPerson = mkKey('张伟');
  const defOrg = mkKey('明远建筑工程有限公司');

  const ledger: Ledger = {
    entries: [
      [fullOrg, '〈法人A〉'],
      [shortOrg, '〈法人B〉'],
      [repPerson, '〈自然人A〉'],
      [defOrg, '〈法人C〉'],
    ],
  };

  const jcSameLinks: SameEntityLink[] = [
    { lhsId: '〈法人A〉', rhsId: '〈法人B〉', evidence: 'G_judg.ShortNameClause' },
  ];

  const doc: DocToken<SurfaceKey>[] = [
    plain('案号：(2026)海民初1024号。原告：'),
    slot(fullOrg),
    plain('（以下简称“'),
    slot(shortOrg),
    plain('”），法定代表人：'),
    slot(repPerson),
    plain('，委托诉讼代理人：周衡，海城明诚律师事务所律师。被告：'),
    slot(defOrg),
    plain('。本院查明，2025年3月1日，'),
    slot(shortOrg),
    plain('向'),
    slot(defOrg),
    plain('支付工程款1200000元。审判长：陈肃；书记员：林静。'),
  ];

  return { ledger, jcSameLinks, doc };
})();

/** 夹具 2：#15 同名不同人拆分（原告张伟 vs 被告张伟 → 两个独立纯代号，还原皆回“张伟”） */
export const homonymSplitFixture = (() => {
  const plaintiff = mkKey('张伟', 'plaintiff');
  const defendant = mkKey('张伟', 'defendant');
  const ledger: Ledger = {
    entries: [
      [plaintiff, '〈原告A〉'],
      [defendant, '〈被告A〉'],
    ],
  };
  const doc: DocToken<SurfaceKey>[] = [
    plain('原告'),
    slot(plaintiff),
    plain('诉被告'),
    slot(defendant),
    plain('民间借贷纠纷一案，'),
    slot(plaintiff),
    plain('提交借条称'),
    slot(defendant),
    plain('借款50000元。'),
  ];
  return { plaintiff, defendant, ledger, doc };
})();

/** 夹具 3：精准反例夹具（空账本满足 ②不撞，但账外存在 splitTag ≠ null 导致词元级 ③可逆失败） */
export const splitTagCounterexampleFixture = (() => {
  const unrecordedSplit = mkKey('张伟', 'plaintiff');
  const ledger: Ledger = { entries: [] };
  const doc: DocToken<SurfaceKey>[] = [
    plain('原告'),
    slot(unrecordedSplit),
    plain('到庭参加诉讼。'),
  ];
  return { unrecordedSplit, ledger, doc };
})();

/** 夹具 4：和常用词同名的写法（“平安”“高峰”仅替换被文法认成提及的 slot，普通词保留在 plain） */
export const commonWordHomonymFixture = (() => {
  const personPingAn = mkKey('平安');
  const personGaoFeng = mkKey('高峰');
  const ledger: Ledger = {
    entries: [
      [personPingAn, '〈原告A〉'],
      [personGaoFeng, '〈被告A〉'],
    ],
  };
  const doc: DocToken<SurfaceKey>[] = [
    plain('原告：'),
    slot(personPingAn),
    plain('；被告：'),
    slot(personGaoFeng),
    plain('。双方在用电高峰期平安完成交接。'),
  ];
  return { ledger, doc };
})();

/** 夹具 5：账不齐漏记夹具（案外人陈晓东未入账 → 必然击穿 ④净与账本键封闭） */
export const incompleteLeakFixture = (() => {
  const recorded = mkKey('张伟');
  const missed = mkKey('陈晓东');
  const ledger: Ledger = {
    entries: [[recorded, '〈原告A〉']],
  };
  const doc: DocToken<SurfaceKey>[] = [
    plain('原告'),
    slot(recorded),
    plain('与现场签收人'),
    slot(missed),
    plain('确认交付。'),
  ];
  return { recorded, missed, ledger, doc };
})();

/** 夹具 6：双账本隔离（本机可逆账 vs 上游“张某某”失真源表） */
export const dualLedgerFixture: SeparatedAnonymizationLedgers = {
  localReversible: {
    entries: [[mkKey('张伟'), '〈原告A〉']],
  },
  upstreamAnon: [
    ['张某某', '〈上游自然人1〉', 'lossySource'],
    ['某建筑公司', '〈上游机构1〉', 'lossySource'],
  ],
};

/** 夹具 7：LNDoc 闭合与含 fvar 未闭合对比 */
export const lnDocFixtures = (() => {
  const ledger: Ledger = {
    entries: [
      [mkKey('张伟'), '〈原告A〉'],
      [mkKey('明远建筑工程有限公司'), '〈被告A〉'],
    ],
  };
  const closedDoc: LNDoc = {
    kind: 'seq',
    d1: { kind: 'bvar', slotIdx: 0 },
    d2: {
      kind: 'seq',
      d1: { kind: 'keepLit', s: '起诉' },
      d2: { kind: 'rel', tag: 'Claim', slots: [0, 1], vals: ['50000'] },
    },
  };
  const openDocWithFvar: LNDoc = {
    kind: 'seq',
    d1: { kind: 'bvar', slotIdx: 0 },
    d2: { kind: 'fvar', residue: '案外人陈晓东到场见证' },
  };
  const outOfBoundsDoc: LNDoc = {
    kind: 'bvar',
    slotIdx: 2,
  };
  return { ledger, closedDoc, openDocWithFvar, outOfBoundsDoc };
})();
