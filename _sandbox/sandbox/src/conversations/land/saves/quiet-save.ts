import type { Logger } from "pino";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../composition.js";
import { scratchOf, scratchScopeOf } from "../../../git/changes/scratch.js";
import { type GitOperation, operationInProgress } from "../../../git/ops/operation.js";
import { ownEditsSubject } from "../../../git/ops/own-edits-subject.js";
import { commitWorktreeRemainder } from "../../../git/remote/root-repo.js";
import { batchMatters, gitMatters } from "../../../workspace/watch/batch-relevance.js";
import { currentRepos } from "../../../workspace/watch/repo-watch.js";
import { subscribeWorkspaceChanges } from "../../../workspace/watch/workspace-watch.js";
import { liveTurnConversations } from "../../actor/conversation-holdings.js";
import { isIsolated } from "../../registry/agents-store.js";
import { committableDirt, dirtyFiles, editedPathOf } from "./main-tree-dirt.js";
import { folderSubject, pendingClaims, projectFolders, versionRuleOf, versionSettling } from "../version-landed.js";

// THE OWNER'S OWN EDITS, SAVED AFTER A QUIET MOMENT. A hands-off sandbox's person never commits, and their edits (typed
// in the editor, uploaded, synced from their desktop, written in a terminal) used to reach history only when the next
// isolated turn started (versionMainTree's "Your edits"): a sandbox nobody sent a message to kept them uncommitted, so
// never backed up, for as long as it stayed quiet. Now every write the workspace watcher hears opens a quiet window, and
// once the main tree has had no write for QUIET_SAVE_MS the repos those writes fell in are committed, each under a subject
// naming what changed. The back-up engine pushes the commit by itself (git/remote/), so this only commits.
//
// Nothing is committed while a main-tree turn runs (its files move under it; its own end commits its work,
// main-turn-version.ts), in a repo halted in a merge, rebase or pick (a whole-index commit would conclude it), or in a
// repo a land's version commit is still owed in (it waits, so the land keeps its drafted subject). Each of those is
// tried again: after the turn settles, at the next quiet moment, once the land's commit is made.

export const QUIET_SAVE_MS = 90_000;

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
    // Writes the watcher heard; none named means anywhere. Opens the quiet window again.
    readonly changed: (paths?: readonly string[]) => void;
    // A turn settled: a save it held off is owed a quiet window of its own.
    readonly turnSettled: () => void;
    // The quiet moment's work, now; what the timer runs.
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

// What the next quiet moment owes: the paths written since the last one, every repo, and repos held back from it.
const owedWork = () => {
    const named = new Set<string>();
    const repos = new Set<string>();
    let everything = false;
    return {
        written: (paths: readonly string[] | undefined): void => {
            if (paths === undefined || paths.length === 0 || named.size + paths.length > NAMED_PATHS_MAX) {
                everything = true;
                named.clear();
            } else if (!everything) {
                for (const path of paths) {
                    named.add(path);
                }
            }
        },
        held: (held: readonly string[]): void => {
            for (const repo of held) {
                repos.add(repo);
            }
        },
        forget: (): void => {
            named.clear();
            repos.clear();
            everything = false;
        },
        // The repos owed, by the repos the main tree holds now; what is taken is owed no longer.
        take: (known: readonly string[]): string[] => {
            const taken = everything ? ["root", ...known] : [...repos, ...[...named].map((path) => repoOfPath(path, known))];
            named.clear();
            repos.clear();
            everything = false;
            return [...new Set(taken)];
        },
    };
};

// Each owed repo saved in turn, stopping where a main-tree turn began: answers what was saved, what was held, and the
// repos a turn left unsaved.
const saveEach = async (
    deps: QuietSaveDeps,
    repos: readonly string[],
    heldUntil: (settled: Promise<void>) => void,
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
            heldUntil(result.settled);
        }
    }
    return { saved, held, interrupted: [] };
};

export const createQuietSave = (deps: QuietSaveDeps, quietMs: number = QUIET_SAVE_MS): QuietSave => {
    const owed = owedWork();
    let awaitingTurn = false;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let running: Promise<unknown> = Promise.resolve();

    const arm = (): void => {
        if (stopped) {
            return;
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
            timer = undefined;
            save().catch((error: Error) => deps.logger.warn({ err: error }, "quiet save: saving the owner's edits failed"));
        }, quietMs);
        timer.unref();
    };

    const saveOnce = async (): Promise<QuietSaveOutcome> => {
        const refused = quietSaveRefusal(await deps.settings());
        if (refused !== undefined) {
            owed.forget();
            return { skipped: refused, ...NOTHING_SAVED };
        }
        if (deps.mainTreeTurnRunning()) {
            awaitingTurn = true;
            return { skipped: "turn-running", ...NOTHING_SAVED };
        }
        const { saved, held, interrupted } = await saveEach(deps, owed.take(await deps.repos()), (settled) => void settled.then(arm));
        owed.held([...held.map((entry) => entry.repo), ...interrupted]);
        if (saved.length > 0) {
            deps.logger.info({ repos: saved }, "quiet save: the owner's edits saved");
        }
        if (interrupted.length > 0) {
            awaitingTurn = true;
            return { skipped: "turn-running", saved, held };
        }
        return { saved, held };
    };

    // One at a time: a window that closes while the last one's commits run waits for them.
    const save = (): Promise<QuietSaveOutcome> => {
        const next = running.then(saveOnce, saveOnce);
        // allow(silent-catch): only the chain's order is kept here; whoever asked for this save hears its failure.
        running = next.catch(() => undefined);
        return next;
    };

    return {
        changed: (paths) => {
            owed.written(paths);
            arm();
        },
        turnSettled: () => {
            if (awaitingTurn) {
                awaitingTurn = false;
                arm();
            }
        },
        save,
        stop: () => {
            stopped = true;
            clearTimeout(timer);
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

// The subject a repo's save goes under, read off what it is about to commit: its dirty files but scratch and the paths
// left for a land's commit.
const editsSubjectOf = async (repo: string, dir: string, workspaceRoot: string, leave: readonly string[]): Promise<string> => {
    const scratch = await scratchOf(dir, await scratchScopeOf(repo, workspaceRoot, dir));
    return ownEditsSubject(committableDirt(await dirtyFiles(dir), scratch, leave).map(editedPathOf));
};

// One repo's save in the main tree, under its lock so a land or a turn's opening queues behind it. A project folder
// keeps its own subject; the paths a land still owes its version commit stay out, as they do at a turn's start.
export const saveOwnEdits = async (services: Services, repo: string): Promise<RepoSaved> => {
    const settled = versionSettling(services, [repo]);
    if (settled !== undefined) {
        return { kind: "land-pending", settled };
    }
    const dir = services.agentWorktrees.mainDir(repo);
    const workspaceRoot = services.agentWorktrees.mainDir("root");
    try {
        return await services.agentWorktrees.withRepoLock(repo, async (): Promise<RepoSaved> => {
            const operation = await operationInProgress(dir);
            if (operation !== undefined) {
                return { kind: "operation-open", operation };
            }
            const leave = (await pendingClaims(services, [repo])).get(repo) ?? [];
            const folder = (await projectFolders(services, [repo])).length > 0;
            const subject = folder ? folderSubject(repo) : await editsSubjectOf(repo, dir, workspaceRoot, leave);
            const did = await commitWorktreeRemainder(repo, dir, subject, workspaceRoot, undefined, leave);
            return { kind: did ? "saved" : "clean" };
        });
    } catch (error) {
        services.logger.warn({ err: error, repo }, "quiet save: committing the owner's edits failed");
        return { kind: "failed" };
    }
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
