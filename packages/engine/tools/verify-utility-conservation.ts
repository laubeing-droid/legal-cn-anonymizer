// Real production ledger -> reviewed render plan -> renderer -> verifier. No model or file writes.
import { createEngine, type RenderPlanSpan } from '../src/engine.ts';
import { CodeLedger } from '../src/ledger/ledger.ts';
import { resolve } from 'node:path';

export async function utilityConservationCases() {
  const person = '合成人甲', amount = '100元', date = '2026年11月20日';
  const ordinary = `申请人${person}，合同价款${amount}，于${date}签署。`;
  const birthday = `出生日期1991年4月23日。合同签订日期${date}。价款${amount}。`;
  const cases = [
    { id: 'rename_adds_money', input: ordinary, target: person, alias: '200元', expect: 'fail', field: 'money', changes: 1 },
    { id: 'rename_adds_legal_date', input: ordinary, target: person, alias: '2027年1月2日', expect: 'fail', field: 'date', changes: 1 },
    { id: 'rename_duplicates_money', input: ordinary, target: person, alias: amount, expect: 'fail', field: 'money', changes: 1 },
    { id: 'rename_duplicates_legal_date', input: ordinary, target: person, alias: date, expect: 'fail', field: 'date', changes: 1 },
    { id: 'rename_adds_twice_same_money', input: ordinary, target: person, alias: '200元、200元', expect: 'fail', field: 'money', changes: 2 },
    { id: 'rename_adds_twice_same_date', input: ordinary, target: person, alias: '2027年1月2日、2027年1月2日', expect: 'fail', field: 'date', changes: 2 },
    { id: 'amount_changed', input: ordinary, target: amount, alias: '200元', expect: 'fail', field: 'money', changes: 1 },
    { id: 'legal_date_changed', input: ordinary, target: date, alias: '2027年1月2日', expect: 'fail', field: 'date', changes: 1 },
    { id: 'amount_removed', input: ordinary, target: amount, mask: true, expect: 'fail', field: 'money', changes: 1 },
    { id: 'legal_date_removed', input: ordinary, target: date, mask: true, expect: 'fail', field: 'date', changes: 1 },
    { id: 'ordinary_rename_keeps_facts', input: ordinary, target: person, alias: '〈当事人甲〉', expect: 'pass' },
    { id: 'unchanged_repeated_facts', input: ordinary + `结算仍为${amount}，签署仍在${date}。`, target: person, alias: '〈当事人甲〉', expect: 'pass' },
    { id: 'birth_prefix_masked', input: birthday, target: '1991年4月23日', mask: true, expect: 'pass' },
    { id: 'birth_suffix_masked', input: `1991年4月23日出生。签约${date}。价款${amount}。`, target: '1991年4月23日', mask: true, expect: 'pass' },
    { id: 'birthday_equals_legal_date', input: `出生日期${date}。签约${date}。价款${amount}。`, target: date, mask: true, expect: 'pass' },
    { id: 'birth_mask_does_not_allow_added_legal_date', input: birthday, target: '1991年4月23日', alias: '〈已隐去〉。签约2027年1月2日', expect: 'fail', field: 'date', changes: 1 },
  ] as const;
  const rows = [];
  for (const scenario of cases) {
    const ledger = new CodeLedger('synthetic-utility-audit');
    const engine = createEngine({ mode: 'alias', ner: false, ledger });
    try {
      const start = scenario.input.indexOf(scenario.target), end = start + scenario.target.length;
      const action = 'mask' in scenario ? 'fullMask' : 'code';
      if ('alias' in scenario) {
        const allocated = ledger.allocateFor({ surface: scenario.target, splitTag: null }, '测试代号');
        ledger.rename(allocated.code, scenario.alias);
      }
      const span: RenderPlanSpan = { start, end, type: 'name', action, provenance: 'manual', codeLabel: '测试代号', role: null };
      const spans = [span];
      if (scenario.id === 'birthday_equals_legal_date') {
        const kept = scenario.input.lastIndexOf(date);
        spans.push({ start: kept, end: kept + date.length, type: 'date', action: 'keep', provenance: 'manual', codeLabel: '法律日期', role: null });
      }
      const result = await engine.scrubText(scenario.input, { plan: { spans, ner: { available: false, reason: 'disabled' } } });
      const report = result.receipt.verify;
      rows.push({ id: scenario.id, expectedUtility: scenario.expect, actualUtility: report.gates.utility, status: report.status,
        moneyChanges: report.residuals.moneyInvariantFailures, dateChanges: report.residuals.legalDateInvariantFailures,
        expectedChanges: 'changes' in scenario ? scenario.changes : 0, changedField: 'field' in scenario ? scenario.field : undefined,
        privacy: report.gates.privacy, integrity: report.gates.integrity, modelLoaded: false, originalSurfacePrinted: false });
    } finally { await engine.dispose(); }
  }
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const rows = await utilityConservationCases();
  const failures = rows.filter(row => row.actualUtility !== row.expectedUtility || row.integrity !== 'pass');
  console.log(JSON.stringify({ status: failures.length ? 'ACTUAL_UTILITY_CONSERVATION_FAILURE' : 'ACTUAL_UTILITY_CONSERVATION_FIXED', cases: rows.length, failures: failures.length, neuralInference: false, rows }));
  if (failures.length) process.exitCode = 1;
}
