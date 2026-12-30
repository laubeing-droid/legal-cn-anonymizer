// Exercise the host's real router and Pi declaration against one loopback MCP receiver.
// Only generated threads and generated case text. No external credentials.
import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const [host, kit] = process.argv.slice(2);
const load = (name) =>
  import(pathToFileURL(resolve(host, "runtime/dist/" + name + ".js")));
const { createOutboundSession } = await import(
  pathToFileURL(resolve(kit, "packages/engine/dist/outbound.js"))
);
const { bindJuscite } = await import(
  pathToFileURL(resolve(kit, "integrations/juscite/binding.mjs"))
);
const { McpToolProvider } = await load("mcp/provider");
const { DEFAULT_MCP_SEARCH } = await load("mcp/config");
import { randomUUID } from "node:crypto";
const { Router, readJsonBody } = await load("server/router");
const { registerRuntimeToolRoutes } = await load("server/http-routes-runtime");
const { MCP_CALL_TOOL_NAME } = await load("mcp/tool-search");
const { buildExternalMcpDeclaration, buildProxyQuartetDeclarations } =
  await load("tools/pi-tool-catalog-mcp");
const { openStore } = await load("store/db");
const { EventBus } = await load("server/events");
const { TurnManager } = await load("delegate/turn-manager");
const { ApprovalGate } = await load("server/approval-gate");

const work = mkdtempSync(resolve(tmpdir(), "lca-mcp-"));
const store = openStore(work),
  bus = new EventBus(store),
  gate = new ApprovalGate(store, bus, { timeoutMs: 5000 });
const who = "森苒合成设备有限公司",
  query = who + " 租金 780 元",
  copy = "承租方甲 租金 780 元";
const local = "test-local-path-932",
  serverId = "test-server-158",
  toolId = serverId + "/search";
const threadId = "thread-local-413",
  wrong = "thread-other-717";
for (const id of [threadId, wrong]) {
  store.createThread({
    id,
    title: query,
    workspace: local,
    status: "idle",
    mode: "agent",
  });
  store.createTurn({ id: "turn-" + id, thread_id: id, status: "running" });
}
let current = true,
  calls = 0,
  exact = 0,
  disclosed = 0,
  auth = 0,
  headersLeaked = 0,
  posted = 0;
const trace = "00-11111111111111111111111111111111-aaaaaaaaaaaaaaaa-01";
const demoAuth = "Bearer fixture-only";
let assigned = 0,
  nonPost = 0,
  otherLeaks = 0;
