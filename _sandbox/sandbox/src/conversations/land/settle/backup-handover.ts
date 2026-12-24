import type { BackupProblem } from "@intentic/sandbox-contract/schemas/git/backup";
import { backupFixBrief, backupFixTitle, handedToAgent } from "@intentic/sandbox-contract/briefs/backup-fixes";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import type { Logger } from "pino";
import { type JobsHost, startsUnasked } from "../../../capabilities/extension-inventory/declared-roles.js";
import type { Services } from "../../../composition.js";
import type { Backup } from "../../../git/remote/backup/backup-status.js";
import type { RepoFollow } from "../../../git/remote/follow-origin.js";
import { fileHandoverLedger, type HandoverKey, type HandoverLedger, handoverSignature } from "./backup-handovers.js";

/* A BACKUP PROBLEM AN AGENT CAN SETTLE GOES TO ONE, ONCE, while the sandbox runs hands-off and the owner keeps the job on the
   model ladder ("Not assigned", it waits for the Fix press as any job does): its people do not know git,
   and a refused push nobody reads leaves their work off the remote for good. As a land that clashed goes back to its
   conversation (resolve-conflict.ts), a new problem of a kind an agent can fix (briefs/backup-fixes.ts handedToAgent)
   starts a conversation that fixes it, and the backup status names it (`problem.fixing`) while it works.

   - It works in the owner's own checkout, the main tree, since that is where the problem is: as the editor's Fix with
     agent press on a git failure does (`tree: shared`), under the same job (`workflow-fix`), unattended.
   - Each problem is handed over once (backup-handovers.ts keeps which, across restarts). Met again after its fix turn
     ended, it waits for a person and the editor's Fix press; a repository's records go when its problem is over.
   - One fix conversation per repository at a time: a problem met while one works there is that one's.
   - Never while a land into the repository resolves its own conflict: it waits for that turn to end.
   - `remote-ahead` waits for the next round of following the remote (follow-origin.ts), which usually brings the
     remote's versions in and sends by itself; only a problem that round left standing is handed over. */

/** A fix conversation the sandbox started: its id, and when its turn ends, however it ends. */
export interface StartedFix {
    readonly ended: Promise<void>;
}

export interface FixOpening {
    readonly conversationId: string;
    readonly repo: string;
    readonly title: string;
    readonly prompt: string;
}

export interface HandoverDeps {
    readonly backup: Pick<Backup, "onProblem" | "onCleared" | "markFixing" | "unmarkFixing" | "markHandedOver" | "problem">;
    // Whether the sandbox starts such a fix by itself now.
    readonly startsUnasked: () => Promise<boolean>;
    readonly ledger: HandoverLedger;
    // Opens the fix conversation and starts its turn; undefined when the turn could not start.
    readonly start: (opening: FixOpening) => StartedFix | undefined;
    // Whether a land into the repository is resolving its own conflict now.
    readonly landResolving: (repo: string) => boolean;
    // Whether a push of the repository is going now.
    readonly sending: (repo: string) => boolean;
    readonly logger: Pick<Logger, "info" | "warn">;
    // How long a waiting hand-over waits before it looks again: after a round of following the remote (for the send it
    // set off to settle), and while a land resolves its conflict.
    readonly recheckMs?: number;
    readonly now?: () => number;
}

export interface BackupHandover {
    /** A round of following the remote ran (follow-origin.ts onRound). */
    readonly followed: (results: readonly RepoFollow[]) => void;
    /** A push of the repository went: whatever it was handed over for is over. */
    readonly pushed: (repo: string) => void;
    readonly stop: () => void;
}

const RECHECK_MS = 60_000;

const keyOf = (repo: string, problem: Pick<BackupProblem, "kind" | "reason">): HandoverKey => ({ repo, kind: problem.kind, signature: handoverSignature(problem.reason) });

const sameProblem = (a: BackupProblem | undefined, b: BackupProblem): a is BackupProblem => a !== undefined && a.kind === b.kind && a.reason === b.reason;

// The conversation's id, also what the board shows before its title: short, the repository in it, unique by the time.
let minted = 0;
const fixConversationId = (repo: string, now: number): string =>
    `backup-fix-${repo.replaceAll(/[^a-zA-Z0-9_-]/gu, "-").slice(0, 16).replace(/-+$/u, "")}-${now.toString(36)}${(minted++).toString(36)}`;

interface Waiting {
    readonly since: number;
    timer?: ReturnType<typeof setTimeout>;
}

