// Local workbench. Documents are immutable snapshots, never caller-supplied
// paths. Each review runs in its own CLI process and owns its matter lock.
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { defaultVaultRoot } from "../dist/vault.ts";
import { ensurePrivateVault } from "../ledger/security.ts";
import { StudioNer } from "./studio-ner.ts";
import { STUDIO_HTML } from "./studio-page.ts";
import {
  editionHash,
  inputLimit as limit,
  plain,
  preferences,
  projectNamespace,
  protectiveEdits,
  restoreFields,
  rewriteFields,
  ruleBytes,
  sha,
  signedTextFields,
  validateName,
} from "./edition.ts";
import { editionStore, outputExt, decode, type Job } from "./edition-store.ts";
import { backupLimit, maxRecords } from "./studio-backup.ts";

const token = () => randomBytes(32).toString("hex");
const projectRef = (job: Job) => job.project && sha(job.project.seed);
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
  const auth = token(),
    store = editionStore(root),
    jobs = store.load();
  const { checked, source, result, original, verified } = store;
  // Separate CLI workbenches can share this vault. Refresh only the selected
  // edition, including after waits, without polling every history item.
  function refreshStatus(job: Job) {
    job.hidden = existsSync(checked(job.id, "hidden"));
    job.retired ||= !!job.archivedId || existsSync(checked(job.id, "retired"));
    return job;
  }
  // An upgraded copy can still contain old private records even when this
  // session selected a different root. Never expose the local path itself.
  const portable = dirname(process.execPath);
  const rel = relative(portable, root);
  const privateFolderInProgram =
    existsSync(join(portable, "PORTABLE.json")) &&
    (existsSync(join(portable, "data", "vault")) ||
      (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)));
  let transferring = false;
  const pending = new Map<string, string>();
  // Never carry a user's one-time authorization across a restart or retry.
  const authorized = new Set<string>();
  function finish(job: Job) {
    try {
      const files = verified(job);
      job.outputHash = sha(files.output);
      if (job.state !== "checking" || job.hasDraft) {
        try { rmSync(checked(job.id, "draft.json"), { force:true }); }
        catch { /* cleanup can be retried by local purge, signed result is valid */ }
      }
      delete job.hasDraft;
      job.state = "done";
    } catch {
      job.state = "invalid";
    }
    delete job.panel;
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
  const textModel = new StudioNer(root);
  const running = new Map<string, ChildProcess>();
  function runQueue() {
    if (closing || running.size >= 2 || [...jobs.values()].some((j) => j.state === "processing")) return;
    const job = [...jobs.values()].find((j) => j.state === "queued");
    if (!job) return;
    job.state = "processing";
    const secret = token();
    let child: ChildProcess;
    try {
      const bytes = original(job);
      const text = plain.has(job.ext) && bytes.length <= 1_000_000 ? decode(bytes) : undefined;
      if (text === undefined) textModel.release();
      if (existsSync(result(job))) throw new Error("existing_result");
      const rules = checked(job.id, "rules.json");
      if (job.terms.length && readFileSync(rules, "utf8") !== ruleBytes(job))
        throw new Error("rules_changed");
      const prior = job.basedOn && authorized.delete(job.id) ? jobs.get(job.basedOn) : undefined;
      const sourceAuthorization =
        prior &&
        !prior.hidden &&
        !prior.retired &&
        prior.state === "done" &&
        !existsSync(checked(prior.id, "retired")) &&
        !existsSync(checked(prior.id, "hidden")) &&
        prior.hash === job.hash &&
        prior.sourceId === job.sourceId &&
        prior.maskCounsel === job.maskCounsel && prior.extraOcr === job.extraOcr &&
        ruleBytes(prior) === ruleBytes(job)
          ? prior.id
          : undefined;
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
          ...(job.terms.length ? ["--rules", rules] : []),
        ],
        {
          env: {
            ...process.env,
            LCA_VAULT_ROOT: root,
            LCA_STUDIO_TOKEN: secret,
            LCA_STUDIO_NER: text === undefined ? undefined : sha(text),
            LCA_STUDIO_ORIGIN: origin,
            LCA_STUDIO_EDITION: editionHash(job),
            LCA_STUDIO_PROJECT: projectNamespace(job),
            LCA_STUDIO_MASK_COUNSEL: job.maskCounsel ? "1" : undefined,
            LCA_STUDIO_EXTRA_OCR: job.extraOcr ? "1" : undefined,
            LCA_STUDIO_AUTHORIZED_SOURCE: sourceAuthorization,
            LCA_STUDIO_REUSE: job.proposalHash ? checked(job.id, "proposals.json") : undefined,
            LCA_STUDIO_REUSE_HASH: job.proposalHash,
          },
          execArgv: [],
          silent: true,
          windowsHide: true,
        },
      );
      if (text !== undefined) textModel.start(child, text);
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
    // The reviewer drains the signed response before closing. A result
    // file can appear while that response is still being written.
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
      if (job.state === "paused" || job.state === "failed") {
        try { job.hasDraft = existsSync(checked(job.id, "draft.json")); }
        catch { job.hasDraft = false; }
      }
      runQueue();
    });
  }

  function stop() {
    closing = true;
    textModel.release();
    for (const child of running.values()) child.kill();
    server.close();
  }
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
    if (req.url === "/list") {
      if (privateFolderInProgram) res.setHeader("x-lca-private-folder", "1");
      return reply(
        200,
        [...jobs.values()]
          .sort((a, b) => b.created - a.created)
          .map(({ hash, outputHash, proposalHash, project, terms, ...job }) => ({
            ...job,
            ...(project ? { projectName: project.name, projectRef: sha(project.seed) } : {}),
            mustHide: terms.length,
            outputExt: outputExt(job),
            codes: plain.has(job.ext),
          })),
      );
    }
    if (req.url === "/exit") {
      reply(200, {});
      stop();
      return;
    }
    if (req.url === "/recover") {
      if (transferring) return reply(409, {});
      transferring = true;
      try {
        const payload = await read(req, backupLimit + 513);
        const cut = payload.indexOf(10);
        if (cut < 1 || cut > 512) return reply(400, {});
        const recovered = await store.recover(payload.subarray(cut + 1), decode(payload.subarray(0, cut)));
        for (const item of recovered) jobs.set(item.id, item);
        return reply(201, { id: recovered[0]!.id, count: recovered.length, ids: recovered.map(j => j.id) });
      } catch {
        return reply(422, { reason: "backup" });
      } finally {
        transferring = false;
      }
    }
    if (req.url === "/bundle") {
      const { ids, recipient } = JSON.parse(decode(await read(req, 20000)));
      if (!Array.isArray(ids) || !ids.length || ids.length > 250 || new Set(ids).size !== ids.length)
        return reply(400, {});
      const items = ids.map(id => jobs.get(id));
      const eligible = (j: Job | undefined): j is Job => !!j && jobs.get(j.id) === j && !j.legacy &&
        !j.hidden && !j.archivedId && !j.retired && j.state === "done" && j.recipient === recipient &&
        j.project?.seed === items[0]?.project?.seed &&
        !existsSync(checked(j.id,"retired")) && !existsSync(checked(j.id,"hidden"));
      if (!items.every(eligible) || new Set(items.map(j=>j.sourceId)).size !== items.length)
        return reply(409, {});
      const { default: Zip } = await import("jszip");
      const archive = new Zip();
      let total = 0;
      for (const [i,j] of items.entries()) {
        const { output } = verified(j);
        total += output.byteLength;
        if (total > limit) return reply(413, {reason:"large_bundle"});
        archive.file(String(i+1).padStart(3,"0")+"-已脱敏-"+recipient+"-V"+j.revision+outputExt(j), output);
      }
      const buffer = await archive.generateAsync({type:"nodebuffer"});
      if (!items.every(eligible)) return reply(409, {});
      res.writeHead(200, {"content-type":"application/zip","content-disposition":"attachment"});
      res.end(buffer);
      return;
    }
    const [, action, id] = req.url?.split("/") ?? [];
    const job = jobs.get(id);
    if (job) refreshStatus(job);
    if (action === "import" || action === "edition" || action === "revise") {
      let name: string, input: Buffer, proposals: string | undefined;
      let data;
      if (action === "edition") {
        if (!job || job.state !== "done" || job.hidden || job.retired) return reply(409, {});
        data = JSON.parse(decode(await read(req, 100000)));
        if (refreshStatus(job).hidden || job.retired || !jobs.has(id)) return reply(409, {});
        const files = verified(job);
        if (data.reuse && plain.has(job.ext)) {
          const plan = JSON.parse(files.approval.body.plan!);
          const fields = signedTextFields(
            decode(files.input),
            decode(files.output),
            plan,
            store.table(job, files.approval),
          );
          proposals = JSON.stringify(protectiveEdits(plan, fields));
        }
        name = job.name;
        input = files.input;
      } else {
        const size = Number(req.headers["content-length"]);
        if (!Number.isSafeInteger(size) || size <= 0 || size > limit + 100000) return reply(413, {});
        const bytes = await read(req, limit + 100000);
        if (bytes.length !== size) return reply(400, {});
        // Selection and rule literals stay in the private HTTP body, not URLs.
        if (req.headers["x-lca-described"] === "1") {
          const cut = bytes.indexOf(10);
          if (cut < 0 || cut > 100000) return reply(400, {});
          data = JSON.parse(decode(bytes.subarray(0, cut)));
          name = data.name;
          input = bytes.subarray(cut + 1);
        } else {
          data = {};
          name = decodeURIComponent(String(req.headers["x-name"]));
          input = bytes;
        }
        if (!input.length || input.length > limit) return reply(413, {});
      }
      const parent = action === "import" ? undefined : job;
      if (
        action !== "import" &&
        (!parent || parent.state !== "done" || !jobs.has(id) || refreshStatus(parent).retired || parent.hidden)
      )
        return reply(409, {});
      try {
        validateName(name);
      } catch {
        return reply(415, {});
      }
      const newId = randomUUID(),
        hash = sha(input);
      const siblings = parent
        ? [...jobs.values()].filter((j) => j.sourceId === parent.sourceId && !j.archivedId && !j.retired)
        : [];
      const change = action === "revise";
      let project = parent?.project;
      if (!parent && data.projectRef) {
        const selected = [...jobs.values()].find(j => j.project && projectRef(j) === data.projectRef &&
          !j.hidden && !j.retired && !j.archivedId && j.state !== "invalid");
        if (!selected) return reply(409,{});
        project = selected.project;
      } else if (!parent && data.newProject) {
        project = {name:data.newProject,seed:token()};
      }
      if (
        change &&
        siblings.some(
          (j) => running.has(j.id) || ["checking", "queued", "review", "processing"].includes(j.state),
        )
      )
        return reply(409, {});
      const fresh = store.create(
        {
          id: newId,
          project,
          name,
          ext: "",
          hash,
          size: input.length,
          created: Date.now(),
          sourceId: parent?.sourceId ?? newId,
          revision: parent ? parent.revision + Number(change) : 1,
          basedOn: parent?.id,
          proposalHash: proposals ? sha(proposals) : undefined,
          ...preferences(data),
        },
        input,
        proposals,
      );
      jobs.set(newId, fresh);
      if (proposals && data.confirmPrior === true) authorized.add(newId);
      if (change) for (const older of siblings) store.retire(older);
      reply(201, { id: newId, projectRef:projectRef(fresh) });
      runQueue();
      return;
    }
    if (!job) return reply(404, {});
    if (action === "pause" && ["queued", "review", "processing"].includes(job.state)) {
      authorized.delete(id);
      job.state = "paused";
      job.hasDraft = existsSync(checked(job.id,"draft.json"));
      delete job.panel;
      running.get(id)?.kill();
      runQueue();
      return reply(200, {});
    }
    if (
      action === "retry" &&
      ["failed", "paused"].includes(job.state) &&
      !running.has(id) &&
      !job.retired &&
      !job.hidden
    ) {
      delete job.error;
      if (existsSync(result(job))) finish(job);
      else job.state = "queued";
      runQueue();
      return reply(200, {});
    }
    if (["forget", "unhide", "purge", "retire"].includes(action)) {
      if (running.has(id) || ["checking", "queued", "processing", "review"].includes(job.state))
        return reply(409, {});
      pending.delete(id);
      if (action === "retire") store.retire(job);
      else if (action === "purge") {
        if (!job.hidden || req.headers["x-confirm-removal"] !== id) return reply(409, {});
        store.purge(job);
        jobs.delete(id);
      } else store.hide(job, action === "forget");
      return reply(200, {});
    }
    if (job.state !== "done" || job.hidden) return reply(409, {});
    if (action === "backup" || action === "project-backup") {
      if (transferring) return reply(409, {});
      transferring = true;
      try {
        const payload = decode(await read(req, action === "backup" ? 512 : 16000));
        const items: Job[] = [job];
        let password = payload;
        if (action === "project-backup") {
          const request = JSON.parse(payload);
          const ids = request.ids;
          if (!Array.isArray(ids) || !ids.includes(job.id) || new Set(ids).size !== ids.length ||
              typeof request.password !== "string" || !job.project) return reply(400, {});
          if (ids.length > maxRecords) return reply(413, {reason:"large_backup"});
          password = request.password;
          // Never add newly signed files that the user did not see.
          const selection = new Set(ids);
          for (const j of jobs.values()) {
            if (j.project?.seed !== job.project.seed || j.hidden || j.archivedId || j.state !== "done") continue;
            if (!selection.delete(j.id)) return reply(409, {reason:"project_changed"});
            if (j !== job) items.push(j);
          }
          if (selection.size) return reply(409, {reason:"project_changed"});
        }
        if (items.some(j => j.hidden || jobs.get(j.id) !== j || existsSync(checked(j.id,"hidden"))))
          return reply(409, {});
        for await (const part of store.backup(items, password)) {
          if (res.destroyed) return;
          if (!res.headersSent)
            res.writeHead(200, {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": "attachment",
            });
          if (!res.write(part)) {
            // A cancelled download may never drain. Release the transfer
            // slot promptly so the lawyer can retry without a restart.
            await new Promise<void>((resolve) => {
              const done = () => {
                res.off("close", done);
                res.off("drain", done);
                resolve();
              };
              res.once("close", done);
              res.once("drain", done);
            });
            if (res.destroyed) return;
          }
        }
        res.end();
      } catch (error) {
        if (res.headersSent) res.destroy();
        else if (error instanceof Error && error.message === "backup_size") reply(413, {reason:"large_backup"});
        else reply(422, { reason: "backup" });
      } finally {
        transferring = false;
      }
      return;
    }
    let files;
    try {
      files = verified(job);
    } catch {
      job.state = "invalid";
      return reply(409, {});
    }
    // Verification can take time on a large file. Recheck before returning bytes.
    if (refreshStatus(job).hidden) return reply(409, {});
    if (action === "preferences") return reply(200, preferences(job));
    if (action === "download" || action === "original" || action === "history") {
      if (action === "download" && job.retired)
        return reply(409, {});
      if (action === "history" && (!job.retired || req.headers["x-view-history"] !== id))
        return reply(409, {});
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" });
      res.end(action === "original" ? files.input : files.output);
      return;
    }
    if (plain.has(job.ext) && action === "prepare") return reply(200, { text: decode(files.output) });
    if (plain.has(job.ext) && action === "restore") {
      const request = JSON.parse(decode(await read(req, 4_000_000)));
      if (refreshStatus(job).hidden || !jobs.has(id)) return reply(409, {});
      const text = request.own === true ? decode(files.output) : request.text;
      if (typeof text !== "string" || !text) return reply(400, {});
      let fields;
      try {
        const ledger = store.table(job, files.approval);
        fields = signedTextFields(
          decode(files.input),
          decode(files.output),
          JSON.parse(files.approval.body.plan!),
          ledger,
        );
      } catch {
        return reply(412, {});
      }
      // The user selected the signed record itself. Replacements are restricted
      // to signed positions, never a global lexical substitution.
      if (request.own === true) return reply(200, restoreFields(text, fields));
      const hash = sha(text);
      if ([...jobs.values()].some((j) => j.id !== job.id && j.outputHash === hash))
        return reply(409, { reason: "wrong_copy" });
      if (text === decode(files.output)) return reply(200, restoreFields(text, fields));
      const choices = rewriteFields(text, fields);
      if (request.selected !== undefined) {
        if (
          pending.get(id) !== hash ||
          !Array.isArray(request.selected) ||
          !request.selected.length ||
          request.selected.some((i: unknown) => !Number.isInteger(i) || !choices[i as number])
        )
          return reply(409, {});
        pending.delete(id);
        const picked = new Set(request.selected);
        return reply(
          200,
          restoreFields(
            text,
            choices.filter((_, i) => picked.has(i)),
          ),
        );
      }
      pending.set(id, hash);
      return reply(200, { choices });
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
