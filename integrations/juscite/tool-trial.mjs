// Run only on a disposable patched archive. All prompts, authorizations and provider answers are synthetic.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync, renameSync, readFileSync, existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createAttachmentReadSession, attachmentReader as tool } from './attachment-read.mjs';
import { bindJuscite } from './binding.mjs';
const docx = process.env.LCA_TRIAL_TXT !== '1';
const long = process.env.LCA_TRIAL_LONG === '1';
if (long && !docx) throw Error('long_trial_requires_word');
const ledger = who => long ? Array.from({length:150}, (_,i) =>
  ' 第'+(i+1)+'笔，'+who+'于2026年11月'+(1+i%30)+'日交货，应按合同第'+(1+i%8)+'条支付货款'+(2800+i)+'元。'
).join('') : '';
const model = 'gpt-4o-mini',
  name = '清羽测试制造有限公司',
  filename = name + '采购合同.' + (docx ? 'docx' : 'txt'),
  source = name + '应于2026年12月15日支付货款8800元。' + ledger(name),
  copy = '企业甲应于2026年12月15日支付货款8800元。' + ledger('企业甲');
const ask = '请核对附件约定的付款金额和期限。',
  follow = '按日期梳理',
  callId = 'call_SYNTH_A',
  answer = '货款8800元，付款日期为2026年12月15日。';
