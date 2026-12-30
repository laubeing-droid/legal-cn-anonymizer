// Synthetic declared-format coverage through the real renderer and independently selected verifier.
import { createEngine, type RenderPlanSpan } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { verifyDelivery } from '../src/verify/verify.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const formats: Array<{ id: string; family: string; value: string; changed: string }> = [
  { id: 'financial_hanzi', family: 'money.chinese', value: '壹拾元', changed: '贰拾元' },
  { id: 'currency_USD', family: 'money.en', value: 'USD 999', changed: 'USD 888' },
  { id: 'english_January', family: 'date.en', value: 'January 2, 2027', changed: 'January 3, 2027' },
  { id: 'financial_large', family: 'money.chinese', value: '壹仟贰佰叁拾元整', changed: '贰仟叁佰肆拾元整' },
  { id: 'hanzi_decimal', family: 'money.chinese', value: '三点五万元整', changed: '四点五万元整' },
  { id: 'arabic_plain', family: 'money.arabic', value: '321.1234元整', changed: '654.5678元整' },
  ...['人民币', '￥', '¥', 'RMB'].map((prefix, i) => ({ id: 'arabic_prefix_' + i, family: 'money.arabic', value: prefix + '12,345.6789万元整', changed: prefix + '23,456.7891万元整' })),
  { id: 'arabic_yi', family: 'money.arabic', value: '1.25亿元', changed: '2.25亿元' },
  ...['EUR', 'GBP', 'JPY', 'CNY', '$', '€', '£'].map((prefix, i) => ({ id: 'currency_other_' + i, family: 'money.en', value: prefix + ' 12,345.67', changed: prefix + ' 23,456.78' })),
  { id: 'chinese_date', family: 'date.cn', value: '2027年1月2日', changed: '2027年1月3日' },
  { id: 'chinese_date_without_day_suffix', family: 'date.cn', value: '2027年1月2', changed: '2027年1月3' },
  ...['Feb.', 'March', 'Apr', 'May', 'June', 'Jul.', 'August', 'Sept.', 'October', 'Nov', 'December'].map((month, i) => ({ id: 'english_month_' + i, family: 'date.en', value: month + ' 2nd, 2027', changed: month + ' 3rd, 2027' })),
];
export async function utilityFormatCases(legacyVerifier?: typeof verifyDelivery) {
  const person = '合成人甲', base = '申请人合成人甲。原金额100元，原签署日2026年11月20日。';
  const rows = [], legacyFixtures = [];
  for (const format of formats) for (const operation of ['add', 'duplicate', 'change', 'remove', 'unchanged', ...(format.family.startsWith('date') ? ['birthday_mask'] : [])]) {
    const input = operation === 'add' ? base : operation === 'birthday_mask' ? '出生日期' + format.value + '。' + base : base + '本项金额或法律日期：' + format.value + '。';
    const target = ['add', 'duplicate', 'unchanged'].includes(operation) ? person : format.value;
    const alias = operation === 'change' ? format.changed : operation === 'unchanged' ? '〈当事人甲〉' : format.value;
    const action = ['remove', 'birthday_mask'].includes(operation) ? 'fullMask' : 'code';
    const ledger = new CodeLedger('synthetic-format-test'), engine = createEngine({ mode: 'alias', ner: false, ledger });
    try {
      const start = input.indexOf(target), end = start + target.length;
      if (action === 'code') { const entry = ledger.allocateFor({ surface: target, splitTag: null }, '测试代号'); ledger.rename(entry.code, alias); }
      const plan = { spans: [{ start, end, type: 'name', action, provenance: 'manual', codeLabel: '测试代号', role: null } as RenderPlanSpan], ner: { available: false as const, reason: 'disabled' as const } };
      const rendered = await engine.scrubText(input, { plan });
      const report = legacyVerifier ? legacyVerifier({ inputText: input, outputText: rendered.text, spans: rendered.receipt.spans, ledger }) : rendered.receipt.verify;
      const expected = ['unchanged', 'birthday_mask'].includes(operation) ? 'pass' : 'fail';
      const row = { id: format.id + '_' + operation, family: format.family, operation, expectedUtility: expected, actualUtility: report.gates.utility, status: report.status, integrity: report.gates.integrity, moneyChanges: report.residuals.moneyInvariantFailures, dateChanges: report.residuals.legalDateInvariantFailures };
      rows.push(row);
      if (legacyVerifier && operation === 'add' && ['financial_hanzi', 'currency_USD', 'english_January'].includes(format.id)) legacyFixtures.push({ id: row.id, syntheticTestOnly: true, noHumanReviewClaim: true, input, output: rendered.text, plan: { ...plan, syntheticTestOnly: true, reviewerKind: 'automated-regression-fixture' }, verification: report });
    } finally { await engine.dispose(); }
  }
  return { rows, legacyFixtures };
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const workspace = resolve(import.meta.dirname, '../../../..'), legacyIndex = process.argv.indexOf('--legacy-verifier');
  const legacyPath = legacyIndex >= 0 ? resolve(workspace, process.argv[legacyIndex + 1]) : undefined;
  const legacy = legacyPath ? (await import(pathToFileURL(legacyPath).href)).verifyDelivery : undefined;
  const { rows, legacyFixtures } = await utilityFormatCases(legacy);
  const failures = rows.filter(row => row.actualUtility !== row.expectedUtility || row.integrity !== 'pass');
  if (process.argv.includes('--freeze-legacy-fixtures')) {
    if (!legacyPath) throw new Error('actual_legacy_verifier_required');
    writeFileSync(join(import.meta.dirname, '../test/fixtures/legacy-utility-approvals.json'), JSON.stringify({ schema: 'synthetic-old-verifier-reports-not-human-signatures', sourcePath: legacyPath, sourceSha256: createHash('sha256').update(readFileSync(legacyPath)).digest('hex'), fixtures: legacyFixtures }, null, 2), { flag: 'wx' });
  }
  console.log(JSON.stringify({ status: failures.length ? 'ACTUAL_DECLARED_UTILITY_FORMAT_FAILURE' : 'ACTUAL_DECLARED_UTILITY_FORMATS_VERIFIED', cases: rows.length, failures: failures.length, modelLoaded: false, legacyVerifierUsed: !!legacy, legacyVerifierSha256: legacyPath ? createHash('sha256').update(readFileSync(legacyPath)).digest('hex') : undefined, representativeBefore: rows.filter(row => ['financial_hanzi_add', 'currency_USD_add', 'english_January_add'].includes(row.id)), rows }));
  if (failures.length) process.exitCode = 1;
}
