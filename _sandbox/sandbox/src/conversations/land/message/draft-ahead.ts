import { createHash } from "node:crypto";
import { defaultGit } from "@intentic/base/git";
import { errorMessage } from "@intentic/base/errors";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import type { Services } from "../../../composition.js";
import type { RoleModelAttempt } from "../../../agent/models/role-model.js";
import { branchSha } from "../../../git/agent-refs.js";
import { contractShrinkBetween } from "../../../git/changes/contract-shrink.js";
import { materializedPaths } from "../../../git/changes/changes-porcelain.js";
import type { PatchBlock, RepoDiff } from "../../../git/ops/commit-message.js";
import { type IsolatedAgent, isIsolated, type PersistedAgent, type RepoRecord } from "../../registry/agents-store.js";
import { anchorOf } from "../agent-changes.js";
import { landTargetOf } from "../land-target.js";
import { askLandingMessage, type DraftedMessage, type MessageSource, wantsNoteFor } from "./landing-message.js";
import { derivedChanges, UNDERIVED } from "../rederive.js";

// A LAND'S COMMIT MESSAGE, WRITTEN WHILE THE WORK WAITS. A model takes about five seconds over it, and asked at the land
// those seconds fell between the owner's Land and their Commit, every time (2026-12-22: half of what a commit pressed
// right after a land waited for). A turn that ends with its work held on its branch has the change the message is about:
// it is asked for then, and the land takes the answer, or joins the ask still under way.
//
// Taken only where the land put in the tree the very change the message was written from, read again off the branch as it
// landed: the same lines in the same files (a rebase since moves line numbers and commits, not those), and nothing in the
// tree claimed for the conversation besides them but the files the repository derives. Anything else is written anew at the
// land, as every message was. Memory only, one per conversation: a restart costs the head start.

interface AheadDraft {
    // What the message was written from (keyOf).
    readonly key: string;
    readonly message: Promise<DraftedMessage>;
    readonly stop: AbortController;
    readonly progress: Progress;
}

// How far an ask has got, and who hears each further step once a land joined it.
interface Progress {
    attempts: readonly RoleModelAttempt[];
    watch?: (attempts: readonly RoleModelAttempt[]) => void;
}

// A conversation's message, by its id, oldest first. Most conversations are landed or dropped long before this many more
// have ended a turn.
const MOST_AHEAD = 64;
const ahead = new Map<string, AheadDraft>();

const letGo = (id: string): void => {
    ahead.get(id)?.stop.abort();
    ahead.delete(id);
};

/** What a branch changes in the repos it spans, as its commit message reads it. */
interface BranchChange extends MessageSource {
    readonly key: string;
    readonly paths: ReadonlyMap<string, readonly string[]>;
}

// One file's change without where it sits: hunk positions move with every commit under them, and the blob names with
// them. A binary file's names are all git shows of it, so they stay.
const placeless = ({ path, text }: PatchBlock): string => {
    const binary = /^Binary files /mu.test(text);
    const lines = text.split("\n").flatMap((line) => {
        if (line.startsWith("@@ ")) {
            return ["@@"];
        }
        return !binary && /^index [0-9a-f]+\.\.[0-9a-f]+/u.test(line) ? [] : [line];
    });
    return `${path}\n${lines.join("\n").trimEnd()}`;
};

const keyOf = (diffs: readonly RepoDiff[], paths: ReadonlyMap<string, readonly string[]>, wantsNote: boolean): string => {
    const hash = createHash("sha256");
    for (const { repo, blocks } of diffs) {
        hash.update(JSON.stringify([repo, [...(paths.get(repo) ?? [])].sort(), blocks.map(placeless).sort()]));
    }
    return hash.update(String(wantsNote)).digest("hex");
};

// The branch's whole change in each repo it wrote in, up to the tip `tipOf` names there; undefined when there is none, or
// where git could not show it. The same span the review and the attribution measure (origins.ts), without the files the
// repository derives, which no land carries.
const branchChange = async (
    services: Services,
    entry: IsolatedAgent,
    tipOf: (composed: RepoRecord, main: string) => Promise<string | undefined>,
): Promise<BranchChange | undefined> => {
    const spans = await Promise.all(
        entry.placement.repos.map(async (composed) => {
            const main = services.agentWorktrees.mainDir(composed.repo);
            const tip = await tipOf(composed, main);
            const from = tip === undefined ? undefined : await anchorOf(entry.placement, main, main, tip, undefined, composed.base);
            if (tip === undefined || from === undefined || from === tip) {
                return [];
            }
            const paths = materializedPaths((await defaultGit(main, ["diff", "--name-only", "--no-renames", "-z", from, tip, ...UNDERIVED])).stdout);
            return paths.length === 0 ? [] : [{ repo: composed.repo, main, from, tip, paths }];
        }),
    );
    const written = spans.flat();
    if (written.length === 0) {
        return undefined;
    }
    const [diffs, removed, wantsNote] = await Promise.all([
        Promise.all(written.map(({ repo, main, from, tip, paths }) => services.git.collectRepoDiff(repo, main, { between: [from, tip], paths }))),
        Promise.all(written.map(({ main, from, tip }) => contractShrinkBetween(main, from, tip))),
        wantsNoteFor(services, written.map(({ repo }) => repo)),
    ]);
    // A patch git could not show (past the runner's ceiling) reads as none, which says nothing of what changed.
    if (diffs.some((diff) => diff.blocks.length === 0)) {
        return undefined;
    }
    const paths = new Map(written.map((span) => [span.repo, span.paths]));
    return { diffs, removed: removed.flat(), wantsNote, paths, key: keyOf(diffs, paths, wantsNote) };
};

