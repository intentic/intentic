import type { Environment } from "../../schemas/environment.js";
import type { Info } from "../../schemas/system.js";
import { rebuildPending } from "../../state/sandbox-build.js";

/* ONE RESTART FOR BOTH. An approved environment and a newer release each wait for the same thing, this sandbox's
   container replaced, and until 2026-12-25 each asked for it alone: "Rebuild now" on Environment, "Update now" on
   Overview. Their owner had to guess which to press first, and often restarted twice. Where both wait, one swap brings
   both, and every surface offers that one, as the update (the release is what a reader knows by name):

   - hosted: the platform builds a recipe on the newest release every time, so the recipe's rebuild is the update too,
     while its plain restart leaves the recipe behind.
   - Docker Compose: the file that builds the recipe pulls the newest release as it does.
   - a computer's `ic`: its update composes the approved recipe onto the new release, but leaves out any privilege the
     container never had, since nobody reviewed the recipe for that run. A recipe asking for privileges goes in by its
     hash instead, a rebuild, which builds on the release once that is downloaded.

   Read by the "Needs you" rows (needs-rule.ts), the editor's cards (useOneSwap.ts) and the daemon's own quiet-moment swaps. */

/** The approved environment the running sandbox does not have yet, a rebuild or a live apply away. */
export const environmentWaiting = (environment: Pick<Environment, "approved" | "appliedHash"> | undefined): Environment["approved"] =>
    rebuildPending(environment?.approved?.hash, environment?.appliedHash) ? environment?.approved : undefined;

/** Whether the update on offer is already downloaded. A staged one with no version still counts; one a newer release has
 *  overtaken does not. */
export const updateStaged = (info: Pick<Info, "latest" | "staged"> | undefined): boolean => {
    const ready = info?.staged;
    return ready !== undefined && (ready.version === undefined || info?.latest === undefined || ready.version === info.latest);
};

// The line a recipe asks the container's privileges with. The daemon's own fragments alone may write it (overlay-lint.ts).
const ASKS_PRIVILEGES = /^#\s*intentic:runtime\s/m;

export interface OneSwapFacts {
    readonly environment: Pick<Environment, "approved" | "appliedHash" | "container" | "manager" | "localImage"> | undefined;
    readonly info: Pick<Info, "updateAvailable" | "latest" | "staged" | "preparing"> | undefined;
    // intentic runs the machine, rather than a computer of the owner's.
    readonly hosted: boolean;
    // The platform's build of this very recipe failed: held apart, so a recipe that does not build never holds back the release.
    readonly buildFailed?: boolean | undefined;
}

/** The one swap that brings both the approved environment and the release on offer: which of the machine's two it is.
 *  Undefined where only one of them waits, or none here brings both. */
export type OneSwap = "update" | "rebuild" | undefined;

export const oneSwapOf = ({ environment, info, hosted, buildFailed }: OneSwapFacts): OneSwap => {
    const recipe = environmentWaiting(environment);
    const staged = updateStaged(info);
    // A sandbox built from a checkout gets its next image from there, and a download that refuses this sandbox's files is no offer.
    const released = info?.updateAvailable === true && environment?.localImage === undefined && !(staged && info.staged?.plan?.ok === false);
    if (recipe === undefined || !released) {
        return undefined;
    }
    if (hosted) {
        return buildFailed === true ? undefined : "rebuild";
    }
    if (environment?.manager === "compose") {
        return "rebuild";
    }
    // A container nobody named is one no `ic` swaps.
    if (environment?.container === undefined) {
        return undefined;
    }
    if (!ASKS_PRIVILEGES.test(recipe.content)) {
        return "update";
    }
    return staged || info?.preparing !== undefined ? "rebuild" : undefined;
};
