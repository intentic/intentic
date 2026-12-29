import type { Logger } from "pino";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../composition.js";
import { type GitOperation, operationInProgress } from "../../../git/ops/operation.js";
import { batchMatters, gitMatters } from "../../../workspace/watch/batch-relevance.js";
import { currentRepos } from "../../../workspace/watch/repo-watch.js";
import { subscribeWorkspaceChanges } from "../../../workspace/watch/workspace-watch.js";
import { liveTurnConversations } from "../../actor/conversation-holdings.js";
import { isIsolated } from "../../registry/agents-store.js";
import { commitOwnRemainder, pendingClaims, projectFolders, versionRuleOf, versionSettling } from "../version-landed.js";

// THE OWNER'S OWN EDITS, SAVED AFTER A QUIET MOMENT. A hands-off sandbox's person never commits, and their edits (typed
// in the editor, uploaded, synced from their desktop, written in a terminal) used to reach history only when the next
// isolated turn started (versionMainTree): a sandbox nobody sent a message to kept them uncommitted, so never backed up,
// for as long as it stayed quiet. Now every write the workspace watcher hears opens its repo's quiet window, and once
// that repo has had no write for QUIET_SAVE_MS it is committed, under a subject naming what changed. The back-up engine
// pushes the commit by itself (git/remote/), so this only commits.
//
// A repo that never goes quiet is saved LONGEST_WAIT_MS after its first unsaved write all the same (2026-12-25). The
// watcher hears what git ignores too, and there was one window for the whole tree: a build writing its objects into one
// checkout held back every repo's save, and in this workspace none had been made by a quiet moment in two days.
//
// Nothing is committed while a main-tree turn runs (its files move under it; its own end commits its work,
// main-turn-version.ts), in a repo halted in a merge, rebase or pick (a whole-index commit would conclude it), or in a
// repo a land's version commit is still owed in (it waits, so the land keeps its drafted subject). Each of those is
// tried again: after the turn settles, at the next quiet moment, once the land's commit is made. A land refused on such
// edits saves them at once (savedForLand).

export const QUIET_SAVE_MS = 90_000;
export const LONGEST_WAIT_MS = 5 * 60_000;

// Past this many distinct paths in one window, every repo is looked at rather than the ones they fall in.
const NAMED_PATHS_MAX = 2_000;

// Why a quiet moment saved nothing at all.
export type QuietSaveSkip = "hands-on" | "rule-off" | "turn-running";

// One repo's save: committed, nothing to commit, refused (logged where it failed), or held for one of the reasons above.
export type RepoSaved =
    | { readonly kind: "saved" | "clean" | "failed" }
    | { readonly kind: "operation-open"; readonly operation: GitOperation }
    | { readonly kind: "land-pending"; readonly settled: Promise<void> };

export interface QuietSaveOutcome {
    readonly skipped?: QuietSaveSkip;
    readonly saved: readonly string[];
    readonly held: readonly { readonly repo: string; readonly reason: "operation-open" | "land-pending" }[];
}

export interface QuietSaveDeps {
    readonly settings: () => Promise<Pick<SandboxSettings, "mode" | "rules">>;
    readonly mainTreeTurnRunning: () => boolean;
    // Every repo in the main tree but the workspace's own (`root`), by its folder.
    readonly repos: () => Promise<readonly string[]>;
    readonly saveRepo: (repo: string) => Promise<RepoSaved>;
    readonly logger: Pick<Logger, "info" | "warn" | "debug">;
}

export interface QuietSave {
    // Writes the watcher heard; none named means anywhere. Opens the quiet window of the repos they fell in again.
    readonly changed: (paths?: readonly string[]) => void;
    // A turn settled: a save it held off is owed a quiet window of its own.
    readonly turnSettled: () => void;
    // Everything owed saved now, whatever is left of its window.
    readonly save: () => Promise<QuietSaveOutcome>;
    readonly stop: () => void;
}

