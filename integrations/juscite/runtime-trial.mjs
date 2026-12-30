// Full runtime test, fixed synthetic credentials, loopback only.
import { createRequire } from 'node:module';
import { cpSync, symlinkSync, mkdirSync, appendFileSync } from 'node:fs';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createOutboundSession } from '../../packages/engine/src/outbound.ts';
import { bindJuscite } from './binding.mjs';
const editor = process.env.LCA_EDITOR_TRIAL === '1';
const name = '松涛试验公司',
  prompt = name + ' 应付 880 元。',
  copy = editor ? '2026-12-28 收款 880.00 元。' : '企业甲 应付 880 元。',
  model = 'gpt-4o-mini';
const hash = (text) => createHash('sha256').update(text).digest('hex');
const host = resolve(process.env.LCA_HOST || process.cwd());
const run = (file) => import(pathToFileURL(host + '/runtime/dist/' + file + '.js'));
const fail = () => {
  throw Error('scope_not_current');
};
const screenshots = process.env.LCA_SCREENSHOT_TRIAL === '1' || editor;
const questions = ['按日期梳理', '继续'];
if (process.env.LCA_TRIAL_MODE === 'child') {
  const { startReviewedRuntime } = await run('cli/serve-entry');
  const { projectThreadMessagesImpl } = await run('delegate/pi/projection-text');
  const { LEGAL_RESEARCH_WORKFLOW_GUIDANCE: guide } = await run('mcp/research-workflow');
  const baseUrl = process.env.JUSCITE_BASE_URL;
  const sys = projectThreadMessagesImpl(undefined, undefined, 'juscite-pi', [guide], 'demo')[0].content;
  const { editorSession } = editor ? await import('./editor-trial.mjs') : {};
  const file = process.env.HOME + '/active';
  const mark = (items) => appendFileSync(file + '.events', JSON.stringify(items) + '\n');
  const active = () => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  let delivery;
  function ensure() {
    const threadId = active();
    if (!threadId) fail();
    if (delivery) return delivery;
    const scope = {
      matter: 'demo',
      version: '1',
      rules: 'v1',
      threadId,
      required: [name],
      isCurrent: () => threadId === active(),
    };
    const route = { threadId, provider: 'juscite-pi', api: 'openai-completions', model, baseUrl };
    const config = {
      ...scope,
      recipient: baseUrl,
      task: 'chat',
      constants: [sys, model, 'juscite-pi', 'openai-completions', ...questions, copy],
      reviewed: editor ? [] : [{ original: prompt, copy }],
      images:
        screenshots && !editor
          ? [0, 1].map((i) => ({
              original: readFileSync(file + i + '.original.png'),
              copy: readFileSync(file + i + '.copy.png'),
            }))
          : [],
    };
    const session = editor ? editorSession(config, mark) : createOutboundSession(config);
    const ksRoute = { provider: 'ks', baseUrl: baseUrl + '/chat/completions', model, api: 'openai' };
    const ks = {
      async prepareOutbound(input) {
        const [system, user] = input.request.messages;
        // Fixed pairs independently pinned for the empty test wiki, its two
        // templates and this one synthetic output. No arbitrary provider text
        // is ever admitted as a constant; any body drift requires local review.
        const trusted = {
          '3d96977f03d6b982b73ff48b3b69fa760588bd98021cedf5172376d58f7cd045':
            '850cd230c8be6d808ceb424a8d43534d475f6ae0b6f3a58347a70af5da4e47f3',
          '46fed228ffaee1e06ed08d63f1f2e4862aab3158d33fc5e6b5a60969be1e25d3':
            'c0d289f3a1eccd3d0f862dcb447decdd55169a1cd416328179cc93f43b78716e',
        };
        const safe = user.content.replaceAll(name, '企业甲');
        if (
          input.request.messages.length !== 2 ||
          system.role !== 'system' ||
          user.role !== 'user' ||
          trusted[hash(system.content)] !== hash(safe) ||
          !user.content.includes(prompt) ||
          !user.content.includes(name + '.md')
        )
          fail();
        const scoped = createOutboundSession({
          ...scope,
          recipient: ksRoute.baseUrl,
          task: 'ingest',
          constants: [system.content, model],
          reviewed: [{ original: user.content, copy: safe }],
        });
        try {
          return await scoped.prepareOutbound(input);
        } finally {
          scoped.revoke();
        }
      },
      revoke() {},
    };
    delivery = bindJuscite([
      { session, route, channels: ['pi', 'pi-payload'] },
      { session: ks, route: ksRoute, channels: ['pi-payload'] },
    ]);
    return delivery;
  }
  startReviewedRuntime({
    resolveTool: (args) => ensure().resolveTool(args),
    resolveOutbound: (route) => async (input) => {
      try {
        const v = await ensure().resolveOutbound(route)(input);
        mark([route.provider, input.channel, 'ok']);
        return v;
      } catch (e) {
        mark([route.provider, input.channel, /^outbound_[a-z_]+$/.test(e.message) ? e.message : 'blocked']);
        throw e;
      }
    },
  });
} else {
  await runDesktop();
}

