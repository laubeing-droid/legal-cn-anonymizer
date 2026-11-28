// Release-face identity (ticket 25, 版本漂移机制 #1/#2): package.json is the
// SINGLE version source — no second constant anywhere. The CLI --version face
// and the DSH plugin status() face both emit the
// {package, version, modelReleaseTag, channel} triple, and every receipt /
// ledger header signs itself with creator = <pkg>@<version> so a mixed-copy
// installation (global CLI + host-embedded plugin) is always attributable to
// the copy that wrote it.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { currentModelReleaseTag } from "./ner/model-source.ts";

// src/identity.ts -> ../../package.json ; dist/identity.js -> same target
// (tsc mirrors the tree), so one read serves both faces.
const PKG_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

const pkg = JSON.parse(readFileSync(PKG_PATH, "utf8")) as {
  name?: unknown;
  version?: unknown;
  engines?: { node?: unknown };
  dsh?: { channel?: unknown };
};

if (typeof pkg.name !== "string" || pkg.name.length === 0) {
  throw new Error(`identity: ${PKG_PATH} has no name`);
}
if (typeof pkg.version !== "string" || pkg.version.length === 0) {
  throw new Error(`identity: ${PKG_PATH} has no version`);
}
if (typeof pkg.dsh?.channel !== "string" || pkg.dsh.channel.length === 0) {
  throw new Error(`identity: ${PKG_PATH} declares no dsh.channel (channel declaration contract)`);
}

export const PACKAGE_NAME: string = pkg.name;
export const VERSION: string = pkg.version;
/** The declared distribution channel (host install gate reads the same field). */
export const DSH_CHANNEL: string = pkg.dsh.channel;
/** The declared node floor (engines.node — doctor reads it, never hardcodes). */
export const ENGINES_NODE: string = typeof pkg.engines?.node === "string" ? pkg.engines.node : "";

/** Receipt / ledger header signature: which copy produced this artifact. */
export function creatorTag(): string {
  return `${PACKAGE_NAME}@${VERSION}`;
}

export interface IdentityTriple {
  package: string;
  version: string;
  modelReleaseTag: string;
  channel: string;
}

/** The identity triple (审核报告 §D3 机制 1): CLI --version and plugin
 *  status() both emit this — one source, two faces, no drift. */
export function identityTriple(): IdentityTriple {
  return {
    package: PACKAGE_NAME,
    version: VERSION,
    modelReleaseTag: currentModelReleaseTag(),
    channel: DSH_CHANNEL,
  };
}