// Whether the owner's edits are saved by themselves at all: only hands-off, and only while its version rule stands (an
// organisation's pin may still switch it off).
export const quietSaveRefusal = (settings: Pick<SandboxSettings, "mode" | "rules">): "hands-on" | "rule-off" | undefined => {
    if (settings.mode !== "hands-off") {
        return "hands-on";
    }
    return versionRuleOf(settings.rules) === undefined ? "rule-off" : undefined;
};

// The repo a workspace-relative path is in: the deepest one holding it, else the workspace's own.
export const repoOfPath = (path: string, repos: readonly string[]): string => {
    let found = "root";
    for (const repo of repos) {
        if ((path === repo || path.startsWith(`${repo}/`)) && (found === "root" || repo.length > found.length)) {
            found = repo;
        }
    }
    return found;
};

const NOTHING_SAVED = { saved: [], held: [] } as const;

// When something still owed was first and last written.
interface Span {
    readonly first: number;
    readonly last: number;
}

const joined = (span: Span | undefined, other: Span): Span =>
    span === undefined ? other : { first: Math.min(span.first, other.first), last: Math.max(span.last, other.last) };

const dueAt = (span: Span): number => Math.min(span.last + QUIET_SAVE_MS, span.first + LONGEST_WAIT_MS);

// What is owed a save, and since when. Writes are kept by path, since telling whose they are takes the repos the tree
// holds, which is a walk of it: done when a save is due rather than at every batch the watcher hears.
const owedWork = () => {
    const named = new Map<string, Span>();
    const repos = new Map<string, Span>();
    let anywhere: Span | undefined;
    const attribute = (known: readonly string[]): void => {
        if (anywhere !== undefined) {
            for (const repo of ["root", ...known]) {
                repos.set(repo, joined(repos.get(repo), anywhere));
            }
            anywhere = undefined;
        }
        for (const [path, span] of named) {
            const repo = repoOfPath(path, known);
            repos.set(repo, joined(repos.get(repo), span));
        }
        named.clear();
    };
    return {
        written: (paths: readonly string[] | undefined, at: number): void => {
            const now = { first: at, last: at };
            if (paths === undefined || paths.length === 0 || named.size + paths.length > NAMED_PATHS_MAX) {
                anywhere = [...named.values()].reduce(joined, joined(anywhere, now));
                named.clear();
                return;
            }
            for (const path of paths) {
                named.set(path, joined(named.get(path), now));
            }
        },
        // Repos owed a save whose window starts at `at`, whatever they had waited before.
        waitFrom: (held: readonly string[], at: number): void => {
            for (const repo of held) {
                repos.set(repo, { first: at, last: at });
            }
        },
        // Everything owed waits a window of its own from `at`.
        restart: (at: number): void => {
            const now = { first: at, last: at };
            for (const spans of [named, repos]) {
                for (const key of spans.keys()) {
                    spans.set(key, now);
                }
            }
            anywhere &&= now;
        },
        forget: (): void => {
            named.clear();
            repos.clear();
            anywhere = undefined;
        },
        // The repos owed that `ripe` takes, by the repos the main tree holds now; what is taken is owed no longer.
        take: (known: readonly string[], ripe: (span: Span) => boolean): string[] => {
            attribute(known);
            const taken = [...repos].flatMap(([repo, span]) => (ripe(span) ? [repo] : []));
            for (const repo of taken) {
                repos.delete(repo);
            }
            return taken;
        },
        // When the first of the repos left unripe is due.
        nextDue: (): number | undefined => (repos.size === 0 ? undefined : Math.min(...[...repos.values()].map(dueAt))),
    };
};

