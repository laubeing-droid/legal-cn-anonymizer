// File-backed dictionaries are the only native dependencies used at runtime.
const dictionaries = DICTIONARIES;
function unavailable() {
  throw Error("Unsupported native operation");
}
export function readFileSync(name) {
  if (Object.hasOwn(dictionaries, name)) return dictionaries[name];
  return unavailable();
}
export function isIP(value) {
  if (!/^[a-fA-F0-9:.]+$/.test(value)) return 0;
  try {
    return new URL("http://[" + value + "]/").hostname.startsWith("[") ? 6 : 0;
  } catch {
    return 0;
  }
}
export {
  unavailable as existsSync,
  unavailable as join,
  unavailable as dirname,
  unavailable as resolve,
  unavailable as fileURLToPath,
  unavailable as parse,
  unavailable as createHash,
  unavailable as availableParallelism,
  unavailable as closeSync,
  unavailable as openSync,
  unavailable as readSync,
};
