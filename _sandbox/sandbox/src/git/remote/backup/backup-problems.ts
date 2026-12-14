import type { Logger } from "pino";
import type { BackupProblem } from "@intentic/sandbox-contract/schemas/git/backup";
import { retriesByItself } from "@intentic/sandbox-contract/schemas/git/backup-problem";
import { opt } from "../../../opt.js";

// The problem each repository of the main tree is in, if any (backup-status.ts), and the people and agents told of it.
// The same problem met again (its kind and its words) keeps its `since` and whatever hand-over it had; another one
// replaces it and is told as new. Nothing is stored: a restart meets a problem again and tells it again, and the
// hand-over remembers by itself which problems it already gave an agent (conversations/land/settle/backup-handovers.ts).

// Where a problem was met, which decides what clears it (backup-engine.ts reconcile, backup-feeds.ts).
export type ProblemSource =
    // A push run that settled refused.
    | "push"
    // A gate that held a send (backup-send.ts).
    | "gate"
    // Following the remote met a clash.
    | "follow"
    // Following the remote could not fetch: only `auth`, and only while no push has said otherwise.
    | "fetch"
    // Hands-off with nothing it can send: a detached HEAD.
    | "position";

export interface Standing {
    readonly problem: BackupProblem;
    readonly source: ProblemSource;
    // HEAD and the settings when it was met: either moving is "something changed" (backup-schedule.ts).
    readonly head?: string | undefined;
    readonly settings: string;
}

/** A problem as whoever met it says it, before the engine stamps its times and hand-over. */
export type MetProblem = Omit<BackupProblem, "since" | "at" | "fixing" | "handedOver">;

/** A NEW problem met on a repository, as `onProblem` hears it. */
export interface BackupProblemEvent {
    readonly repo: string;
    readonly problem: BackupProblem;
    // Whether the engine tries again by itself (schemas/git/backup-problem.ts retriesByItself): a listener handing problems to
    // an agent may let these run their backoff first.
    readonly retries: boolean;
}

/** What meeting a problem makes of the one standing, and whether it is a new one. */
interface NextProblem {
    readonly problem: BackupProblem;
    readonly fresh: boolean;
}

/** The problem `met` makes of the one standing: the same one keeps its `since` and its hand-over. */
const nextProblem = (current: BackupProblem | undefined, met: MetProblem, now: number): NextProblem => {
    const same = current !== undefined && current.kind === met.kind && current.reason === met.reason;
    return {
        problem: {
            ...met,
            since: same ? current.since : now,
            at: now,
            ...opt("fixing", same ? current.fixing : undefined),
            ...opt("handedOver", same ? current.handedOver : undefined),
        },
        fresh: !same,
    };
};

export interface ProblemBook {
    readonly standing: (repo: string) => Standing | undefined;
    // Answers whether the problem is new.
    readonly meet: (repo: string, met: MetProblem, source: ProblemSource, head: string | undefined, settings: string) => boolean;
    // The standing problem gone, when it came from one of `sources` (any, absent).
    readonly clear: (repo: string, sources?: readonly ProblemSource[]) => void;
    readonly markFixing: (repo: string, conversation: string) => boolean;
    readonly unmarkFixing: (repo: string) => void;
    // The one hand-over already spent on the standing problem, with nobody working on it now.
    readonly markHandedOver: (repo: string) => boolean;
    readonly onProblem: (listener: (event: BackupProblemEvent) => void) => () => void;
    // Told the repository whose standing problem is over, whatever cleared it.
    readonly onCleared: (listener: (repo: string) => void) => () => void;
}

export interface ProblemBookDeps {
    readonly logger: Logger;
    // Tells the editors the status moved.
    readonly publish: () => void;
    readonly now: () => number;
}

const tell = (listeners: ReadonlySet<(event: BackupProblemEvent) => void>, event: BackupProblemEvent, logger: Logger): void => {
    for (const listener of listeners) {
        try {
            listener(event);
        } catch (error) {
            logger.warn({ err: error, repo: event.repo }, "backup: a problem listener failed");
        }
    }
};

// `deps.logger` is read per use, never here: the daemon's is a getter onto services finished after this is built.
export const createProblemBook = (deps: ProblemBookDeps): ProblemBook => {
    const { publish, now } = deps;
    const held = new Map<string, Standing>();
    const listeners = new Set<(event: BackupProblemEvent) => void>();
    const clearListeners = new Set<(repo: string) => void>();
    const replace = (repo: string, standing: Standing): void => {
        held.set(repo, standing);
        publish();
    };
    return {
        standing: (repo) => held.get(repo),
        meet: (repo, met, source, head, settings) => {
            const { problem, fresh } = nextProblem(held.get(repo)?.problem, met, now());
            replace(repo, { problem, source, head, settings });
            if (fresh) {
                deps.logger.info({ repo, kind: problem.kind, reason: problem.reason, source }, "backup: a problem stops it");
                tell(listeners, { repo, problem, retries: retriesByItself(problem.kind) }, deps.logger);
            }
            return fresh;
        },
        clear: (repo, sources) => {
            const standing = held.get(repo);
            if (standing !== undefined && (sources === undefined || sources.includes(standing.source))) {
                deps.logger.info({ repo, kind: standing.problem.kind }, "backup: the problem is over");
                held.delete(repo);
                publish();
                for (const listener of clearListeners) {
                    try {
                        listener(repo);
                    } catch (error) {
                        deps.logger.warn({ err: error, repo }, "backup: a clear listener failed");
                    }
                }
            }
        },
        markFixing: (repo, conversation) => {
            const standing = held.get(repo);
            if (standing === undefined) {
                return false;
            }
            replace(repo, { ...standing, problem: { ...standing.problem, fixing: { conversation, at: now() }, handedOver: true } });
            return true;
        },
        unmarkFixing: (repo) => {
            const standing = held.get(repo);
            if (standing?.problem.fixing !== undefined) {
                const { fixing: _over, ...problem } = standing.problem;
                replace(repo, { ...standing, problem });
            }
        },
        markHandedOver: (repo) => {
            const standing = held.get(repo);
            if (standing === undefined) {
                return false;
            }
            if (standing.problem.handedOver !== true || standing.problem.fixing !== undefined) {
                const { fixing: _over, ...problem } = standing.problem;
                replace(repo, { ...standing, problem: { ...problem, handedOver: true } });
            }
            return true;
        },
        onProblem: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        onCleared: (listener) => {
            clearListeners.add(listener);
            return () => {
                clearListeners.delete(listener);
            };
        },
    };
};
