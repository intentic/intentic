import { blockersOf } from "@intentic/sandbox-contract/events/land-conflict";
import type { Services } from "../../composition.js";
import type { LandOutcome } from "./land.js";
import { landTimings } from "./run/land-run.js";
import { savedForLand, type SaveForLandDeps } from "./saves/quiet-save.js";
import { versionCommitsSettled, versionProjectFolders, versionSettling } from "./version-landed.js";

// TWO LANDS AT ONCE. A land into the main tree waits for the version commits other lands owe, rebases onto them, and is
// then judged under the repos' locks. Another land can write the tree between the wait and the lock: its files are
// uncommitted there, and the second was refused on them as the owner's own edits. On 2026-12-29 two turns ended a quarter
// of a second apart in a hands-off sandbox, and the card of the second asked its owner about an edit nobody had made. So a
// refusal over uncommitted edits is no verdict while somebody commits them without being asked: another land that still
// owes its commit, or a sandbox that saves its owner's edits by itself. That commit is made, and the land rebased and
// judged again, where the two either merge or clash as committed work does, which is the conversation's own to resolve.

// Each round past the first is one more write that slipped in between; a refusal that outlives them is told as it stands,
// and lands by itself once the edits are gone (rest/cleared-land.ts).
const ROUNDS = 3;

export type BehindLandsDeps = SaveForLandDeps & Pick<Services, "perf">;

// The repos a land was refused in over something uncommitted there.
const uncommittedIn = ({ conflicts }: Pick<LandOutcome, "conflicts">): string[] =>
    (conflicts ?? []).flatMap((conflict) => (blockersOf([conflict]).some(({ reason }) => reason === "workspace") ? [conflict.repo] : []));

/** `land` run behind the version commits these repos are owed: again while what refused it is not its owner's to commit. */
export const landBehindLands = async <T extends { readonly outcome: Pick<LandOutcome, "conflicts"> }>(
    services: BehindLandsDeps,
    id: string,
    repos: readonly string[],
    land: () => Promise<T>,
): Promise<T> => {
    const time = landTimings(services.perf, id);
    for (let round = 1; ; round += 1) {
        await time("prepare", "versionWait", () => versionCommitsSettled(services, repos));
        // What file sync delivered meanwhile, committed so the land's rebase reaches it.
        await time("prepare", "projectFolders", () => versionProjectFolders(services, repos));
        const done = await land();
        const refused = uncommittedIn(done.outcome);
        if (refused.length === 0 || round === ROUNDS) {
            return done;
        }
        const clears = versionSettling(services, refused) !== undefined || (await time("prepare", "ownEdits", () => savedForLand(services, refused)));
        if (!clears) {
            return done;
        }
    }
};
