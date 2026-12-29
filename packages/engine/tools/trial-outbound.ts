// Called by verify-editions with bytes actually signed in the local UI.
// The receiver gets POST bodies over loopback. Only counts and times are reported.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createStudioOutboundSession, remainingLiterals } from "../dist/index.js";

const prompts = [
  "付款日期是哪天？",
  "把上一条压缩到一百字。",
  "按时间顺序列成表格。",
  "继续。",
  "只列违约责任。",
  "给出对应页码。",
  "比较两版付款条款。",
  "从被告的角度改写。",
  "列出还缺哪些证据。",
  "把这段改成正式的律师函。",
];
export async function followup(vault: string, source: string, signed: string) {
  const received: any[] = [];
  const server = createServer(async (req, res) => {
    const buf: Buffer[] = [];
    for await (const chunk of req) buf.push(chunk);
    received.push(JSON.parse(Buffer.concat(buf).toString()));
    res.end("ok");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const recipient = "http://127.0.0.1:" + address.port + "/model";
    const required = ["维度智能", "周庆安", "苏明"];
    const id = readdirSync(join(vault, "review", "studio"))[0]!;
    const before = performance.now();
    const scope = {
      threadId: "local-test",
      matter: "new-matter",
      recipient,
      task: "合同问答",
      rules: "one",
      required,
      isCurrent: () => true,
    };
    const { prepareOutbound } = createStudioOutboundSession(vault, id, scope);
    const bindMs = performance.now() - before;
    const t0 = performance.now();
    const times: number[] = [],
      local: number[] = [];
    let pair = "";
    for (const question of prompts) {
      const start = performance.now();
      const request = {
        messages: [
          { role: "user", content: source },
          { role: "user", content: question },
        ],
        sessionId: scope.threadId,
      };
      const copy = await prepareOutbound({ channel: "pi-payload", request });
      local.push(performance.now() - start);
      assert.equal(request.messages[0]!.content, source);
      const res = await fetch(recipient, { method: "POST", body: JSON.stringify(copy), redirect: "error" });
      assert.equal(await res.text(), "ok");
      times.push(performance.now() - start);
      const got = received.at(-1);
      assert.equal(got.messages[0].content, signed);
      assert.equal(got.messages[1].content, question);
      assert.ok(!remainingLiterals(got.messages.map((m: any) => m.content).join(""), required));
      assert.ok(got.sessionId && got.sessionId !== scope.threadId);
      if (pair) assert.equal(pair, got.sessionId);
      pair = got.sessionId;
    }
    const wall = performance.now() - t0;
    const ordinary = () => prepareOutbound({ channel: "pi", request: { content: source } });
    await assert.rejects(
      prepareOutbound({ channel: "pi", request: { content: "第一个同名当事人是哪位？" } }),
      /review_new_text/,
    );
    assert.equal(received.length, prompts.length);
    const fmt = (n: number) => Math.round(n * 100) / 100;
    console.log(
      JSON.stringify({
        signedFollowUps: received.length,
        interruptions: 0,
        newAmbiguitiesPaused: 1,
        bindMs: fmt(bindMs),
        localMs: local.map(fmt),
        receivedMs: times.map(fmt),
        wallMs: fmt(wall),
      }),
    );
    return async () => assert.rejects(ordinary(), /stale/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}