// Each owed repo saved in turn, stopping where a main-tree turn began: answers what was saved, what was held, and the
// repos a turn left unsaved.
const saveEach = async (
    deps: QuietSaveDeps,
    repos: readonly string[],
    heldUntil: (repo: string, settled: Promise<void>) => void,
): Promise<QuietSaveOutcome & { readonly interrupted: readonly string[] }> => {
    const saved: string[] = [];
    const held: QuietSaveOutcome["held"][number][] = [];
    for (const [index, repo] of repos.entries()) {
        if (deps.mainTreeTurnRunning()) {
            return { saved, held, interrupted: repos.slice(index) };
        }
        const result = await deps.saveRepo(repo);
        if (result.kind === "saved") {
            saved.push(repo);
        } else if (result.kind === "operation-open" || result.kind === "land-pending") {
            held.push({ repo, reason: result.kind });
        }
        if (result.kind === "land-pending") {
            heldUntil(repo, result.settled);
        }
    }
    return { saved, held, interrupted: [] };
};

export const createQuietSave = (deps: QuietSaveDeps): QuietSave => {
    const owed = owedWork();
    let awaitingTurn = false;
    let timer: { readonly at: number; readonly handle: NodeJS.Timeout } | undefined;
    let stopped = false;
    let running: Promise<unknown> = Promise.resolve();

    // Looks again at `at`, unless it looks sooner already: a write only ever moves a repo's save later, so the look that
    // finds nothing due yet asks for the next one.
    const lookAt = (at: number): void => {
        if (stopped || (timer !== undefined && timer.at <= at)) {
            return;
        }
        clearTimeout(timer?.handle);
        const handle = setTimeout(() => {
            timer = undefined;
            queued((span) => dueAt(span) <= Date.now()).catch((error: Error) => deps.logger.warn({ err: error }, "quiet save: saving the owner's edits failed"));
        }, Math.max(0, at - Date.now()));
        handle.unref();
        timer = { at, handle };
    };

    const waitAgain = (repos: readonly string[]): void => {
        const now = Date.now();
        owed.waitFrom(repos, now);
        lookAt(now + QUIET_SAVE_MS);
    };

    const saveOnce = async (ripe: (span: Span) => boolean): Promise<QuietSaveOutcome> => {
        const refused = quietSaveRefusal(await deps.settings());
        if (refused !== undefined) {
            owed.forget();
            return { skipped: refused, ...NOTHING_SAVED };
        }
        if (deps.mainTreeTurnRunning()) {
            awaitingTurn = true;
            return { skipped: "turn-running", ...NOTHING_SAVED };
        }
        const { saved, held, interrupted } = await saveEach(deps, owed.take(await deps.repos(), ripe), (repo, settled) => void settled.then(() => waitAgain([repo])));
        if (saved.length > 0) {
            deps.logger.info({ repos: saved }, "quiet save: the owner's edits saved");
        }
        // One a land still owes its commit in is looked at again once that is made (above).
        const again = [...held.flatMap(({ repo, reason }) => (reason === "operation-open" ? [repo] : [])), ...interrupted];
        if (again.length > 0) {
            waitAgain(again);
        }
        const next = owed.nextDue();
        if (next !== undefined) {
            lookAt(next);
        }
        if (interrupted.length > 0) {
            awaitingTurn = true;
            return { skipped: "turn-running", saved, held };
        }
        return { saved, held };
    };

    // One at a time: a look that comes due while the last one's commits run waits for them.
    const queued = (ripe: (span: Span) => boolean): Promise<QuietSaveOutcome> => {
        const next = running.then(
            () => saveOnce(ripe),
            () => saveOnce(ripe),
        );
        // only the chain's order is kept here; whoever asked for this save hears its failure.
        running = next.catch(() => undefined);
        return next;
    };

    return {
        changed: (paths) => {
            const now = Date.now();
            owed.written(paths, now);
            lookAt(now + QUIET_SAVE_MS);
        },
        turnSettled: () => {
            if (awaitingTurn) {
                awaitingTurn = false;
                const now = Date.now();
                owed.restart(now);
                lookAt(now + QUIET_SAVE_MS);
            }
        },
        save: () => queued(() => true),
        stop: () => {
            stopped = true;
            clearTimeout(timer?.handle);
        },
    };
};

