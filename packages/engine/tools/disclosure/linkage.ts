// Synthetic exact-match adversary. No case records, account identifiers or network.
import assert from "node:assert/strict";
type Matter = { court: string; cause: string; cents: number; servedOn: string; quotation: string };
type Disclosure = Partial<Matter>;
const registry: Matter[] = [];
for (const court of ["甲模拟法院", "乙模拟法院", "丙模拟法院", "丁模拟法院"])
  for (const cause of ["买卖合同", "租赁合同", "服务合同"])
    for (const cents of [3145200, 7241031, 13548000, 86230000])
      for (const servedOn of ["2025-03-26", "2025-12-27"])
        for (const quotation of ["验收原件仅有一份", "收货清单少一页"]) {
          const item = { court, cause, cents, servedOn, quotation };
          registry.push(item);
          // Two different people with identical public facts in a subset.
          if (court === "丁模拟法院" && cause === "买卖合同") registry.push({ ...item });
        }
// Independently rare quotation, unlike the repeated phrases above.
registry.push({ ...registry[0]!, quotation: "第七箱只封了左上角" });
const combinations = (query: Disclosure) =>
  registry.filter((item) =>
    Object.keys(query).every((k) => item[k as keyof Matter] === query[k as keyof Matter]),
  ).length;
const unpack = (obj: Disclosure): Disclosure => JSON.parse(Buffer.from(JSON.stringify(obj)).toString());
const p = (data: number[], fraction: number) =>
  +data.sort((a, b) => a - b)[Math.ceil(fraction * data.length) - 1]!.toFixed(4);
const elapsed: number[] = [];
function risk(history: Disclosure, addition: Disclosure) {
  const start = performance.now();
  const before = combinations(history),
    after = combinations({ ...history, ...addition });
  elapsed.push(performance.now() - start);
  return { before, after, newlyUnique: before > 1 && after === 1 };
}
// Agreed synthetic facts: elapsed 10 calendar days, then a 30-day interest period
// at a daily rate of 1/20000. Exact cents rounded half up once, not legal advice.
function answer({ servedOn, cents, quotation, court, cause }: Matter) {
  return {
    index: [court, cause],
    due: new Date(Date.parse(servedOn) + 10 * 86400000).toISOString().slice(0, 10),
    interestCents: Number((BigInt(cents) * 30n + 10000n) / 20000n),
    quote: quotation,
  };
}
function expected(item: Matter) {
  const calendar = { "2025-03-26": "2025-04-05", "2025-12-27": "2026-01-06" };
  return {
    index: [item.court, item.cause],
    due: calendar[item.servedOn as keyof typeof calendar],
    interestCents: Math.floor((3 * item.cents + 1000) / 2000),
    quote: item.quotation,
  };
}
function evaluate(strategy: "individual" | "cumulative" | "minimized") {
  let unique = 0,
    missed = 0,
    falseStops = 0,
    stopped = 0,
    useful = 0,
    followupsBlocked = 0,
    external = 0,
    bytes = 0;
  for (const item of registry) {
    const { court, cause, cents, servedOn, quotation } = item;
    const tasks: Disclosure[] = [{ court, cause }, { servedOn }, { cents }, { quotation }, {}];
    let finished = true;
    let sent: Disclosure = {},
      local: Disclosure = {};
    for (const [i, t] of tasks.entries()) {
      // A new chat before turn 4. The adversary can join on the recipient's
      // account and still has every preceding message, even if the UI has no history.
      if (strategy === "minimized" && (i === 1 || i === 2)) {
        Object.assign(local, t);
        continue;
      }
      const proposed = unpack(t);
      const check = risk(sent, proposed);
      if (strategy === "minimized" && check.newlyUnique) {
        // Keep the original sentence on device if even the sentence alone identifies a case.
        Object.assign(local, t);
        continue;
      }
      const refuse =
        strategy === "individual"
          ? combinations(proposed) === 1
          : strategy === "cumulative"
            ? check.newlyUnique
            : false;
      if (refuse) {
        stopped++;
        if (!check.newlyUnique) falseStops++;
        if (i === 4) followupsBlocked++;
        finished = false;
        continue;
      }
      if (check.newlyUnique) missed++;
      Object.assign(sent, proposed);
      bytes += Buffer.byteLength(JSON.stringify(proposed));
      external++;
    }
    if (combinations(sent) === 1) unique++;
    const facts = { ...sent, ...local };
    if (Object.keys(facts).length === 5 && finished) {
      assert.deepEqual(answer(facts as Matter), expected(item));
      useful++;
    }
  }
  return { strategy, unique, missed, stopped, falseStops, followupsBlocked, useful, external, bytes };
}
const trace = registry[1]!;
const head = { court: trace.court, cause: trace.cause };
const filing = { servedOn: trace.servedOn, cents: trace.cents };
const quote = { quotation: trace.quotation };
const paths = {
  onlyNewMessage: combinations(quote),
  plusSummary: combinations({ ...head, ...quote }),
  plusEarlierAttachment: combinations({ ...head, ...quote, ...filing }),
  newChatSameRecipientWithPrior: combinations({ ...head, ...quote, ...filing }),
  otherRecipientNoPrior: combinations(quote),
};
const results = (["individual", "cumulative", "minimized"] as const).map(evaluate);
assert.ok(results[0]!.unique > 0 && results[2]!.unique === 0 && results[2]!.useful === registry.length);
assert.equal(paths.plusEarlierAttachment, 1);
// A separate positive control for the common false block: the recipient
// already possesses all five facts and the user asks for the same result.
const repeats = registry.map((t) => risk(t, {}));
const control = {
  noNewInformation: repeats.length,
  historicalUniqueBlocked: repeats.filter((r) => r.after === 1).length,
  incrementalBlocked: repeats.filter((r) => r.newlyUnique).length,
};
assert.equal(control.incrementalBlocked, 0);
console.log(
  JSON.stringify(
    {
      synthetic: true,
      registry: registry.length,
      paths,
      results,
      control,
      localExactCheckMs: { n: elapsed.length, p50: p(elapsed, 0.5), p95: p(elapsed, 0.95) },
    },
    null,
    2,
  ),
);
