import { isNewer } from "@intentic/sandbox-contract/state/versions";

// The oldest release whose state this daemon deliberately keeps converting. This is a data floor, not the daemon peer
// floor: a sandbox can skip many daemon releases, so its files can be much older than the daemon that last booted it.
//
// 2026-12-21: v1.188.0 is the oldest release represented by state-shapes.json. Its workspace settings, capabilities,
// automations, bundles, ledgers and usage files still have frozen shapes that today's histories bring forward. Do not
// raise this until `_tools/checks/state-floor.mjs --floor=<release>` is clean and the release notes say how an older
// sandbox must be updated through an intermediate release.
/** @public Read by the state-floor check (_tools/checks/state-floor.mjs), from this file's text. */
export const OLDEST_CONVERTED_STATE = "1.188.0";

const stateFloorTag = (): string => `v${OLDEST_CONVERTED_STATE}`;

// A document can declare a narrower horizon of its own (an interchange format with an explicit version, for example).
// The global state floor is the baseline for every ordinary stored document; the later of the two is what the generated
// conversion checks need to keep proving.
export const conversionHorizon = (documentHorizon: string | undefined): string =>
    documentHorizon !== undefined && isNewer(documentHorizon.replace(/^v/, ""), OLDEST_CONVERTED_STATE) ? documentHorizon : stateFloorTag();
