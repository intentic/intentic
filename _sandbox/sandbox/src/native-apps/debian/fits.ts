import type { AppFit } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import type { CatalogApp } from "./linux-catalog.js";
import { SANDBOX_CHECKS } from "./checked.js";
import { SOURCE } from "./jobs.js";

/* HOW A LISTING WOULD RUN IN THIS SANDBOX (2026-12-21): always as its Debian package, with what a run on a sandbox's
   desktop showed of it (checked.ts), or `untested` when nobody ran it. A 3D game is blocked while the sandbox draws on
   its CPU, and lending it a GPU lifts that. */

const HOW = "Debian package";
const CHECKED_ON = "Debian trixie";
export const GPU_NOTE = "Needs a GPU: this sandbox draws on its CPU, where a 3D game is too slow to play.";

export const fitFor = (listing: CatalogApp, gpuHere: boolean, size: number | undefined): AppFit => {
    const blocked = listing.sandbox?.gpu === true && !gpuHere;
    const check = SANDBOX_CHECKS[listing.id];
    const base = {
        listing: listing.id,
        place: SANDBOX_PLACE,
        source: SOURCE,
        build: "linux" as const,
        how: HOW,
        recommended: true,
        ...opt("downloadBytes", size),
    };
    if (blocked) {
        return { ...base, verdict: "blocked", note: GPU_NOTE, lift: { kind: "capability", what: "gpu" }, facts: [], shots: [] };
    }
    if (check === undefined) {
        return { ...base, verdict: "untested", facts: [], shots: [] };
    }
    return {
        ...base,
        verdict: check.verdict,
        ...opt("note", check.note),
        facts: [...check.facts],
        checked: { at: check.at, on: CHECKED_ON },
        shots: [...check.shots],
    };
};
