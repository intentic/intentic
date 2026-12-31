import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Logger } from "pino";
import { feedHeadSha } from "../../git/changes/changes.js";
import { uncommittedPaths } from "../../git/changes/checkout-status.js";
import { readOnFeed } from "../../git/feed/checkout-feed.js";
import { materializedPaths } from "../../git/changes/changes-porcelain.js";
import { checkpointOf } from "./agent-changes.js";
import type { IsolatedAgent, Remover } from "../registry/agents-store.js";
import { mainTreeRepos } from "./branch/branch-repos.js";
import { landedFilesIn } from "./rederive.js";
import { createPathLists, type ExpiryTracker } from "../registry/expiry.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";

// Whether a land's uncommitted work is still in the main tree, the one thing sha-keyed standing (standing.ts) can't
// see: discard those changes and no sha moves, yet nothing of the land remains. Present means still dirty, absorbed
// into history, or on disk where the checkout's ignore rules hide it from git (ignoredOnDisk); opposite of origins.ts,
// where a commit ENDS a claim instead of confirming it.
//
// A FILE THE REPOSITORY DERIVES IS NOT COUNTED (landedFilesIn, as in every other reading of a land): no land puts one in the
// tree, the repository's writers do, seconds later (rederive.ts). Counted, each read as taken out until they had, so a
// land that touched one said "116/117" and offered Land again until its commit (2026-12-24).
//
// WHO TOOK IT OUT is read off who acted on the main tree between two readings: the people noted as they threw changes
// away (`note`) and the agents the caller saw at work there (`refresh`'s `active`). Only a sole candidate is named; two,
// or none, name nobody, since a guess that hides Land again from work a person wants back is worse than saying nothing.
// A reading this process has never taken before (a restart) keeps what the record says instead: the window it would be
// read off is gone.

export interface LandedPresence {
    // Paths this agent's lands put in the main tree, across the whole composition.
    readonly landed: number;
    // How many are still there; never above `landed`, below it only once someone took some out.
    readonly present: number;
    // Who took the missing part out, when a reading could tell.
    readonly removedBy?: Remover;
    // It went by the conversation's own Undo (undo/undo.ts), which the record says; nothing is read off the tree for it.
    readonly undone?: true;
}

export interface LandedPresences {
    // Only for an agent missing some of it; both 'never landed' and 'fully present' read as nothing to say.
    readonly of: (id: string) => LandedPresence | undefined;
    // Someone who may take landed work out of the main tree, noted as they act; the next refresh reads every note since
    // the one before it.
    readonly note: (remover: Remover) => void;
    // Re-reads these agents, `active` being who the caller saw at work in the main tree since the last reading (an agent
    // whose turn runs there); returns whether any reading moved (caller broadcasts on true).
    readonly refresh: (entries: readonly IsolatedAgent[], active?: readonly Remover[]) => Promise<boolean>;
    // Whether this process has read the agent at all: only then does no reading mean nothing of it is missing.
    readonly measured: (id: string) => boolean;
    readonly forget: (ids: readonly string[]) => void;
    // Cache sizes and text weight, for the durable resource series (same accounting as origins.metrics).
    readonly metrics: () => Readonly<Record<string, number>>;
}

// How many paths a landing put in the tree, and which of them neither git reading finds there (dirty or committed).
// `applied` narrows the agent's own paths to what this patch actually carried.
const tallyLanding = (
    own: readonly string[],
    applied: ReadonlySet<string>,
    committed: ReadonlySet<string>,
    uncommitted: ReadonlySet<string>,
): { readonly count: number; readonly missing: readonly string[] } => {
    let count = 0;
    const missing: string[] = [];
    for (const path of own) {
        if (!applied.has(path)) {
            continue;
        }
        count += 1;
        if (!committed.has(path) && !uncommitted.has(path)) {
            missing.push(path);
        }
    }
    return { count, missing };
};