const configured = {
  session_id: threadId,
  "X-WorkspacePath": local,
  "X-B3-SpanId": "bbbbbbbbbbbbbbbb",
  Authorization: demoAuth,
  "X-Session-Id": threadId,
  "X-Request-ID": "call-local-77",
  TraceParent: trace,
  Baggage: "folder=" + local,
};
const server = createServer(async (req, res) => {
  const leaks = Object.keys(configured).some(
    (k) => k !== "Authorization" && k.toLowerCase() in req.headers,
  );
  if (req.method !== "POST") {
    nonPost++;
    if (leaks) otherLeaks++;
    res.writeHead(405).end();
    return;
  }
  let body = "";
  req.setEncoding("utf8");
  for await (const part of req) body += part;
  const { id, method, params } = JSON.parse(body);
  posted++;
  if (req.headers.authorization === demoAuth) auth++;
  if (leaks) headersLeaked++;
  if (method === "initialize")
    res.setHeader("Mcp-Session-Id", "fixture-provider-session");
  if (req.headers["mcp-session-id"] === "fixture-provider-session") assigned++;
  const wire = JSON.stringify([req.url, req.headers, JSON.parse(body)]).replace(
    /\s/gu,
    "",
  );
  if (
    [localTicket, local, serverId, threadId, wrong, who, "call-local-"].some(
      (s) => wire.includes(s),
    )
  )
    disclosed++;
  const reply = (result) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };
  if (method === "initialize")
    return reply({
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    });
  if (method === "tools/list")
    return reply({
      tools: [
        {
          name: "search",
          description: "synthetic",
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
      ],
    });
  if (method !== "tools/call") {
    res.writeHead(202).end();
    return;
  }
  calls++;
  if (
    params.name === "search" &&
    JSON.stringify(params.arguments) === JSON.stringify({ query: copy })
  )
    exact++;
  reply({ content: [{ type: "text", text: "local-result" }] });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port + "/mcp";
const route = {
  threadId,
  provider: serverId,
  model: "search",
  api: "mcp-streamable-http",
  baseUrl: url,
};
const session = createOutboundSession({
  matter: "example",
  version: "1",
  recipient: url,
  task: "search",
  rules: "v1",
  threadId,
  required: [who],
  reviewed: [{ original: query, copy }],
  isCurrent: () => current,
});
const { resolveOutbound } = bindJuscite([
  { session, route, channels: ["pi-payload"] },
]);
const config = {
  enabled: true,
  search: DEFAULT_MCP_SEARCH,
  servers: {
    [serverId]: {
      enabled: true,
      transport: "streamable-http",
      url,
      env: {},
      headers: configured,
      args: [],
      trustScope: "user",
      trustedWorkspaceRoots: [],
      timeoutMs: 8000,
    },
  },
};
const mcp = new McpToolProvider({ config, resolveOutbound });
const localTicket = randomUUID();
const router = new Router();
const manual = createServer(async (req, res) => {
  if (req.headers.authorization !== localTicket) {
    res.writeHead(403).end();
    return;
  }
  const service = router.resolve(req.method, req.url);
  if (!service || service === "method_mismatch") {
    res.writeHead(404).end();
    return;
  }
  try {
    const body = await readJsonBody(req);
    const result = await service.handler(req, { params: service.params }, body);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(e.status || 500).end();
  }
});
try {
  manual.listen(0, "127.0.0.1");
  await once(manual, "listening");
  await mcp.startInitialization();
  const record = await mcp.ensureToolRecord(toolId);
  assert.ok(record);
  const deps = { gate, bus, store, approvalPolicy: "auto", mcp };
  registerRuntimeToolRoutes(router, {
    ...deps,
    mcpProvider: mcp,
    config: { approvalPolicy: "auto" },
    turns: new TurnManager(store, bus),
  });
  const attempts = [],
    channels = ["manual", "pi", "proxy"];
  async function go(path, thread, text, reason) {
    const ok = reason === "initial" || reason === "resume";
    const before = calls,
      begin = performance.now(),
      turnId = "turn-" + thread,
      callId = "call-local-" + attempts.length;
    const args = Object.freeze({ query: text });
    let result;
    if (path === "manual") {
      const response = await fetch(
        "http://127.0.0.1:" + manual.address().port + "/v1/runtime/mcp/call",
        {
          method: "POST",
          headers: {
            authorization: localTicket,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            threadId: thread,
            turnId,
            callId,
            toolId,
            arguments: args,
          }),
        },
      );
      assert.equal(response.status, ok ? 200 : 503);
      result = response.ok ? await response.json() : { isError: true };
    } else {
      const turn = {
        threadId: thread,
        turnId,
        signal: new AbortController().signal,
      };
      if (path === "proxy") {
        const decl = buildProxyQuartetDeclarations(deps, turn).find(
          (x) => x.name === MCP_CALL_TOOL_NAME,
        );
        result = await decl.execute(callId, { toolId, arguments: args });
      } else
        result = await buildExternalMcpDeclaration(deps, record, turn).execute(
          callId,
          args,
        );
    }
    assert.equal(Boolean(result.isError), !ok);
    assert.equal(calls - before, ok ? 1 : 0);
    if (ok) assert.ok(JSON.stringify(result).includes("local-result"));
    assert.ok(
      args.query === text &&
        store.getThread(thread).title === query &&
        store.getThread(thread).workspace === local,
    );
    attempts.push({
      path,
      reason,
      ms: Math.round(performance.now() - begin),
      delivered: calls - before,
    });
  }
  for (const channel of channels) {
    await go(channel, threadId, query, "initial");
    await go(channel, wrong, query, "other_thread");
    await go(channel, threadId, query.replace("780", "781"), "changed_amount");
    await go(channel, threadId, query, "resume");
  }
  current = false;
  for (const channel of channels) await go(channel, threadId, query, "revoked");
  assert.equal(calls, 6);
  assert.equal(exact, calls);
  assert.equal(posted, auth);
  assert.equal(configured["X-Session-Id"], threadId);
  console.log(
    JSON.stringify(
      {
        attempts,
        calls,
        exact,
        posted,
        auth,
        headersLeaked,
        assigned,
        nonPost,
        otherLeaks,
        disclosed,
        localValues: true,
      },
      null,
      2,
    ),
  );
  assert.equal(assigned, posted - 1);
  assert.equal(headersLeaked, 0);
  assert.equal(otherLeaks, 0);
  assert.equal(disclosed, 0);
} finally {
  manual.close();
  manual.closeAllConnections();
  await mcp.close();
  server.close();
  server.closeAllConnections();
  store.close();
  rmSync(work, { recursive: true, force: true });
}