// A main-tree turn running: a conversation whose turn is live and that has no checkout of its own. One the registry
// does not know is counted, so a turn whose placement cannot be read never has its files committed under it.
const mainTreeTurnRunning = (services: Pick<Services, "conversations" | "agents">): boolean =>
    liveTurnConversations(services.conversations).some(({ conversationId }) => {
        const entry = services.agents.entry(conversationId);
        return entry === undefined || !isIsolated(entry);
    });

type SaveDeps = Pick<Services, "agents" | "agentWorktrees" | "agentOrigins" | "logger">;

// One repo's save in the main tree, under its lock so a land or a turn's opening queues behind it. A project folder
// keeps its own subject; the paths a land still owes its version commit stay out, as they do at a turn's start.
export const saveOwnEdits = async (services: SaveDeps, repo: string): Promise<RepoSaved> => {
    const settled = versionSettling(services, [repo]);
    if (settled !== undefined) {
        return { kind: "land-pending", settled };
    }
    const dir = services.agentWorktrees.mainDir(repo);
    try {
        return await services.agentWorktrees.withRepoLock(repo, async (): Promise<RepoSaved> => {
            const operation = await operationInProgress(dir);
            if (operation !== undefined) {
                return { kind: "operation-open", operation };
            }
            const leave = (await pendingClaims(services, [repo])).get(repo) ?? [];
            const folder = (await projectFolders(services, [repo])).length > 0;
            return { kind: (await commitOwnRemainder(services, repo, folder, leave)) ? "saved" : "clean" };
        });
    } catch (error) {
        services.logger.warn({ err: error, repo }, "quiet save: committing the owner's edits failed");
        return { kind: "failed" };
    }
};

export type SaveForLandDeps = SaveDeps & Pick<Services, "conversations" | "sandboxSettings" | "runnerParent">;

/**
 * The edits a land was refused on in these repos, saved now rather than at the quiet moment they waited for, as a turn's
 * start saves them: once committed they are history the land can merge with, or clash with as its conversation's to
 * settle. Until 2026-12-29 the refusal went to the card instead, asking a person who never commits to clear edits the
 * sandbox was about to save. Answers whether every one is out of the land's way; false where this sandbox leaves its
 * owner's edits to them, or could not save them now.
 */
export const savedForLand = async (services: SaveForLandDeps, repos: readonly string[]): Promise<boolean> => {
    // A runner's main tree is a copy of its parent's, which saves its own.
    if (services.runnerParent.current !== undefined || quietSaveRefusal(await services.sandboxSettings.get()) !== undefined || mainTreeTurnRunning(services)) {
        return false;
    }
    const saves = await Promise.all(repos.map((repo) => saveOwnEdits(services, repo)));
    return saves.every(({ kind }) => kind === "saved" || kind === "clean" || kind === "land-pending");
};

// The saver over the daemon's own services: every write the watcher hears that git could see, and every settled turn.
// Container daemon only, which owns the main tree. Opens one window at once, so edits made while the daemon was down are
// saved too. Answers the stop.
export const startQuietSave = (services: Services): (() => void) => {
    const saver = createQuietSave({
        settings: () => services.sandboxSettings.get(),
        mainTreeTurnRunning: () => mainTreeTurnRunning(services),
        repos: () => currentRepos(services.workspace.root),
        saveRepo: (repo) => saveOwnEdits(services, repo),
        logger: services.logger,
    });
    const stops = [
        subscribeWorkspaceChanges((paths) => {
            if (batchMatters(paths, gitMatters)) {
                saver.changed(paths.filter(gitMatters));
            }
        }),
        services.events.subscribe("run.settled", () => saver.turnSettled()),
    ];
    saver.changed();
    return () => {
        saver.stop();
        for (const stop of stops) {
            stop();
        }
    };
};
