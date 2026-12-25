import { relative, sep } from "node:path";
import {
    type AgentArchiveDeps,
    type BuildOutputQuiet,
    buildOutputsReapable,
    NO_QUIET,
    NORMAL_QUIET,
    type PrunedAt,
    reapOneBuildOutput,
    type RunningJobs,
    type SweptCheckout,
    sweepBuildOutputs,
} from "../archive.js";
import { removeQuietly } from "../../worktrees/build-outputs/build-outputs.js";
import { boardCard } from "../board-card.js";

// The one door to removing build output from conversation checkouts (worktrees/build-outputs/build-outputs.ts says what counts as one): the
// hourly sweep, the disk-pressure watch and the Storage card's Clean press all go through it, so they share one memory
// of which checkout was already emptied and one rule for which may be.

// A big sweep's IO spread out: a pause between folders when nothing is short, almost none when the disk is.
const PACE_MS = 2000;
const PRESSED_PACE_MS = 200;

export interface BuildOutputReaper {
    // The settled checkouts whose quiet time has passed (landed ones after an hour, the rest after the settings' idle
    // hours), and the incremental caches of those settled an hour.
    readonly sweep: (now: number) => Promise<SweptCheckout[]>;
    // Every settled checkout now, landed first then the longest idle, until `enough` says the disk has room again.
    readonly reapUnderPressure: (now: number, enough: () => Promise<boolean>) => Promise<SweptCheckout[]>;
    // A person's press: every settled checkout now, whatever an earlier pass remembers.
    readonly reapAll: (now: number) => Promise<SweptCheckout[]>;
    // A person's press on one conversation's row; throws CheckoutBusy when something runs in it.
    readonly reapOne: (id: string) => Promise<SweptCheckout>;
    // Whether the build output at this path (inside a conversation's checkout) may be removed now.
    readonly reapable: (path: string, now: number) => boolean;
}

export interface BuildOutputReaperDeps {
    // The registry, conversations and worktrees the sweep reads (the composition's services, as archive.ts takes them).
    readonly archive: AgentArchiveDeps;
    readonly worktreesRoot: string;
    readonly runningJobs: RunningJobs;
    // The hourly sweep's clock, read each pass; NORMAL_QUIET where nothing sets it (a test's lever).
    readonly quiet?: () => Promise<BuildOutputQuiet>;
    readonly remove?: (path: string) => Promise<void>;
}

export const createBuildOutputReaper = (deps: BuildOutputReaperDeps): BuildOutputReaper => {
    // Which checkouts were already emptied at which card state, for the daemon's life (archive.ts PrunedAt).
    const prunedAt: PrunedAt = new Map();
    const remove = deps.remove ?? removeQuietly;
    // The conversation a path inside one of its checkouts belongs to.
    const ownerOf = (path: string): string | undefined => {
        const rel = relative(deps.worktreesRoot, path);
        const id = rel.split(sep)[0];
        return id === "" || id === ".." ? undefined : id;
    };
    return {
        sweep: async (now) =>
            sweepBuildOutputs(deps.archive, {
                now,
                quiet: (await deps.quiet?.()) ?? NORMAL_QUIET,
                runningJobs: deps.runningJobs,
                prunedAt,
                paceMs: PACE_MS,
                remove,
            }),
        reapUnderPressure: (now, enough) =>
            sweepBuildOutputs(deps.archive, { now, quiet: NO_QUIET, runningJobs: deps.runningJobs, prunedAt, paceMs: PRESSED_PACE_MS, enough, remove }),
        reapAll: (now) =>
            sweepBuildOutputs(deps.archive, { now, quiet: NO_QUIET, runningJobs: deps.runningJobs, prunedAt: new Map(), paceMs: PRESSED_PACE_MS, remove }),
        reapOne: (id) => reapOneBuildOutput(deps.archive, deps.runningJobs, id, remove),
        reapable: (path, now) => {
            const id = ownerOf(path);
            if (id === undefined) {
                return false;
            }
            const agent = boardCard(deps.archive.agents, id);
            return agent !== undefined && buildOutputsReapable(deps.archive, deps.runningJobs, agent, now);
        },
    };
};

