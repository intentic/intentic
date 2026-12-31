import { join } from "node:path";
import { type PreparingUpdate, PreparingUpdateSchema, type StagedUpdate, StagedUpdateSchema } from "@intentic/sandbox-contract/schemas/system";
import { type UpdateOutcome, UpdateOutcomeSchema } from "@intentic/sandbox-contract/schemas/updates";
import type { z } from "zod";
import { outcomeWithNetd } from "../../seams/restart/switch-in-place.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { watchFileChanges } from "../../store/plain-files/file-changes.js";
import { readJsonMarker } from "../../store/plain-files/json-marker.js";
import { updatePolicyDocument } from "./update-policy.js";
import { skippedUpdateDocument } from "./update-skip.js";

// What the host says about this sandbox's version, in the files it writes onto /history. Advisory only: the update,
// the swap and going back are the host's, and each marker is only how the sandbox and its owner hear of them.

// Whether an update is already downloaded, reported by the only thing that can know: `ic sandbox prepare` writes this
// marker when it finishes, and removes it once a swap consumes it. The swap re-derives everything from the host record
// and refuses the fast path if anything drifted.
// Written by ic (_hosts/ic/src/sandbox/staged.blood), its plan the pre-flight's line verbatim; declared so its shape is
// frozen like every other stored file, and a change to it that an older marker would not satisfy fails the typecheck.
// Not the boot step's to look for: ic writes and removes it.
export const stagedUpdateDocument = defineDocument({
    root: "history",
    path: "update-staged.json",
    // An update the host downloaded and built for this sandbox (`ic sandbox prepare`); about this machine only.
    portability: "derived",
    boot: false,
    schema: StagedUpdateSchema,
});

// A download of the next update running on the host right now, with its step and how far the pull has got: `ic
// sandbox prepare` rewrites it every few seconds while it works (_hosts/ic/src/sandbox/preparing.blood) and removes it
// when it ends. Declared for the same reasons as the staged marker, and like it never written here.
export const updatePreparingDocument = defineDocument({
    root: "history",
    path: "update-preparing.json",
    // A download the host is running for this sandbox right now (ic rewrites it every few seconds, removes it when
    // done).
    portability: "derived",
    boot: false,
    schema: PreparingUpdateSchema,
});

// What the host last did about this sandbox's version: an update that took, one it gave up on, and until when the
// version before stays ready. Written by ic (_hosts/ic/src/sandbox/outcome.blood) on the volume both containers share,
// so the version that ends up running reads what happened to the other one. Declared for the same reasons as the
// staged marker, and like it never written here.
export const updateOutcomeDocument = defineDocument({
    root: "history",
    path: "update-outcome.json",
    // What the host last did about this sandbox's version (ic writes it), the owner's skipped release, and why the last
    // boot could not start (the daemon writes it, the host's probation reads it): all rebuilt by whoever next says.
    portability: "derived",
    boot: false,
    schema: UpdateOutcomeSchema,
});

// One of the host's markers, or undefined. Never throws: a missing, unreadable, or newer-format marker all read as
// nothing said, since each is only ever advice.
const hostMarker = async <T>(historyRoot: string, path: string, schema: z.ZodType<T>): Promise<T | undefined> =>
    await readJsonMarker(join(historyRoot, path), schema);

// What the host left for us, or undefined when nothing is staged.
export const stagedUpdate = (historyRoot: string): Promise<StagedUpdate | undefined> => hostMarker(historyRoot, stagedUpdateDocument.path, StagedUpdateSchema);

// The host's last word on this sandbox's version, or undefined when it has said nothing this build can read.
export const updateOutcome = async (historyRoot: string): Promise<UpdateOutcome | undefined> =>
    outcomeWithNetd(await hostMarker(historyRoot, updateOutcomeDocument.path, UpdateOutcomeSchema));

// How long the host's last word on a running download stands. ic rewrites the marker every 4 s (preparing.blood
// HEARTBEAT); one that is killed cannot take it down, and a bar frozen at 40% forever is worse than no bar. Well past
// a missed beat or two on a busy machine, well short of the minutes a stuck bar would sit on a card.
export const PREPARING_FRESH_MS = 60_000;

// The download the host says is running, or undefined when none is: no marker, one this build cannot read, or one whose
// heartbeat stopped longer ago than PREPARING_FRESH_MS.
export const preparingUpdate = async (historyRoot: string, now: number): Promise<PreparingUpdate | undefined> => {
    const said = await hostMarker(historyRoot, updatePreparingDocument.path, PreparingUpdateSchema);
    return said !== undefined && now - said.at <= PREPARING_FRESH_MS ? said : undefined;
};

// The files on /history whose change can make an update takeable or not: the host's three markers, and the owner's skip
// and switch.
const UPDATE_FILES: ReadonlySet<string> = new Set([
    stagedUpdateDocument.path,
    updatePreparingDocument.path,
    updateOutcomeDocument.path,
    skippedUpdateDocument.path,
    updatePolicyDocument.path,
]);

/**
 * Calls `changed` whenever one of the update files on `historyRoot` is written or removed, ic's through `docker exec`
 * included, with its name when the platform said it; answers the stop, or undefined when the directory cannot be watched.
 */
export const watchUpdateMarkers = (historyRoot: string, changed: (name: string | undefined) => void): (() => void) | undefined =>
    watchFileChanges(historyRoot, UPDATE_FILES, changed);
