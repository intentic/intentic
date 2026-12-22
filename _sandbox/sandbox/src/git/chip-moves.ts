import { isScratch } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import { scopedPaths } from "@intentic/sandbox-contract/schemas/git/git-scope";
import type { Services } from "../composition.js";
import { createChipStaging } from "./changes/chip-staging.js";
import { type IndexTargets, ownWork } from "./changes/index-targets.js";

// The staging the Changes panel asks for by an origin's chip or by the file. Both go ahead of a land's derived writers,
// and what those write afterwards is staged again before a commit may start (land/rederive.ts afterDeriving), so the
// commit carries it. Every caller holds the repo lock.

// A file staged by hand stands for itself: it claims nothing a writer makes.
const HAND_STAGED = "";

export interface ChipMoves {
    readonly stageByHand: (repo: string, dir: string, paths: readonly string[]) => Promise<void>;
    readonly lightChip: (repo: string, dir: string, origin: string) => Promise<void>;
    readonly clearChip: (repo: string, dir: string, origin: string) => Promise<void>;
}

export interface ChipMoveDeps {
    readonly services: Pick<Services, "git" | "agentOrigins">;
    readonly targets: Pick<IndexTargets, "scratchIn">;
    readonly view: GitView | undefined;
    // Runs `task` over what a land's writers wrote in `dir` once they end; false, and never, where none are due.
    readonly afterDeriving: (dir: string, key: string, task: (wrote: readonly string[]) => Promise<void>) => boolean;
    readonly invalidateScan: () => void;
}

export const createChipMoves = ({ services, targets, view, afterDeriving, invalidateScan }: ChipMoveDeps): ChipMoves => {
    // An origin chip's staging, remembered per repo and origin so clearing the chip puts back exactly what lighting it
    // replaced (chip-staging.ts). Only the unstaged side: staging a conflict marks it resolved, which no chip does for
    // the owner.
    const chips = createChipStaging({
        indexEntries: services.git.indexEntries,
        writeIndexEntries: services.git.writeIndexEntries,
        stagePaths: services.git.stagePaths,
    });
    const headOf = async (dir: string): Promise<string | undefined> => (await services.git.changedFiles(dir)).head;
    // Whether writers are due in `dir`, whose output `origin`'s staging then takes once they have written it.
    const retakeDerived = (repo: string, dir: string, origin: string): boolean =>
        afterDeriving(dir, origin, async (wrote) => {
            const head = await headOf(dir);
            const origins = origin === HAND_STAGED ? {} : await services.agentOrigins.forRepo(repo, dir, head, view);
            await chips.retake(repo, dir, origin, head, wrote, (path) => origins[path]?.includes(origin) === true);
            invalidateScan();
        });
    return {
        stageByHand: async (repo, dir, paths) =>
            retakeDerived(repo, dir, HAND_STAGED) ? chips.light(repo, dir, HAND_STAGED, await headOf(dir), paths) : services.git.stagePaths(dir, paths),
        lightChip: async (repo, dir, origin) => {
            retakeDerived(repo, dir, origin);
            const { head, unstaged } = await services.git.changedFiles(dir);
            const origins = await services.agentOrigins.forRepo(repo, dir, head, view);
            const scratch = await targets.scratchIn(repo, dir);
            const paths = scopedPaths({ conflicted: [], staged: [], unstaged: ownWork(repo, unstaged) }, ["unstaged"], { origin }, origins);
            await chips.light(repo, dir, origin, head, paths.filter((path) => !isScratch(path, scratch)));
        },
        clearChip: (repo, dir, origin) => chips.clear(repo, dir, origin, () => headOf(dir)),
    };
};