// What one hand-over keeps between the problems it hears.
interface Handover {
    readonly deps: HandoverDeps;
    readonly recheckMs: number;
    readonly now: () => number;
    // The fix conversation working in each repository now.
    readonly fixing: Map<string, string>;
    // A `remote-ahead` waiting for the next round of following the remote, by the `since` of the problem it waits on.
    readonly forFollow: Map<string, Waiting>;
    // The `since` of each `remote-ahead` a round of following has already passed over.
    readonly followedPast: Map<string, number>;
    // A hand-over waiting for a land's conflict turn to end.
    readonly forLand: Map<string, Waiting>;
    // Each repository's decisions in order, so two problems met together never start two conversations.
    readonly chains: Map<string, Promise<void>>;
    stopped: boolean;
}

const queue = (h: Handover, repo: string, step: () => Promise<void>): void => {
    const next = (h.chains.get(repo) ?? Promise.resolve())
        .then(step)
        .catch((error: Error) => h.deps.logger.warn({ err: error, repo }, "backup: handing a problem to an agent failed"));
    h.chains.set(repo, next);
};

const drop = (waits: Map<string, Waiting>, repo: string): void => {
    const wait = waits.get(repo);
    if (wait?.timer !== undefined) {
        clearTimeout(wait.timer);
    }
    waits.delete(repo);
};

const ended = (h: Handover, repo: string, conversationId: string): void => {
    const { backup, logger } = h.deps;
    if (h.fixing.get(repo) === conversationId) {
        h.fixing.delete(repo);
    }
    // Still standing, the problem waits for a person now; its one hand-over stays spent.
    if (backup.problem(repo)?.fixing?.conversation === conversationId) {
        backup.unmarkFixing(repo);
    }
    logger.info({ repo, conversationId, standing: backup.problem(repo)?.kind }, "backup: the fix conversation ended");
};

// Starts the turn, or undefined when it would not start (the ledger's record then goes again).
const opened = async (h: Handover, opening: FixOpening, key: HandoverKey): Promise<StartedFix | undefined> => {
    let started: StartedFix | undefined;
    try {
        started = h.deps.start(opening);
    } finally {
        if (started === undefined) {
            await h.deps.ledger.remove(key);
        }
    }
    return started;
};

const handOver = async (h: Handover, repo: string, problem: BackupProblem, key: HandoverKey): Promise<void> => {
    const { backup, ledger, logger } = h.deps;
    const conversationId = fixConversationId(repo, h.now());
    // Written before the turn starts: a restart between the two must not hand the same problem over again.
    await ledger.add({ ...key, conversation: conversationId, at: h.now() });
    // Still the problem it was, after the write.
    const standing = backup.problem(repo);
    if (!sameProblem(standing, problem) || standing.handedOver === true) {
        await ledger.remove(key);
        return;
    }
    const opening = { conversationId, repo, title: backupFixTitle(repo, problem.kind), prompt: backupFixBrief(repo, standing) };
    const started = await opened(h, opening, key);
    if (started === undefined) {
        logger.warn({ repo, kind: problem.kind, conversationId }, "backup: the fix conversation could not start");
        return;
    }
    h.fixing.set(repo, conversationId);
    backup.markFixing(repo, conversationId);
    logger.info({ repo, kind: problem.kind, conversationId }, "backup: a problem handed to an agent");
    void started.ended
        .catch((error: Error) => logger.warn({ err: error, repo, conversationId }, "backup: the fix conversation failed"))
        .finally(() => ended(h, repo, conversationId));
};

// Looks at the repository's problem again after a while, if it is still the one met at `since`.
const recheck = (h: Handover, waits: Map<string, Waiting>, repo: string, since: number, then: (problem: BackupProblem) => void): void => {
    const wait: Waiting = waits.get(repo) ?? { since };
    if (wait.timer !== undefined) {
        clearTimeout(wait.timer);
    }
    wait.timer = setTimeout(() => {
        waits.delete(repo);
        const problem = h.deps.backup.problem(repo);
        if (!h.stopped && problem !== undefined && problem.since === since) {
            then(problem);
        }
    }, h.recheckMs);
    waits.set(repo, wait);
};

// One problem met, or looked at again: hand it over, attribute it to the fix already working there, wait, or let it be.
const consider = async (h: Handover, repo: string, problem: BackupProblem): Promise<void> => {
    const { backup, ledger } = h.deps;
    if (h.stopped || !handedToAgent(problem.kind) || problem.handedOver === true) {
        return;
    }
    const key = keyOf(repo, problem);
    const working = h.fixing.get(repo);
    if (working !== undefined) {
        await ledger.add({ ...key, conversation: working, at: h.now() });
        backup.markFixing(repo, working);
        return;
    }
    if (!(await h.deps.startsUnasked())) {
        return;
    }
    if ((await ledger.find(key)) !== undefined) {
        // Handed over before a restart: it waits for a person, as it would have had the daemon stayed up.
        backup.markHandedOver(repo);
        return;
    }
    if (problem.kind === "remote-ahead" && h.followedPast.get(repo) !== problem.since) {
        drop(h.forFollow, repo);
        h.forFollow.set(repo, { since: problem.since });
        return;
    }
    if (h.deps.landResolving(repo)) {
        recheck(h, h.forLand, repo, problem.since, (again) => queue(h, repo, () => consider(h, repo, again)));
        return;
    }
    await handOver(h, repo, problem, key);
};

