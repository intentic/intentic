import type { AppFit } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { vendorBuildsFor } from "../../../bin/vendor-packages.mjs";
import { opt } from "../../opt.js";
import { type CatalogApp, checkOf } from "./linux-catalog.js";
import { SOURCE } from "./jobs.js";

/* HOW A LISTING WOULD RUN IN THIS SANDBOX (2026-12-21): as its Debian package, or its maker's own, with what a run on a sandbox's
   desktop showed of it (its recipe's `checked`), or `untested` when nobody ran it. A 3D game is blocked while the sandbox draws on
   its CPU, and lending it a GPU lifts that. Most makers build their package for amd64 alone, so on an ARM sandbox it is
   blocked and says so. */

// Said by its maker where Debian does not carry it: "Package from Discord Inc.".
const howOf = (listing: CatalogApp): string => (listing.packages.debian === undefined ? `Package from ${listing.publisher ?? "its maker"}` : "Debian package");

export const GPU_NOTE = "Needs a GPU: this sandbox draws on its CPU, where a 3D game is too slow to play.";

/** Why a listing's package cannot be installed on this sandbox's processor; undefined when it can. Pure. */
export const archProblem = (listing: CatalogApp, arch: string): string | undefined =>
    listing.packages.debian === undefined && !vendorBuildsFor(listing.sandbox?.vendor?.package ?? "", arch)
        ? `${listing.publisher ?? "Its maker"} builds it for Intel and AMD processors only, and this sandbox runs on ${arch}.`
        : undefined;

export const fitFor = (listing: CatalogApp, here: { readonly gpu: boolean; readonly arch: string }, size: number | undefined): AppFit => {
    const blocked = listing.sandbox?.needs?.includes("gpu") === true && !here.gpu;
    const wrongArch = archProblem(listing, here.arch);
    const check = checkOf(listing);
    const base = {
        listing: listing.id,
        place: SANDBOX_PLACE,
        source: SOURCE,
        build: "linux" as const,
        how: howOf(listing),
        recommended: true,
        ...opt("downloadBytes", size),
    };
    if (wrongArch !== undefined) {
        return { ...base, verdict: "blocked", note: wrongArch, facts: [], shots: [] };
    }
    if (blocked) {
        return { ...base, verdict: "blocked", note: GPU_NOTE, lift: { kind: "capability", what: "gpu" }, facts: [], shots: [] };
    }
    if (check === undefined) {
        return { ...base, verdict: "untested", facts: [], shots: [] };
    }
    return {
        ...base,
        // Nothing lifts what a run saw refuse to start here.
        verdict: check.verdict === "broken" ? "blocked" : check.verdict,
        ...opt("note", check.note),
        facts: check.facts ?? [],
        checked: { at: check.at, on: check.on },
        shots: check.shots ?? [],
    };
};