// Which tips a conversation's repos last landed at.
const landedAt = (entry: PersistedAgent | undefined): string =>
    entry === undefined || !isIsolated(entry) ? "" : entry.placement.repos.map(({ repo, landedTip }) => `${repo}@${landedTip ?? "-"}`).join(" ");

const branchTipIn = (entry: IsolatedAgent) => (_composed: RepoRecord, main: string): Promise<string | undefined> => branchSha(main, entry.placement.branch, defaultGit);

/** Starts the message for work a turn left on its branch, unless one is already written or being written for that very
 *  change. Never throws: a land with nothing ahead of it asks for itself. */
export const draftAhead = async (services: Services, id: string): Promise<void> => {
    try {
        const entry = services.agents.entry(id);
        if (entry === undefined || !isIsolated(entry) || !(await services.turnEngine.roleModelIsSet(services, `commit-message`))) {
            return;
        }
        // A child's work goes into its parent's checkout, whose own land is what a commit message describes.
        if ((await landTargetOf(services, entry)).kind !== "main") {
            return;
        }
        const change = await branchChange(services, entry, branchTipIn(entry));
        if (change === undefined || ahead.get(id)?.key === change.key) {
            return;
        }
        // Landed while git was read: that land has asked for its message already.
        if (landedAt(services.agents.entry(id)) !== landedAt(entry)) {
            return;
        }
        letGo(id);
        const stop = new AbortController();
        const progress: Progress = { attempts: [] };
        const onProgress = (attempts: readonly RoleModelAttempt[]): void => {
            progress.attempts = attempts;
            progress.watch?.(attempts);
        };
        const draft: AheadDraft = { key: change.key, stop, progress, message: askLandingMessage(services, id, change, { ahead: true, signal: stop.signal, onProgress }) };
        ahead.set(id, draft);
        for (const [oldest] of ahead) {
            if (ahead.size <= MOST_AHEAD) {
                break;
            }
            letGo(oldest);
        }
        await draft.message.catch((error: unknown) => {
            // One that failed is nothing a land could take; the land's own ask reports its own failure.
            if (ahead.get(id) === draft) {
                ahead.delete(id);
            }
            services.logger.debug({ agent: id, reason: errorMessage(error) }, "landing message: not written ahead of the land");
        });
    } catch (error) {
        services.logger.debug({ err: error, agent: id }, "landing message: the held change could not be read ahead of the land");
    }
};

/** A turn that ended with its work held on its branch has its message written ahead. */
export const draftHeldWork = (services: Services) => (event: WorkspaceEvent): Promise<void> | undefined =>
    event.event === "turn.settled" && event.outcome === "ready" ? draftAhead(services, event.agentId) : undefined;

/** One repo's paths the main tree holds as the conversation's landed work. */
export interface Claim {
    readonly repo: string;
    readonly paths: readonly string[];
}

// Whether what the tree holds as the conversation's is that change, whole, and beside it only files the repository derives.
const claimsExactly = async (services: Services, claims: readonly Claim[], change: BranchChange): Promise<boolean> => {
    const claimed = new Map(claims.map(({ repo, paths }) => [repo, new Set(paths)]));
    for (const [repo, paths] of change.paths) {
        if (!paths.every((path) => claimed.get(repo)?.has(path) === true)) {
            return false;
        }
    }
    for (const { repo, paths } of claims) {
        const own = new Set(change.paths.get(repo));
        const beside = paths.filter((path) => !own.has(path));
        if (beside.length > 0) {
            const derived = new Set(await derivedChanges(services.agentWorktrees.mainDir(repo), defaultGit));
            if (!beside.every((path) => derived.has(path))) {
                return false;
            }
        }
    }
    return true;
};

export interface TakenDraft extends MessageSource {
    readonly message: Promise<DraftedMessage>;
}

/** The message written ahead for exactly what just landed, its ask maybe still under way; undefined for none. Whatever
 *  was written ahead is given up here: a land's message is on its card from now on. */
export const takeDraftAhead = async (
    services: Services,
    entry: IsolatedAgent,
    claims: readonly Claim[],
    onProgress: (attempts: readonly RoleModelAttempt[]) => void,
): Promise<TakenDraft | undefined> => {
    const draft = ahead.get(entry.id);
    if (draft === undefined) {
        return undefined;
    }
    ahead.delete(entry.id);
    // allow(silent-catch): a change that cannot be read again is not known to be the one described, so it is written anew.
    const change = await branchChange(services, entry, async ({ landedTip }) => landedTip).catch(() => undefined);
    if (change === undefined || change.key !== draft.key || !(await claimsExactly(services, claims, change))) {
        draft.stop.abort();
        return undefined;
    }
    onProgress(draft.progress.attempts);
    draft.progress.watch = onProgress;
    return { ...change, message: draft.message };
};
