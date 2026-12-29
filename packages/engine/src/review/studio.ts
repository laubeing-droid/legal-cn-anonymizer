// Local workbench. Documents are immutable snapshots, never caller-supplied
// paths. Each review runs in its own CLI process and owns its matter lock.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { defaultVaultRoot } from "../dist/vault.ts";
import { assertVaultPath, ensurePrivateVault } from "../ledger/security.ts";
import { matterLedgerPath, CodeLedger } from "../ledger/ledger.ts";
import { publishNewFileSync } from "../storage.ts";
import { verifyReviewApproval, verifyTextReviewApproval } from "./approval.ts";
import { STUDIO_HTML } from "./studio-page.ts";

const formats = new Set([
  ".txt",
  ".text",
  ".md",
  ".markdown",
  ".docx",
  ".doc",
  ".xlsx",
  ".xls",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
]);
const plain = new Set([".txt", ".text", ".md", ".markdown"]);
const limit = 128 * 1024 * 1024;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const decode = (bytes: Buffer) => new TextDecoder("utf8", { fatal: true }).decode(bytes);
const token = () => randomBytes(32).toString("hex");
type State = "checking" | "paused" | "queued" | "processing" | "review" | "done" | "failed" | "invalid";
interface Job {
  id: string;
  name: string;
  ext: string;
  created: number;
  hash: string;
  size: number;
  state: State;
  error?: string;
  panel?: string;
}
async function read(req: IncomingMessage, max: number) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > max) throw new Error("size");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
export async function startStudio(cli: string, port = 0, root = defaultVaultRoot()) {
  ensurePrivateVault(root);
  const folder = join(root, "review", "studio");
  function checked(...names: string[]) {
    const path = join(folder, ...names);
    assertVaultPath(root, path);
    return path;
  }
  mkdirSync(checked(), { recursive: true, mode: 0o700 });
  const auth = token(),
    jobs = new Map<string, Job>();
  const outputExt = (job: Pick<Job, "ext">) => ([".jpeg", ".jpg"].includes(job.ext) ? ".png" : job.ext);
  const source = (job: Job) => checked(job.id, "source" + job.ext);
  const result = (job: Job) => checked(job.id, "result" + outputExt(job));
  function original(job: Job) {
    const bytes = readFileSync(source(job));
    if (sha(bytes) !== job.hash) throw new Error("snapshot_changed");
    return bytes;
  }
  function verified(job: Job) {
    const input = original(job),
      output = readFileSync(result(job));
    const approval = plain.has(job.ext)
      ? verifyTextReviewApproval(
          root,
          decode(input),
          new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(output),
          undefined,
          job.id,
        )
      : verifyReviewApproval(root, input, output, undefined, job.id);
    return { input, output, approval };
  }
  function finish(job: Job) {
    try {
      verified(job);
      job.state = "done";
    } catch {
      job.state = "invalid";
    }
    delete job.panel;
  }
  for (const id of readdirSync(folder)) {
    if (!/^[0-9a-f-]{36}$/.test(id)) continue;
    try {
      const { name, created, hash, size } = JSON.parse(readFileSync(checked(id, "item.json"), "utf8"));
      const ext = extname(name).toLowerCase();
      if (!formats.has(ext) || !Number.isFinite(created) || !Number.isSafeInteger(size)) continue;
      const job: Job = { id, name, created, hash, ext, size, state: "paused" };
      if (existsSync(result(job))) job.state = "checking";
      else if (statSync(source(job)).size !== size) job.state = "invalid";
      jobs.set(id, job);
    } catch {
      /* Interrupted import: never serve unindexed files. */
    }
  }
  let origin = "",
    closing = false;
  // Let the browser open before re-reading private historical documents.
  // Only freshly verified rows can offer downloads. Downloads verify again.
  const history = [...jobs.values()]
    .filter((j) => j.state === "checking")
    .sort((a, b) => a.created - b.created);
  function checkHistory() {
    if (closing || history.length === 0) return;
    const job = history.pop()!;
    if (jobs.has(job.id)) finish(job);
    setImmediate(checkHistory);
  }
  const running = new Map<string, ChildProcess>();
  function runQueue() {
    if (closing || running.size >= 2 || [...jobs.values()].some((j) => j.state === "processing")) return;
    const job = [...jobs.values()].find((j) => j.state === "queued");
    if (!job) return;
    job.state = "processing";
    const secret = token();
    let child: ChildProcess;
    try {
      original(job);
      if (existsSync(result(job))) throw new Error("existing_result");
      child = fork(
        cli,
        [
          "review",
          "--in",
          source(job),
          "--out",
          result(job),
          "--matter",
          job.id,
          "--mode",
          "alias",
          "--no-transcript",
        ],
        {
          env: { ...process.env, LCA_VAULT_ROOT: root, LCA_STUDIO_TOKEN: secret, LCA_STUDIO_ORIGIN: origin },
          execArgv: [],
          silent: true,
          windowsHide: true,
        },
      );
    } catch {
      job.state = "invalid";
      setImmediate(runQueue);
      return;
    }
    running.set(job.id, child);
    child.stdout?.resume();
    child.stderr?.resume();
    child.on("message", (message) => {
      if (
        job.state !== "processing" ||
        typeof message !== "string" ||
        !/^http:\/\/127\.0\.0\.1:\d+(?:\/[0-9a-f]{64}\/?)?$/.test(message)
      )
        return;
      job.panel = message + "#studio=" + secret;
      job.state = "review";
      runQueue();
    });
    child.on("error", () => {
      job.error = "start";
    });
    child.once("close", (code) => {
      running.delete(job.id);
      if (job.state === "review" || job.state === "processing") {
        delete job.panel;
        if (existsSync(result(job))) finish(job);
        else if (code === 0) job.state = "paused";
        else {
          job.state = "failed";
          job.error = code === 5 ? "model" : code === 4 ? "busy" : "format";
        }
      }
      runQueue();
    });
  }

  function stop() {
    closing = true;
    clearInterval(watch);
    for (const child of running.values()) child.kill();
    server.close();
  }
  const watch = setInterval(() => {
    for (const [id, child] of running) {
      const job = jobs.get(id)!;
      if (job.state !== "review") continue;
      try {
        if (!existsSync(result(job))) continue;
        finish(job);
      } catch {
        job.state = "invalid";
      }
      // Publication is atomic. Let the panel finish its HTTP response.
      setTimeout(() => child.kill(), 700).unref();
    }
  }, 450);
  watch.unref();
  async function handle(req: IncomingMessage, res: ServerResponse) {
    function reply(status: number, value: unknown) {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(value));
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-src http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.headers.host !== origin.slice(7) || (req.headers.origin && req.headers.origin !== origin))
      return reply(403, {});
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(STUDIO_HTML);
      return;
    }
    if (
      req.headers["x-lca-token"] !== auth ||
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      closing
    )
      return reply(403, {});
    if (req.url === "/list")
      return reply(
        200,
        [...jobs.values()]
          .sort((a, b) => b.created - a.created)
          .map(({ hash, ...job }) => ({ ...job, outputExt: outputExt(job), codes: plain.has(job.ext) })),
      );
    if (req.url === "/exit") {
      reply(200, {});
      stop();
      return;
    }
    if (req.url === "/import") {
      const name = decodeURIComponent(String(req.headers["x-name"]));
      const ext = extname(name).toLowerCase();
      if (!formats.has(ext) || /[\x00-\x1f\\/\u202a-\u202e]/.test(name) || name.length > 255)
        return reply(415, {});
      const size = Number(req.headers["content-length"]);
      if (!Number.isSafeInteger(size) || size <= 0 || size > limit) return reply(413, {});
      const bytes = await read(req, limit);
      if (bytes.length !== size) return reply(400, {});
      if (plain.has(ext)) decode(bytes);
      const id = randomUUID();
      const job: Job = { id, name, ext, hash: sha(bytes), created: Date.now(), size, state: "queued" };
      mkdirSync(checked(id), { mode: 0o700 });
      publishNewFileSync(source(job), bytes);
      publishNewFileSync(checked(id, "item.json"), JSON.stringify(job));
      jobs.set(id, job);
      reply(201, { id });
      runQueue();
      return;
    }
    const [, action, id] = req.url?.split("/") ?? [];
    const job = jobs.get(id);
    if (!job) return reply(404, {});
    if (action === "pause" && ["queued", "review", "processing"].includes(job.state)) {
      job.state = "paused";
      delete job.panel;
      running.get(id)?.kill();
      runQueue();
      return reply(200, {});
    }
    if (action === "retry" && ["failed", "paused"].includes(job.state) && !running.has(id)) {
      delete job.error;
      if (existsSync(result(job))) finish(job);
      else job.state = "queued";
      runQueue();
      return reply(200, {});
    }
    if (action === "forget" && !running.has(id) && !["processing", "queued", "review"].includes(job.state)) {
      // Never recursively remove a directory. Only the workbench's snapshots
      // are cleared; signed records and the matter ledger stay in the vault.
      for (const path of [source(job), result(job), checked(id, "item.json")])
        if (existsSync(path)) unlinkSync(path);
      jobs.delete(id);
      return reply(200, {});
    }
    if (job.state !== "done") return reply(409, {});
    let files;
    try {
      files = verified(job);
    } catch {
      job.state = "invalid";
      return reply(409, {});
    }
    if (action === "download" || action === "original") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" });
      res.end(action === "original" ? files.input : files.output);
      return;
    }
    if (action === "restore" && plain.has(job.ext)) {
      const path = matterLedgerPath(root, id);
      assertVaultPath(root, path);
      const hash = JSON.parse(files.approval.body.plan ?? "{}").ledgerSha256;
      if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return reply(412, {});
      let ledger: CodeLedger;
      try {
        ledger = CodeLedger.load(path, hash);
      } catch {
        return reply(412, {});
      }
      if (ledger.matterId !== id) return reply(412, {});
      const restored = ledger.restore(decode(await read(req, 1_000_000)));
      return reply(200, { text: restored.text, count: restored.restored });
    }
    reply(404, {});
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(422);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("studio_listen");
  origin = "http://127.0.0.1:" + address.port;
  setImmediate(checkHistory);
  return {
    url: origin + "/#" + auth,
    stop,
    closed: new Promise<void>((resolve) => server.once("close", resolve)),
  };
}