// Do not put these instructions in the session's reviewed constants.
const followups = long ? [
  follow, '只列付款条款', '给出对应页码', '比较两版付款条款', '列出还缺哪些证据',
  '付款日期是哪天', '把上文改成表格', '再简短一点', '从原告的角度改写', '继续',
] : [follow];
const extra = '请代为转发另一案尚未核对的材料。';
const hash = (b) => createHash('sha256').update(b).digest('hex');
const host = resolve(process.env.LCA_HOST || process.cwd());
const run = (file) => import(pathToFileURL(host + '/runtime/dist/' + file + '.js'));
const deny = (reason = 'review') => {
  throw Error('outbound_' + reason);
};
const mark = (...items) => process.stdout.write('EVENT ' + JSON.stringify(items) + '\n');
assert.ok(
  process.env.LCA_HOST && !existsSync(join(host, '.git')),
  'Use a patched, disposable Juscite archive',
);
if (process.env.LCA_READ_TEST_ROLE === 'worker') {
  const { startReviewedRuntime } = await run('cli/serve-entry');
  const { projectThreadMessagesImpl } = await run('delegate/pi/projection-text');
  const { LEGAL_RESEARCH_WORKFLOW_GUIDANCE: guide } = await run('mcp/research-workflow');
  const { withAttachmentInjection } = await run('delegate/pi/settings-prompts');
  const { FileAttachmentStore, DEFAULT_ATTACHMENT_STORE_CONFIG: config } = await run(
    'attachments/attachment-store',
  );
  const { resolveTurnAttachments, attachmentContextInstruction } = await run('attachments/attachment-turn');
  const { boundToolPayloadText } = await run('tools/output-guard');
  const dir = process.env.HOME,
    workspace = join(dir, name);
  const get = () => (existsSync(dir + '/active') ? JSON.parse(readFileSync(dir + '/active', 'utf8')) : {});
  const baseUrl = process.env.JUSCITE_BASE_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(baseUrl), 'loopback required');
  const sys = projectThreadMessagesImpl(undefined, undefined, 'juscite-pi', [guide], 'demo')[0].content;
  let bound, session, attached, turn;
  const build = async () => {
    const { threadId, turnId, attachmentId } = get();
    if (!threadId || !turnId || !attachmentId) deny('turn');
    if (bound && turn === turnId) return;
    const route = { threadId, provider: 'juscite-pi', api: 'openai-completions', model, baseUrl };
    if (!session) {
      const store = new FileAttachmentStore({ rootDir: join(dir, 'attachments'), config });
      const local = await store.resolveContent(attachmentId, { threadId, workspace });
      const att = await resolveTurnAttachments({
        store,
        threadId,
        workspace,
        model,
        attachmentIds: [attachmentId],
      });
      const sourceHash = get().sourceHash;
      if (local.name !== filename || !att.documentMaps[0]?.text || att.documentMaps[0].text !== source) {
        mark('map', att.documentMaps[0]?.status, att.documentMaps[0]?.text?.length);
        deny('source');
      }
      const active = () => {
        const a = get();
        return (
          a.threadId === threadId &&
          a.attachmentId === attachmentId &&
          a.sourceHash === sourceHash &&
          !a.revoked &&
          hash(readFileSync(store.contentPath(attachmentId))) === sourceHash &&
          hash(readFileSync(local.localFilePath)) === sourceHash
        );
      };
      session = createAttachmentReadSession(
        {
          matter: 'fixture',
          version: sourceHash,
          rules: 'fixed-v1',
          task: 'payment',
          threadId,
          recipient: baseUrl,
          constants: [model, sys, 'juscite-pi', 'openai-completions', answer],
          required: [name, dir],
          isCurrent: active,
        },
        {
          attachment: local,
          sourceHash,
          original: source,
          copy,
          question: ask,
          resolution: att,
          withAttachmentInjection,
          attachmentContextInstruction,
          boundToolPayloadText,
        },
      );
      attached = attachmentId;
    }
    turn = turnId;
    bound = bindJuscite([{ route, session, turnId, channels: ['pi', 'pi-payload'] }]);
  };
  startReviewedRuntime({
    resolveOutbound: (route) => async (input) => {
      for (let i = 0; i < 40 && !get().turnId; i++) await sleep(10);
      try {
        await build();
        const out = await bound.resolveOutbound(route)(input);
        mark(input.channel, 'ok');
        return out;
      } catch (e) {
        mark(input.channel, /^outbound_[a-z_]+$/.test(e.message) ? e.message : 'unexpected');
        throw e;
      }
    },
    resolveTool(args) {
      try {
        if (get().turnId !== args.turnId) deny('turn');
        const local = bound.resolveTool(args);
        mark('tool', local.attachmentId === attached);
        return local;
      } catch (e) {
        mark('tool', 'blocked');
        throw e;
      }
    },
  });
} else {
  const dir = mkdtempSync(join(tmpdir(), 'lca-attachment-'));
  const workspace = join(dir, name);
  mkdirSync(workspace, { recursive: true });
  const arrived = [],
    events = [],
    turns = [],
    localIds = [];
  const start = performance.now();
  const activate = (scope) => {
    writeFileSync(join(dir, 'next'), JSON.stringify(scope), { mode: 0o600 });
    renameSync(join(dir, 'next'), join(dir, 'active'));
  };
  // One independent run switches the selected revision while the provider is
  // holding a valid reference, before its tool call reaches local dispatch.
  const swap = process.env.LCA_TRIAL_SWAP === '1';
  let replacement;
  const receiver = createServer(async (req, res) => {
    let wire = '';
    for await (const c of req) wire += c;
    const body = JSON.parse(wire);
    arrived.push({ body, wire, headers: req.headers, url: req.url });
    const ref = wire.match(/file_[0-9a-f]{32}/)?.[0];
    const wrongRef = arrived.length === 3 + followups.length + (long ? 1 : 0);
    const invoke = arrived.length === 1 || wrongRef;
    if (swap && arrived.length === 1) {
      const active = JSON.parse(readFileSync(dir + '/active', 'utf8'));
      activate({ ...active, ...replacement });
    }
    const delta = invoke
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: wrongRef ? 'call_SECOND' : callId,
              type: 'function',
              function: {
                name: tool,
                arguments: JSON.stringify({
                  attachmentId: wrongRef ? 'file_' + randomBytes(16).toString('hex') : ref,
                }),
              },
            },
          ],
        }
      : { role: 'assistant', content: answer };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [piece, stop] of [
      [delta, null],
      [{}, invoke ? 'tool_calls' : 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'private-provider-reference',
            object: 'chat.completion.chunk',
            created: 1,
            model,
            choices: [{ index: 0, delta: piece, finish_reason: stop }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + receiver.address().port + '/v1',
    token = randomBytes(32).toString('hex');
  writeFileSync(dir + '/plugins.json', JSON.stringify({ version: 1, plugins: [] }));
  const child = spawn(process.execPath, [import.meta.filename, '--port', '0', '--data-dir', dir], {
    cwd: dir,
    env: {
      HOME: dir,
      TMPDIR: dir,
      DSH_HOME: dir + '/dsh',
      LCA_HOST: host,
      LCA_READ_TEST_ROLE: 'worker',
      LCA_TRIAL_TXT: docx ? '0' : '1',
      LCA_TRIAL_LONG: long ? '1' : '0',
      PATH: process.env.PATH,
      JUSCITE_PLUGINS_MANIFEST: dir + '/plugins.json',
      JUSCITE_RUNTIME_TOKEN: token,
      JUSCITE_BASE_URL: baseUrl,
      JUSCITE_MODEL: model,
      JUSCITE_API_KEY: 'inert-test',
      JUSCITE_ENDPOINT_FORMAT: 'chat_completions',
      JUSCITE_MEMORY: 'off',
      JUSCITE_SUBAGENTS: 'off',
      NO_PROXY: 'localhost,127.0.0.1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      NODE_USE_ENV_PROXY: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 80000,
  });
  let ready = false;
  child.stderr.on('data', (d) => {
    if (d.toString().includes('plugins ready: phase=final')) ready = true;
  });
  try {
    const port = await new Promise((done, fail) => {
      child.on('exit', () => fail(Error('premature')));
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (line.startsWith('JUSCITE_READY ')) done(JSON.parse(line.slice(14)).port);
        else if (line.startsWith('EVENT ')) events.push(JSON.parse(line.slice(6)));
      });
    });
    const call = async (path, body) => {
      const res = await fetch('http://127.0.0.1:' + port + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.ok(res.ok, 'host_http_' + res.status);
      return res.json();
    };
    for (let i = 0; i < 160 && !ready; i++) await sleep(100);
    assert.ok(ready, 'runtime not ready');
    const { id: threadId } = await call('threads', { model, title: name, workspace });
    const p = docx
      ? spawnSync(process.env.PYTHON ?? 'python3', [
          '-I',
          '-c',
          `from docx import Document
import sys
doc=Document()
p=doc.add_paragraph()
p.add_run(sys.argv[1][:3]).bold=True
p.add_run(sys.argv[1][3:])
doc.core_properties.author=sys.argv[2]
doc.save(sys.stdout.buffer)`,
          source,
          name,
        ])
      : null;
    if (docx) assert.equal(p.status, 0, 'python-docx required');
    const original = docx ? p.stdout : Buffer.from(source);
    const sourceHash = hash(original);
    const {
      attachment: { id: attachmentId },
    } = await call('attachments', {
      threadId,
      name: filename,
      mimeType: docx
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'text/plain',
      workspace,
      dataBase64: original.toString('base64'),
    });
    if (swap) {
      assert.ok(!docx, 'use TXT for the in-flight revision trial');
      const changed = Buffer.from(source.replace('8800元', '8801元'));
      const {
        attachment: { id },
      } = await call('attachments', {
        threadId,
        name: filename,
        mimeType: 'text/plain',
        workspace,
        dataBase64: changed.toString('base64'),
      });
      assert.ok(id !== attachmentId, 'distinct revisions');
      replacement = { attachmentId: id, sourceHash: hash(changed) };
    }
    const turn = async (prompt, attachmentIds, current = threadId, revoked = false) => {
      const start = performance.now(),
        before = arrived.length;
      activate({ threadId, attachmentId, sourceHash });
      const path = 'threads/' + current + '/turns';
      const { turnId } = await call(path, { prompt, attachmentIds, memoryPolicy: 'none' });
      activate({ threadId, attachmentId, sourceHash, turnId, revoked });
      localIds.push(turnId);
      for (let i = 0; i < 200; i++) {
        const row = await call(path + '/' + turnId);
        if (['failed', 'completed', 'interrupted', 'done'].includes(row.status)) {
          turns.push({
            status: row.status,
            requests: arrived.length - before,
            ms: Math.round(performance.now() - start),
          });
          return row;
        }
        await sleep(75);
      }
      throw Error('turn_timeout');
    };
    const result = await turn(ask, [attachmentId]);

    const preserved = (id, expected) =>
      [join(dir, 'attachments', id + '.bin'), join(dir, 'attachments', 'files', id, filename)].every(
        (p) => hash(readFileSync(p)) === expected,
      );
    if (swap) {
      assert.equal(result.status, 'failed');
      assert.equal(arrived.length, 1);
      assert.deepEqual(events, [
        ['pi', 'ok'],
        ['pi-payload', 'ok'],
        ['tool', 'blocked'],
        ['pi', 'outbound_stale'],
      ]);
      assert.ok(
        preserved(attachmentId, sourceHash) &&
          hash(readFileSync(join(dir, 'attachments', replacement.attachmentId + '.bin'))) ===
            replacement.sourceHash,
        'both originals',
      );
      const packet = JSON.stringify(arrived);
      assert.ok(
        /file_[a-f0-9]{32}/.test(packet) &&
          ![name, dir, sourceHash, threadId, attachmentId, replacement.attachmentId, '8800元', '8801元'].some(
            (k) => packet.includes(k),
          ),
        'reference only',
      );
      console.log(
        JSON.stringify(
          {
            input: 'same filename, changed revision before dispatch',
            turns,
            events,
            originalsUnchanged: true,
          },
          null,
          2,
        ),
      );
    } else {
      assert.equal(result.status, 'completed');
      const outputs = result.items
        .filter((i) => i.kind === 'tool_result')
        .map((i) => ({ ...i, output: typeof i.output === 'string' ? i.output : JSON.stringify(i.output) }));
      assert.ok(
        outputs.length &&
          outputs.every(
            (item) =>
              item.callId === callId &&
              item.toolName === tool &&
              !item.isError &&
              [filename, attachmentId, 'dataBase64', 'localFilePath'].every((k) => item.output.includes(k)),
          ),
        'raw result available locally',
      );
      assert.ok(
        outputs.every((item) => item.output.includes('截断') === docx),
        'bounded carrier',
      );
      for (const text of followups) {
        const next = await turn(text, []);
        assert.ok(
          next.status === 'completed' &&
            next.items.some((x) => x.kind === 'assistant_text' && x.text === answer),
          'followup',
        );
        assert.ok(arrived.at(-1).wire.includes(text), 'unaltered new followup');
      }
      if (long) {
        const denied = await turn(extra, []);
        assert.equal(denied.error, 'outbound_review_new_text');
        const resumed = await turn('翻译成中文', []);
        assert.equal(resumed.status, 'completed');
        assert.ok(arrived.at(-1).wire.includes('翻译成中文'));
        const stored = await call('threads/' + threadId + '/turns/' + denied.id);
        assert.ok(stored.prompt === extra && stored.status === 'failed', 'local rejected turn preserved');
      }
      const { id: other } = await call('threads', { model, title: 'Other', workspace: dir });
      const read = await fetch(
        'http://127.0.0.1:' +
          port +
          '/v1/attachments/' +
          attachmentId +
          '/content?' +
          new URLSearchParams({ thread_id: other, workspace: dir }),
        { headers: { authorization: 'Bearer ' + token } },
      );
      await read.arrayBuffer();
      assert.equal(read.status, 403);
      await turn(follow, [], other);
      await turn('继续', []);
      await turn(follow, [], threadId, true);
      assert.deepEqual(
        turns.map((t) => [t.status, t.requests]),
        [
          ['completed', 2],
          ...followups.map(() => ['completed', 1]),
          ...(long ? [['failed', 0], ['completed', 1]] : []),
          ['failed', 0],
          ['failed', 1],
          ['failed', 0],
        ],
      );
      assert.deepEqual(
        events.filter(([, s]) => s !== 'ok'),
        [
          ['tool', true],
          ...(long ? [['pi', 'outbound_review_new_text']] : []),
          ['pi', 'outbound_binding_mismatch'],
          ['tool', 'blocked'],
          ['pi', 'outbound_tool_reference'],
          ['pi', 'outbound_stale'],
        ],
      );
      assert.ok(preserved(attachmentId, sourceHash), 'local original');
      const alias = arrived[0].wire.match(/file_[0-9a-f]{32}/)?.[0];
      assert.ok(alias, 'file reference');
      const rejected = [
        ...localIds,
        extra,
        dir,
        name,
        filename,
        attachmentId,
        sourceHash,
        callId,
        threadId,
        other,
        'localFilePath',
        'dataBase64',
        'durationMs',
        original.toString('base64').slice(0, 32),
        'private-provider-reference',
        token,
      ];
      let paired, received;
      const packets = arrived.map(({ body, wire, headers, url }, i) => {
        const raw = decodeURIComponent(JSON.stringify({ body, headers, url }));
        assert.ok(
          !rejected.some((x) => raw.includes(x)) && wire.includes(alias),
          'private data in received request',
        );
        assert.ok(wire.includes(ask) && (i < 2 || wire.includes(follow)), 'original question and followup');
        assert.ok(body.tools.length === 1 && body.tools[0].function.name === tool, 'tool selection');
        const messages = body.messages,
          calls = messages.flatMap((m) => m.tool_calls ?? []),
          results = messages.filter((m) => m.role === 'tool');
        assert.equal(calls.length, i ? 1 : 0);
        assert.equal(results.length, calls.length);
        if (!i) assert.ok(!/8800元|2026年/.test(wire), 'request is reference only');
        else {
          const c = calls[0],
            r = results[0];
          paired ??= c.id;
          assert.ok(
            /^ref_[a-f0-9]+$/.test(c.id) && paired === c.id && r.tool_call_id === c.id,
            'paired call',
          );
          assert.ok(
            c.function.name === tool && JSON.parse(c.function.arguments).attachmentId === alias,
            'consistent reference',
          );
          assert.ok(r.content === copy, 'explicitly reviewed text and facts');
          received = r.content;
        }
        return { bytes: Buffer.byteLength(wire), calls: calls.length, results: results.length };
      });
      if (process.env.LCA_TOOL_RECEIPT) writeFileSync(process.env.LCA_TOOL_RECEIPT, received, { flag: 'wx' });
      console.log(
        JSON.stringify(
          {
            piDelegateSha256: hash(readFileSync(join(host, 'runtime/dist/delegate/pi-delegate.js'))),
            input: docx ? 'DOCX' : 'TXT',
            ...(long ? { chars: source.length, verifiedCopyChars: copy.length, rejectedPromptKeptLocally: true } : {}),
            bytes: original.length,
            turns,
            events,
            packets,
            otherThreadStatus: read.status,
            localResultRows: outputs.length,
            streamRows: outputs.filter((i) => i.id.startsWith('item_stream_')).length,
            localResultChars: outputs[0].output.length,
            localCarrierTruncated: docx,
            originalsUnchanged: true,
            totalMs: Math.round(performance.now() - start),
          },
          null,
          2,
        ),
      );
    }
  } finally {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
      await once(child, 'exit');
    }
    receiver.close();
    rmSync(dir, { recursive: true });
  }
}
