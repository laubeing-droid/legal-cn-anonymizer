// The four masking modes (aggregated ledger row C5) are the skeleton slot
// surface: alias / partial / full / blank.
//
// Track mapping (owner decision, field-universe v1):
//   alias                  -> replace track (pseudonymization, ledger-backed,
//                             reversible via the ledger)
//   partial / full / blank -> mask track (irreversible at type level; the
//                             receipt says so per class)
//   keep spans             -> leave track (facts that stay: amounts, legal
//                             event dates, case numbers, court actors)
//
// Per-category mode mixing (one class masked, another aliased) is layered on
// later tickets; the skeleton applies one global mode per run.

export type Mode = "alias" | "partial" | "full" | "blank";

export type Track = "replace" | "mask" | "keep";

export type Action = "code" | "partialMask" | "fullMask" | "erase" | "keep";

export const MODES: readonly Mode[] = ["alias", "partial", "full", "blank"];

export function isMode(value: string): value is Mode {
  return (MODES as readonly string[]).includes(value);
}

// One decision table: mode x track -> receipt action. "keep" wins over every
// mode; mask-track and replace-track spans both render through the mode.
export function actionFor(mode: Mode, track: Track): Action {
  if (track === "keep") return "keep";
  switch (mode) {
    case "alias":
      return "code";
    case "partial":
      return "partialMask";
    case "full":
      return "fullMask";
    case "blank":
      return "erase";
  }
}
