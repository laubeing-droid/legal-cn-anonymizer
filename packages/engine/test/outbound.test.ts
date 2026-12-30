import { test } from "node:test";
import assert from "node:assert/strict";
import { createOutboundSession, type OutboundScope } from "../src/outbound.ts";
import { remainingLiterals } from "../src/verify/literals.ts";
const dir = "/tmp/合成测试事项/收据.png";
const setup: OutboundScope = {
  matter: "A",
  version: "1",
  rules: "A1",
  recipient: "local synthetic",
  task: "answer",
  threadId: "local-thread",
  isCurrent: () => true,
  required: ["维度智能"],
  tools: [{ tool: "read", field: "path", value: dir }],
  reviewed: [
    { original: "维度", copy: "维度" },
    { original: "智能", copy: "智能" },
  ],
};
const request = (content: string) => ({ channel: "pi", request: { messages: [{ role: "user", content }] } });
test("Known instructions, spaced variants, joined messages and unrelated new text are treated separately", async () => {
  const { prepareOutbound } = createOutboundSession(setup);
  const rows = [];
  for (const variant of ["维度智能", "维度 智能", "维度\n智能", "维\u200b度智 能"]) {
    const out = (await prepareOutbound(request("这笔款是付给" + variant + "的。"))) as any;
    assert.ok(!remainingLiterals(out.messages[0].content, setup.required));
    rows.push(out.messages[0].content);
  }
  assert.equal(new Set(rows).size, 1);
  await assert.rejects(
    prepareOutbound({ channel: "pi", request: { messages: [{ content: "维度" }, { content: "智能" }] } }),
    /joined_residual/,
  );
  await assert.rejects(prepareOutbound(request("继续。附注未核。")), /review_new_text/);
  await assert.rejects(
    prepareOutbound({ channel: "vision", request: { image_url: { url: "https://example.invalid" } } }),
    /image_review/,
  );
  await assert.rejects(
    prepareOutbound({ channel: "pi", request: { text: "继续", privateId: "other" } }),
    /unknown_field/,
  );
  await assert.rejects(prepareOutbound({ channel: "pi", request: { value: 13812345678 } }), /unreviewed/);
  await assert.rejects(prepareOutbound({ channel: "pi", request: { data: "invalid" } }), /image_review/);
  const after = (await prepareOutbound(request("继续。"))) as any;
  assert.equal(after.messages[0].content, "继续。");
});
test("Local path references are exact, private to live editions and unusable across tools", async () => {
  let current = true;
  const s = createOutboundSession({ ...setup, isCurrent: () => current });
  const body = {
    sessionId: setup.threadId,
    headers: { authorization: "private" },
    metadata: { user: "private" },
    tool_calls: [{ id: "call-id", function: { name: "read", arguments: JSON.stringify({ path: dir }) } }],
    tool_call_id: "call-id",
  };
  const send = () => s.prepareOutbound({ channel: "pi-payload", request: body }) as Promise<any>;
  const [a, b] = await Promise.all([send(), send()]);
  assert.deepEqual(a, b);
  assert.equal(a.tool_calls[0].id, a.tool_call_id);
  assert.ok(!JSON.stringify(a).includes(dir) && !JSON.stringify(a).includes("private"));
  const resolve = {
    tool: "read",
    threadId: setup.threadId,
    args: JSON.parse(a.tool_calls[0].function.arguments),
  };
  assert.equal(s.resolveTool(resolve).path, dir);
  assert.throws(() => s.resolveTool({ ...resolve, tool: "write" }), /tool_reference/);
  assert.throws(() => s.resolveTool({ ...resolve, threadId: "other" }), /tool_scope/);
  await assert.rejects(
    s.prepareOutbound({ channel: "pi", request: { path: dir.replace("事项", "事 项") } }),
    /tool_reference/,
  );
  for (const changed of [
    { matter: "B" },
    { version: "2" },
    { recipient: "other" },
    { rules: "A2" },
    { task: "other" },
  ]) {
    const other = createOutboundSession({ ...setup, ...changed });
    assert.throws(() => other.resolveTool(resolve), /tool_reference/);
    const sent = (await other.prepareOutbound({ channel: "pi-payload", request: body })) as any;
    assert.notEqual(sent.sessionId, a.sessionId);
  }
  await assert.rejects(s.prepareOutbound({ ...request("继续。"), signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  current = false;
  await assert.rejects(send(), /stale/);
  current = true;
  assert.throws(() => s.resolveTool(resolve), /stale/);
});

test("Only requested, opaque PNG copies with changed pixels can cross the image boundary", async () => {
  const { default: sharp } = await import("sharp");
  const sample = (background: string) =>
    sharp({ create: { width: 30, height: 10, channels: 3, background } })
      .png()
      .toBuffer();
  const original = await sample("white");
  const changed = await sharp(original)
    .composite([{ input: await sample("black"), left: 0, top: 0 }])
    .png()
    .toBuffer();
  const send = (copy: Buffer) => {
    const s = createOutboundSession({ ...setup, images: [{ original, copy }] });
    const image = { type: "image", mimeType: "image/png", data: original.toString("base64") };
    return s.prepareOutbound({ channel: "vision", request: image });
  };
  const valid = (await send(changed)) as any;
  assert.equal(valid.data, changed.toString("base64"));
  await assert.rejects(send(Buffer.concat([changed, Buffer.from("synthetic")])), /image_pixels/);
  await assert.rejects(send(await sharp(original).png({ compressionLevel: 0 }).toBuffer()), /image_pixels/);
  await assert.rejects(send(await sharp(changed).withMetadata().png().toBuffer()), /image_pixels/);
});

test("approved histories keep checking both ends across short, reordered and folded parts", async () => {
  const padding = "已核合同条款。".repeat(500);
  const head = padding + "临" + " ".repeat(90) + "桥";
  const mid = "\n\u200bＢ\t";
  const tail = "厂" + padding;
  const kinds = [head, mid, tail, padding, "临桥", "Ｂ厂", "\u200b".repeat(500)];
  const { prepareOutbound, revoke } = createOutboundSession({
    ...setup,
    required: ["临桥B厂"],
    reviewed: kinds.map(original => ({ original, copy: original })),
  });
  const send = (parts: string[]) => prepareOutbound({
    channel: "pi-payload", request: { messages: parts.map(content => ({ role: "user", content })) },
  });
  // Compare against full, uncached normalization over the received text.
  for (const parts of [
    [head, mid, tail], [head, padding, mid, tail], [tail, mid, head], [head, "Ｂ厂"],
    ["临桥", mid, tail], [head, mid, kinds[6]!, tail], [head, head, mid, tail, tail],
  ]) {
    if (remainingLiterals(parts.join(""), ["临桥B厂"])) await assert.rejects(send(parts), /joined_residual/);
    else {
      const result = await send(parts) as {messages: {content:string}[]};
      assert.deepEqual(result.messages.map(m => m.content), parts);
    }
  }
  await assert.rejects(send([padding + "另案材料"]), /review_new_text/);
  revoke();
  await assert.rejects(send([padding]), /stale/);
});

test("Reviewed company layout and role do not authorize a changed question, fact or identity", async () => {
  const name = "秋岭虚构仓储有限公司", variant = "秋岭虚构\n 仓储有限公司";
  const original = name + " 支付租金 990 元", copy = "承租方甲 支付租金 990 元";
  const config = {...setup, required:[name], reviewed:[{original,copy}]};
  const active = createOutboundSession(config);
  const send = async (query:string, session = active) =>
    (await session.prepareOutbound({channel:"pi-payload",request:{query}}) as {query:string}).query;
  assert.ok(await send(original.replace(name,variant)+"\r\n") === copy);
  assert.ok(await send("查看"+variant) === "查看承租方甲");
  assert.ok(await send(name) === "承租方甲");
  for (const extra of [original+"，另案。",original.replace("990","9900"),original.replace("990","9 90"),"查看"+variant+"的地址"]) {
    await assert.rejects(send(extra),/review_new_text/);
  }
  const conflict = createOutboundSession({...config,reviewed:[...config.reviewed,{original:"被告"+name,copy:"被告公司乙"}]});
  await assert.rejects(send("查看"+variant,conflict),/review_new_text/);
  assert.ok(await send(original,conflict) === copy);
  active.revoke();
  await assert.rejects(send(original),/stale/);
});