// After a round of following, the send it set off may still be going: look once it settles.
const afterFollow = (h: Handover, repo: string, since: number): void => {
    recheck(h, h.forFollow, repo, since, (problem) => {
        if (problem.kind !== "remote-ahead") {
            return;
        }
        if (h.deps.sending(repo)) {
            afterFollow(h, repo, since);
            return;
        }
        h.followedPast.set(repo, since);
        queue(h, repo, () => consider(h, repo, problem));
    });
};

// The repository's problem is over: nothing waits on it, and whatever was handed over for it is forgotten.
const forget = (h: Handover, repo: string): void => {
    drop(h.forFollow, repo);
    drop(h.forLand, repo);
    h.followedPast.delete(repo);
    queue(h, repo, () => h.deps.ledger.forget(repo));
};

export const createBackupHandover = (deps: HandoverDeps): BackupHandover => {
    const h: Handover = {
        deps,
        recheckMs: deps.recheckMs ?? RECHECK_MS,
        now: deps.now ?? Date.now,
        fixing: new Map(),
        forFollow: new Map(),
        followedPast: new Map(),
        forLand: new Map(),
        chains: new Map(),
        stopped: false,
    };
    const stops = [
        deps.backup.onProblem(({ repo, problem }) => queue(h, repo, () => consider(h, repo, problem))),
        deps.backup.onCleared((repo) => forget(h, repo)),
    ];
    return {
        followed: (results) => {
            for (const { repo, outcome } of results) {
                const wait = h.forFollow.get(repo);
                if (wait !== undefined && wait.timer === undefined && outcome.status !== "deferred") {
                    afterFollow(h, repo, wait.since);
                }
            }
        },
        pushed: (repo) => forget(h, repo),
        stop: () => {
            h.stopped = true;
            for (const stop of stops) {
                stop();
            }
            for (const repo of h.forFollow.keys()) {
                drop(h.forFollow, repo);
            }
            for (const repo of h.forLand.keys()) {
                drop(h.forLand, repo);
            }
        },
    };
};

type HandoverServices = JobsHost & Pick<Services, "backup" | "pushRuns" | "sandboxSettings" | "turns" | "agents" | "conversations" | "config" | "logger">;

/** Opens the fix conversation: the sandbox speaking, nobody watching, in the main tree, on the `workflow-fix` job's model. */
const startFix =
    (services: HandoverServices) =>
    (opening: FixOpening): StartedFix | undefined => {
        const run = services.turns.run({
            conversationId: opening.conversationId,
            prompt: opening.prompt,
            title: opening.title,
            // Nobody is at a composer: a question or a held command waits for the owner, plan and ask are withheld, and
            // the built-in role for unattended work is worn (roles.ts turnRole).
            unattended: true,
            job: FIX_JOB,
            speaker: { kind: "sandbox", source: "backup" },
        });
        if (run === "busy" || run === "archived") {
            return undefined;
        }
        const frames = run.frames();
        // The turn's frames are only drained, to hear when it ends.
        const drain = async (): Promise<void> => {
            let next = await frames.next();
            while (next.done !== true) {
                next = await frames.next();
            }
        };
        return { ended: drain() };
    };

// A land whose clash went back to its conversation, and that conversation working on it now.
const landResolving =
    (services: HandoverServices) =>
    (repo: string): boolean =>
        services.agents.ids().some((id) => {
            const entry = services.agents.entry(id);
            return (
                entry !== undefined &&
                entry.archivedAt === undefined &&
                (entry.landing.conflicts ?? []).some((conflict) => conflict.repo === repo) &&
                services.conversations.running(id)
            );
        });

/** The daemon's hand-over, started with the backup engine (bootstrap/boot-schedulers.ts). */
export const startBackupHandover = (services: HandoverServices): BackupHandover => {
    const handover = createBackupHandover({
        backup: services.backup,
        startsUnasked: async () => (await services.sandboxSettings.get()).mode === "hands-off" && (await startsUnasked(services, FIX_JOB)),
        ledger: fileHandoverLedger(services.config.historyRoot),
        start: startFix(services),
        landResolving: landResolving(services),
        sending: (repo) => services.pushRuns.state(repo).status === "running",
        logger: services.logger,
    });
    const unsettled = services.pushRuns.onSettled((run) => {
        if (run.status === "passed") {
            handover.pushed(run.repo);
        }
    });
    return {
        ...handover,
        stop: () => {
            unsettled();
            handover.stop();
        },
    };
};