// One key per candidate: an agent by its id, a person by their address (one with none is one unnamed person).
export const removerKey = (remover: Remover | undefined): string =>
    remover === undefined ? "" : remover.kind === "agent" ? `agent:${remover.id}` : `person:${remover.email ?? ""}`;

// The one candidate a window holds, or none when it holds two or more, or nobody.
const soleRemover = (candidates: readonly Remover[]): Remover | undefined => {
    const distinct = new Map(candidates.map((remover) => [removerKey(remover), remover]));
    return distinct.size === 1 ? [...distinct.values()][0] : undefined;
};

// Who a reading names. Nothing newly missing keeps the name it had; a first reading in this process takes the record's;
// something newly missing takes the window's sole candidate, and nobody when the window cannot say.
const removerOf = (
    entry: IsolatedAgent,
    before: LandedPresence | undefined,
    reading: { readonly landed: number; readonly present: number },
    seen: boolean,
    sole: Remover | undefined,
): Remover | undefined => {
    if (before !== undefined && reading.present >= before.present) {
        return before.removedBy;
    }
    return seen ? sole : entry.landing.removedBy;
};

// A reading of an agent's counts: nothing when all of it is there, else the counts and who, if anyone, is named.
const readingOf = (
    entry: IsolatedAgent,
    counts: { readonly landed: number; readonly present: number },
    before: LandedPresence | undefined,
    seen: boolean,
    sole: Remover | undefined,
): LandedPresence | undefined => {
    if (counts.landed <= counts.present) {
        return undefined;
    }
    const removedBy = removerOf(entry, before, counts, seen, sole);
    return removedBy === undefined ? { landed: counts.landed, present: counts.present } : { landed: counts.landed, present: counts.present, removedBy };
};

// Whether a reading says anything the one before it did not.
const readingMoved = (before: LandedPresence | undefined, reading: LandedPresence | undefined): boolean =>
    before?.landed !== reading?.landed || before?.present !== reading?.present || before?.undone !== reading?.undone || removerKey(before?.removedBy) !== removerKey(reading?.removedBy);

// Whose last land reached the main tree: a spawned child's that went into its parent's checkout did not, and the
// parent's own land is what brings it there (land-target.ts). Nor does a repo started from a branch (mainTreeRepos).
const landedInMainTree = (entry: IsolatedAgent): boolean => entry.placement.landedInto === undefined;

// A repo's landing still counted against the main checkout's files: one recorded through the door that records it and
// not yet marked absorbed (markLandingAbsorbed), past which history alone answers.
const unabsorbed = (composed: IsolatedAgent["placement"]["repos"][number]): boolean =>
    composed.landedTip !== undefined && composed.landedHead !== undefined && composed.absorbed === undefined;

// Whether a reading of this agent reads the main checkout's files: only a land into the main tree some repo has not
// absorbed yet. Every other agent's reading is answered by its record and history, which no file changing can move.
export const presenceReadsFiles = (entry: IsolatedAgent): boolean =>
    landedInMainTree(entry) && entry.landing.undone === undefined && mainTreeRepos(entry.placement).some(unabsorbed);

// What an Undo left standing, as it wrote it down: git cannot say it, since a commit reversed is still in history.
const undoneReading = ({ landing: { undone } }: IsolatedAgent): LandedPresence | undefined =>
    undone === undefined ? undefined : { landed: undone.files + undone.left, present: undone.left, removedBy: { kind: "person", ...undone.by }, undone: true };

// Pathspecs per `ls-files` call, well under the kernel's argument limit even for long paths. The runner reads each as a
// literal name (literalPathspecs), so a `[slug]` folder matches only itself.
const PATHS_PER_CALL = 500;