async function runDesktop() {
  assert.ok(!existsSync(host + '/.git'), 'use disposable git archive, never a checkout');
  const dir = mkdtempSync(process.cwd() + '/run-');
  const arrived = [],
    result = {
      platform: process.platform,
      node: process.version,
      loopback: true,
      entry: 'startReviewedRuntime',
      userClicks: false,
      toolPolicy: 'none',
      memoryPolicy: 'none',
      turns: [],
    },
    start = Date.now();
  const receiver = createServer(async (req, res) => {
    let wire = '';
    for await (const c of req) wire += c;
    if (editor && req.method === 'GET' && req.url === '/v1/models' && !wire) {
      result.probes = (result.probes ?? 0) + 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: model }] }));
    }
    if (editor && (req.method !== 'POST' || req.url !== '/v1/chat/completions' || !wire)) {
      result.unexpected = (result.unexpected ?? 0) + 1;
      res.writeHead(400);
      return res.end();
    }
    const body = JSON.parse(wire),
      ks =
        typeof body.messages.at(-1).content === 'string' &&
        body.messages.at(-1).content.startsWith('## Source to');
    arrived.push({ wire, body, url: req.url, headers: req.headers, ks });
    if (ks) {
      const page =
        '<<<FILE path="wiki/sources/receipt.md">>>\n---\ntype: source\ntitle: 合成收据\n---\n\n' +
        copy +
        '\n<<<END>>>';
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          id: 'synth',
          object: 'chat.completion',
          created: 1,
          model,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: body.messages.at(-1).content.includes('## Source to ingest:') ? page : copy,
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content: copy }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'private-provider-reference',
            object: 'chat.completion.chunk',
            created: 1,
            model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + receiver.address().port + '/v1';
  const { _electron } = createRequire(resolve(process.env.LCA_PLAYWRIGHT_ROOT || '.', 'package.json'))(
    'playwright-core',
  );
  // No edits to the Juscite checkout. A private launcher in the development
  // build's documented boot slot imports the compiled runtime with callbacks.
  const stage = mkdtempSync(host + '/test-shell-');
  let app;
  try {
    mkdirSync(stage + '/juscite/boot', { recursive: true });
    cpSync(host + '/shell-source/package.json', stage + '/package.json');
    cpSync(host + '/shell-source/out/main', stage + '/out/main', { recursive: true });
    for (const file of ['node_modules', 'out/renderer', 'out/preload', 'out/shared'])
      symlinkSync(host + '/shell-source/' + file, stage + '/' + file, 'dir');
    const boot = {
      LCA_TRIAL_MODE: 'child',
      LCA_EDITOR_TRIAL: editor ? '1' : '0',
      LCA_SCREENSHOT_TRIAL: screenshots ? '1' : '0',
      JUSCITE_IMAGE_INPUT: screenshots ? '1' : '0',
      LCA_HOST: host,
      JUSCITE_API_KEY: 'inert-test',
      JUSCITE_BASE_URL: baseUrl,
      JUSCITE_MODEL: model,
      ...(editor ? { JUSCITE_MODEL_PROFILE_ID: 'ollama', JUSCITE_MODEL_PROFILE_MODELS: model } : {}),
      JUSCITE_ENDPOINT_FORMAT: 'chat_completions',
      JUSCITE_SUBAGENTS: 'off',
      JUSCITE_MEMORY: 'off',
    };
    writeFileSync(
      stage + '/juscite/boot/serve-entry.js',
      'Object.assign(process.env,' +
        JSON.stringify(boot) +
        '); import(' +
        JSON.stringify(import.meta.url) +
        ')',
    );
    const env = {
      HOME: dir,
      ...(editor
        ? {
            DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
            XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
            GNOME_KEYRING_CONTROL: process.env.GNOME_KEYRING_CONTROL,
          }
        : {}),
      USER: 'demo',
      PATH: process.env.PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      LANG: 'C.UTF-8',
      JUSCITE_USER_DATA_DIR: dir + '/userdata',
      JUSCITE_DATA_ROOT: dir + '/juscite',
      DSH_HOME: dir + '/dsh',
      JUSCITE_DEV_NODE: process.execPath,
      JUSCITE_OFFICE_PYTHON: '/usr/bin/python3',
      NO_PROXY: 'localhost,127.0.0.1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      NODE_USE_ENV_PROXY: '1',
    };
    const launch = () =>
      _electron.launch({
        executablePath: host + '/electron/electron',
        args: [
          '--no-sandbox',
          ...(editor ? ['--password-store=gnome-libsecret'] : []),
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--disable-background-networking',
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
          stage,
        ],
        cwd: stage,
        env,
        timeout: 55000,
      });
    let page;
    const restart = async () => {
      if (app) await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => window.__JUSCITE_SLOTS_DEBUG__?.status === 'done', null, {
        timeout: 55000,
      });
    };
    await restart();
    const call = async (path, body) =>
      page.evaluate(
        async ({ path, body }) => {
          const r = await window.dsGui.runtimeRequest(
            '/v1/' + path,
            body ? 'POST' : 'GET',
            body ? JSON.stringify(body) : undefined,
          );
          if (!r.ok) throw Error('host_http_' + r.status);
          return JSON.parse(r.body);
        },
        { path, body },
      );
    result.readyMs = Date.now() - start;
    result.electron = await app.evaluate(() => process.versions.electron);
    const events = () =>
      readFileSync(dir + '/active.events', 'utf8')
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x));
    if (editor) {
      const { testComposer } = await import('./editor-trial.mjs');
      await testComposer({
        restart,
        getPage: () => page,
        call,
        events,
        dir,
        prompt,
        copy,
        questions,
        name,
        model,
        arrived,
        result,
        baseUrl,
        app,
      });
      result.elapsedMs = Date.now() - start;
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const t = await call('threads', { model, title: name, workspace: dir });
    writeFileSync(dir + '/active', t.id);
    const turn = async (p, thread = t.id, attachmentIds) => {
      const path = 'threads/' + thread + '/turns';
      const out = await call(path, { prompt: p, attachmentIds, toolPolicy: 'none', memoryPolicy: 'none' });
      for (let i = 0; i < 100; i++) {
        const row = await call(path + '/' + out.turnId);
        if (['failed', 'completed', 'interrupted', 'done'].includes(row.status)) return row;
        await sleep(75);
      }
      throw Error('turn_timeout');
    };
    assert.ok(t.title === name && t.workspace === dir);
    if (screenshots) {
      const { testAttachments } = await import('./attachment-trial.mjs');
      await testAttachments({
        restart,
        page,
        call,
        turn,
        events,
        dir,
        prompt,
        copy,
        questions,
        name,
        model,
        t,
        arrived,
        result,
      });
      result.elapsedMs = Date.now() - start;
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const ids = [t.id];
    for (const p of [prompt, ...questions]) {
      const before = Date.now(),
        index = arrived.length;
      const row = await turn(p);
      assert.equal(row.status, 'completed');
      assert.ok(
        row.prompt === p &&
          row.items.some((x) => x.kind === 'assistant_text' && JSON.stringify(x).includes(copy)),
      );
      ids.push(row.id);
      assert.equal(arrived.length, index + 1);
      const packet = arrived[index];
      assert.ok(!packet.ks && JSON.stringify(packet.body.messages.at(-1)).includes(index ? p : copy));
      assert.ok(packet.wire.includes(copy));
      result.turns.push({
        elapsedMs: Date.now() - before,
        status: row.status,
        messageCount: packet.body.messages.length,
        bytes: Buffer.byteLength(packet.wire),
      });
    }
    const other = await call('threads', { model, title: 'second', workspace: dir });
    assert.notEqual(other.id, t.id);
    assert.equal((await turn(prompt, other.id)).status, 'failed');
    assert.equal(arrived.length, 3);
    assert.ok(events().some((x) => x[2] === 'outbound_binding_mismatch'));
    result.blockedOtherThread = true;
    const ks = (action, b) => call('dsh/plugin-api/api/juscite-knowledge/' + action, b);
    const filename = name + '.md';
    const pushed = await ks('upload', { files: [{ filename, content: prompt, encoding: 'utf8' }] });
    assert.ok(pushed.ok && pushed.wiki_id);
    for (let i = 0; i < 40 && arrived.filter((x) => x.ks).length < 2; i++) await sleep(100);
    const wiki_id = pushed.wiki_id;
    ids.push(wiki_id);
    const raw = await ks('raw/read', { wiki_id, filenames: [filename] });
    assert.ok(raw.items.some((x) => x.filename === filename && x.content === prompt));
    let refs = [];
    for (let i = 0; i < 40 && !refs.length; i++) {
      const pages = await ks('pages/list', { wiki_id });
      refs = pages.items.filter((x) => x.path.startsWith('wiki/sources/')).map((x) => x.path);
      if (!refs.length) await sleep(150);
    }
    assert.equal(refs.length, 1);
    const pageRead = await ks('pages/read', { wiki_id, refs });
    assert.ok(JSON.stringify(pageRead.items).includes(copy));
    assert.equal(arrived.length, 5);
    assert.ok(arrived.slice(-2).every((x) => x.ks && x.wire.includes(copy) && x.wire.includes('企业甲.md')));
    result.knowledge = {
      rawUnchanged: true,
      generatedPageReopened: true,
      bytes: arrived.slice(-2).map((x) => Buffer.byteLength(x.wire)),
    };
    const count = events().length;
    const changed = await ks('upload', {
      wiki_id,
      files: [{ filename, content: prompt.replace('880', '881'), encoding: 'utf8' }],
    });
    assert.ok(changed.ok);
    for (let i = 0; i < 50 && events().length === count; i++) await sleep(120);
    assert.ok(
      events()
        .slice(count)
        .some((x) => x[0] === 'ks' && x[2] === 'blocked'),
      'changed_upload_not_seen',
    );
    assert.equal(arrived.length, 5);
    const updated = await ks('raw/read', { wiki_id, filenames: [filename] });
    assert.ok(updated.items[0].content === prompt.replace('880', '881'));
    result.knowledge.changedLocalOnly = true;
    writeFileSync(dir + '/active', '');
    assert.equal((await turn('继续')).status, 'failed');
    assert.equal(arrived.length, 5);
    result.revoked = true;
    result.completedChecks = events().filter((x) => x[2] === 'ok');
    for (const packet of arrived) {
      assert.equal(packet.url, '/v1/chat/completions');
      assert.ok(packet.body.model === model && packet.headers.authorization === 'Bearer inert-test');
      const all = JSON.stringify([packet.headers, packet.body]);
      for (const term of [name, filename, dir, ...ids, 'private-provider-reference', '881 元']) {
        assert.ok(term && !all.includes(term), 'sensitive_request_value');
      }
    }
    const logs = readFileSync(dir + '/userdata/shell.log', 'utf8');
    assert.ok(logs.includes('dsh plugins: 10 started, 0 failed'));
    result.dshServices = 10;
    result.shellLogContainsName = logs.includes(name);
    result.piPosts = arrived.filter((x) => !x.ks).length;
    result.ksPosts = arrived.filter((x) => x.ks).length;
    result.originalInPackets = false;
    result.elapsedMs = Date.now() - start;
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (app) await app.close();
    receiver.close();
    rmSync(stage, { recursive: true });
    rmSync(dir, { recursive: true });
  }
}