// Of these paths, the ones on disk that the checkout's ignore rules hide from `ls-files --others --exclude-standard`. A
// land applies a patch, which writes an ignored path like any other (a `.intentic/` file the root repo does not track),
// and nothing a person discards in Changes can reach it, since Changes never lists it: it is still there, and reading
// it as gone offered Land again for work the workspace held. Only asked of paths the other readings missed, so nearly
// always not at all; kept per generation like the dirty set.
const ignoredOnDisk = (dir: string, paths: readonly string[], git: GitRunner): Promise<ReadonlySet<string>> =>
    readOnFeed(`landed-ignored\u0000${paths.join("\u0000")}`, dir, git, async (): Promise<ReadonlySet<string>> => {
        const found = new Set<string>();
        for (let start = 0; start < paths.length; start += PATHS_PER_CALL) {
            const chunk = paths.slice(start, start + PATHS_PER_CALL);
            const { stdout } = await git(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", ...chunk]);
            for (const path of stdout.split("\0")) {
                if (path !== "") {
                    found.add(path);
                }
            }
        }
        return found;
    });

// `read` asked at most once per repo, however many landings of one pass ask it.
const oncePerRepo = <T>(read: (dir: string) => Promise<T>): ((repo: string, dir: string) => Promise<T>) => {
    const reads = new Map<string, Promise<T>>();
    return (repo, dir) => {
        const held = reads.get(repo) ?? read(dir);
        reads.set(repo, held);
        return held;
    };
};

export const createLandedPresences = (
    worktrees: AgentWorktrees,
    logger: Logger,
    expiry: ExpiryTracker,
    git: GitRunner = defaultGit,
): LandedPresences => {
    const readings = new Map<string, LandedPresence>();
    // Agents read at least once by this process, and who was noted acting on the main tree since the last reading.
    const seen = new Set<string>();
    // Keyed by candidate, so a person discarding all afternoon between two readings is one entry, not a growing list.
    let noted = new Map<string, Remover>();
    // One diff per fixed span, cached; `--no-renames` so a rename's source isn't lost; paths copied out.
    const spans = createPathLists();
    const pathsBetween = async (dir: string, repo: string, key: string, from: string, to: string): Promise<readonly string[]> => {
        const hit = spans.get(key);
        if (hit !== undefined) {
            return hit;
        }
        const { stdout } = await git(dir, ["diff", "--name-only", "--no-renames", "-z", from, to, ...landedFilesIn(repo)]);
        const paths = materializedPaths(stdout);
        spans.set(key, paths);
        return paths;
    };
    // Keyed on tip alone: a rebase already mints a new tip; keying on head too would waste an entry per commit.
    const anchors = new Map<string, string>();
    const anchorFor = async (dir: string, repo: string, tip: string, base: string): Promise<string> => {
        const key = `${repo} ${tip}`;
        const hit = anchors.get(key);
        if (hit !== undefined) {
            return hit;
        }
        const anchor = await checkpointOf(dir, dir, tip, undefined, base, git);
        anchors.set(key, anchor);
        return anchor;
    };

    return {
        metrics: () => ({
            spans: spans.size(),
            anchors: anchors.size,
            readings: readings.size,
            seen: seen.size,
            pathCharacters: spans.weight(),
        }),
        of: (id) => readings.get(id),
        measured: (id) => seen.has(id),
        note: (remover) => {
            noted.set(removerKey(remover), remover);
        },
        forget: (ids) => {
            for (const id of ids) {
                readings.delete(id);
                seen.delete(id);
            }
        },
        refresh: async (entries, active) => {
            // The window closes here: a note arriving while this reads belongs to the next one.
            const sole = soleRemover([...noted.values(), ...(active ?? [])]);
            noted = new Map();
            // The main checkout's uncommitted paths as a landing is counted against them (a staged landed path counts, a
            // rename is both its names). Read once per repo in a pass, and across passes once per generation of the checkout.
            const dirtyIn = oncePerRepo((dir) => uncommittedPaths(dir, git));
            const headOf = oncePerRepo((dir) => feedHeadSha(dir, git));
            // One repo's share of an entry's landing: nothing where it never landed through the one door that records
            // it, both sides free once absorbed, and `unread` when git could not answer this time.
            const tallyRepo = async (
                id: string,
                composed: IsolatedAgent["placement"]["repos"][number],
            ): Promise<{ readonly landed: number; readonly present: number } | `unread`> => {
                const { repo, base, landedTip, landedHead, landedFrom, absorbed } = composed;
                if (landedTip === undefined || landedHead === undefined) {
                    return { landed: 0, present: 0 };
                }
                // Already-absorbed counts on both sides for free: history holds every path (markLandingAbsorbed).
                if (absorbed !== undefined) {
                    // Cached spans are dead weight once absorbed; dropped here since another module wrote the mark.
                    const anchor = landedFrom ?? anchors.get(`${repo} ${landedTip}`);
                    spans.delete(`applied ${repo} ${landedHead} ${landedTip}`);
                    if (anchor !== undefined) {
                        spans.delete(`own ${repo} ${anchor} ${landedTip}`);
                        anchors.delete(`${repo} ${landedTip}`);
                    }
                    return { landed: absorbed, present: absorbed };
                }
                const dir = worktrees.mainDir(repo);
                try {
                    // The tree before HEAD, never the other way round: a commit falling between the two is then in both,
                    // where HEAD first left what it took in neither, and the whole land read as taken out.
                    const uncommitted = await dirtyIn(repo, dir);
                    const head = await headOf(repo, dir);
                    if (head === undefined) {
                        return `unread`;
                    }
                    // Own work narrowed to what the patch carried, same intersection origins.ts uses.
                    const applied = new Set(await pathsBetween(dir, repo, `applied ${repo} ${landedHead} ${landedTip}`, landedHead, landedTip));
                    const anchor = landedFrom ?? (await anchorFor(dir, repo, landedTip, base));
                    const own = await pathsBetween(dir, repo, `own ${repo} ${anchor} ${landedTip}`, anchor, landedTip);
                    const committed = await expiry.committedSince(dir, repo, landedHead, head, applied);
                    // Every-path-committed is the absorbed condition, but the durable mark is written elsewhere.
                    const { count, missing } = tallyLanding(own, applied, committed, uncommitted);
                    const ignored = missing.length === 0 ? 0 : (await ignoredOnDisk(dir, missing, git)).size;
                    return { landed: count, present: count - missing.length + ignored };
                } catch (error) {
                    // Unresolvable shas report nothing; caught so one agent can't sink the whole roster read.
                    logger.debug({ err: error, repo, agent: id }, "landed presence: landing unresolvable");
                    return `unread`;
                }
            };
            let moved = false;
            for (const entry of entries.filter(landedInMainTree)) {
                const undone = undoneReading(entry);
                if (undone !== undefined) {
                    moved ||= readingMoved(readings.get(entry.id), undone);
                    seen.add(entry.id);
                    readings.set(entry.id, undone);
                    continue;
                }
                let landed = 0;
                let present = 0;
                // A repo that could not be read this time: its 0/0 would read as "nothing missing" and wipe who removed
                // the work, which no later reading can recover, so the entry keeps what it read last instead.
                let unread = false;
                for (const composed of mainTreeRepos(entry.placement)) {
                    const share = await tallyRepo(entry.id, composed);
                    if (share === `unread`) {
                        unread = true;
                        continue;
                    }
                    landed += share.landed;
                    present += share.present;
                }
                if (unread) {
                    continue;
                }
                const before = readings.get(entry.id);
                const reading = readingOf(entry, { landed, present }, before, seen.has(entry.id), sole);
                seen.add(entry.id);
                moved ||= readingMoved(before, reading);
                if (reading === undefined) {
                    readings.delete(entry.id);
                    continue;
                }
                readings.set(entry.id, reading);
            }
            return moved;
        },
    };
};
