import type { BackupProblemKind } from "@intentic/sandbox-contract/schemas/git/backup";
import { retriesByItself } from "@intentic/sandbox-contract/schemas/git/backup-problem";
import { opt } from "../../../opt.js";
import { operationInProgress } from "../../ops/operation.js";
import type { PushStartOptions } from "../../ops/push-run.js";
import { type Engine, placed, reconcile, recordOf, type RepoRecord, sendDepsOf, situationOf, touch } from "./backup-engine.js";
import { sendEnds } from "./backup-position.js";
import { reviewPullRequest } from "./backup-pull-request.js";
import type { MetProblem } from "./backup-problems.js";
import { decideSend, retryDelay, type SendTrigger, type SkipReason } from "./backup-schedule.js";
import { type BackupGateProblem, type BackupSendOutcome, sendBackup } from "./backup-send.js";

// The backup engine's deciding half: one decision per trigger and repository, in that repository's turn, acted on
// through the one send function (backup-send.ts). What decides is backup-schedule.ts decideSend; this reads what it
// needs, keeps the quiet wait and the retry waits, and turns a gate's hold into the repository's problem.

/** What one decision did. */
export type ConsiderOutcome = { readonly status: "skipped"; readonly why: SkipReason | "sending" } | BackupSendOutcome;

type Presser = { readonly email: string } | undefined;

const gateProblem = (held: BackupGateProblem): MetProblem => ({
    kind: held.kind,
    reason: held.reason,
    ...opt("findings", held.findings === undefined ? undefined : [...held.findings]),
    ...opt("paths", held.paths === undefined ? undefined : [...held.paths]),
});

export const cancelRetry = (rec: RepoRecord): void => {
    if (rec.retry !== undefined) {
        clearTimeout(rec.retry.timer);
        delete rec.retry;
    }
};

const DETACHED: MetProblem = { kind: "other", reason: "no branch is checked out (a detached HEAD), so nothing saved here can be backed up" };

// One decision for one repository: read where it stands, ask decideSend, send or say why not.
const considerNow = async (engine: Engine, repo: string, trigger: SendTrigger, by: Presser): Promise<ConsiderOutcome> => {
    const { settings, handsOff, key } = await situationOf(engine);
    const dir = engine.mainDir(repo);
    const at = await placed(engine, dir, settings.backupDestination, true);
    reconcile(engine, repo, at, handsOff);
    if (trigger !== "press" && trigger !== "landed" && engine.deps.pushRuns.state(repo).status === "running") {
        // The push going now is followed by another look once it settles (backup-feeds.ts).
        return { status: "skipped", why: "sending" };
    }
    const held = engine.problems.standing(repo);
    const decision = decideSend({
        handsOff,
        trigger,
        position: at,
        standing: held === undefined ? undefined : { kind: held.problem.kind, head: held.head, settings: held.settings },
        settings: key,
        now: engine.clock(),
        retryAt: recordOf(engine, repo).retry?.at,
    });
    if (!decision.send) {
        // A rebase or a pick detaches HEAD until it ends: whoever runs it is mid-way, and handing it over as a problem
        // would start a fix in the same tree under them.
        if (decision.why === "detached" && handsOff && (await operationInProgress(dir)) === undefined) {
            engine.problems.meet(repo, DETACHED, "position", at.head, key);
        }
        return { status: "skipped", why: decision.why };
    }
    const branch = at.branch ?? "";
    const ends = await sendEnds(dir, branch, settings.backupDestination);
    if (ends === undefined) {
        return { status: "skipped", why: "unborn" };
    }
    engine.deps.logger.info({ repo, trigger, publish: ends.publish }, "backup: sending");
    const outcome = await sendBackup(sendDepsOf(engine, settings), { repo, dir, branch, publish: ends.publish, from: ends.from, to: ends.to, by });
    if (outcome.status === "held") {
        engine.problems.meet(repo, gateProblem(outcome.problem), "gate", at.head, key);
        arrangeRetry(engine, repo, outcome.problem.kind);
    } else {
        engine.problems.clear(repo, ["gate", "position"]);
    }
    return outcome;
};

/** One decision, queued behind the repository's last one; the status is read again after it. */
export const consider = (engine: Engine, repo: string, trigger: SendTrigger, by?: Presser): Promise<ConsiderOutcome> => {
    const rec = recordOf(engine, repo);
    const next = rec.chain.then(() => considerNow(engine, repo, trigger, by));
    // allow(silent-catch): the chain only orders decisions; a failure reaches whoever asked, through `next`.
    rec.chain = next.catch(() => undefined).finally(() => touch(engine, repo));
    return next;
};

/** A decision nobody waits for: its failure is the log's. */
export const decide = (engine: Engine, repo: string, trigger: SendTrigger): void => {
    if (engine.stopped) {
        return;
    }
    consider(engine, repo, trigger).catch((error: Error) => engine.deps.logger.warn({ err: error, repo, trigger }, "backup: deciding a send failed"));
};

/**
 * After a problem: a retryable one is tried again after a wait doubling from one failure to the next (2 min to 1 h);
 * any other waits for something to change, so its wait is dropped and the count starts over.
 */
export const arrangeRetry = (engine: Engine, repo: string, kind: BackupProblemKind): void => {
    const rec = recordOf(engine, repo);
    cancelRetry(rec);
    if (!retriesByItself(kind)) {
        rec.failures = 0;
        return;
    }
    rec.failures += 1;
    const wait = retryDelay(rec.failures, engine.timing.backoffFloorMs, engine.timing.backoffCapMs);
    rec.retry = { timer: setTimeout(() => decide(engine, repo, "retry"), wait), at: engine.clock() + wait };
};

/** The quiet wait: every ref move starts it again, so a burst of commits is one push. */
const armQuiet = (engine: Engine, repo: string): void => {
    const rec = recordOf(engine, repo);
    if (rec.quiet !== undefined) {
        clearTimeout(rec.quiet);
    }
    rec.quiet = setTimeout(() => {
        delete rec.quiet;
        decide(engine, repo, "quiet");
    }, engine.timing.quietMs);
};

/** Refs moved in the main tree: hands-off waits for quiet, and every editor reads the new position. */
export const refsMoved = async (engine: Engine, repos: readonly string[]): Promise<void> => {
    const { handsOff } = await situationOf(engine);
    for (const repo of repos) {
        if (handsOff) {
            armQuiet(engine, repo);
        }
        touch(engine, repo);
    }
};

/** The settings may have changed: a change to what decides backing up is "something changed" for every repository. */
export const settingsMoved = async (engine: Engine): Promise<void> => {
    const { key } = await situationOf(engine);
    if (key === engine.lastKey) {
        return;
    }
    engine.lastKey = key;
    for (const repo of await engine.listRepos()) {
        decide(engine, repo, "settings");
    }
};

/** Boot has warmed up: whatever waited to be sent while the daemon was down goes now, and open pull requests are found. */
export const bootLook = async (engine: Engine): Promise<void> => {
    const { key, settings } = await situationOf(engine);
    engine.lastKey = key;
    for (const repo of await engine.listRepos()) {
        decide(engine, repo, "boot");
        if (settings.backupDestination === "pull-request") {
            void reviewPullRequest(engine, repo);
        }
    }
};

/** Back up now: save the main tree's remainder, then send each named repository as a press, one after another. */
export const pressNow = async (engine: Engine, repos: readonly string[], by: Presser): Promise<void> => {
    try {
        await engine.save?.(repos);
    } catch (error) {
        engine.deps.logger.warn({ err: error, repos }, "backup: saving the main tree before backing up failed");
    }
    for (const repo of repos) {
        try {
            await consider(engine, repo, "press", by);
        } catch (error) {
            engine.deps.logger.warn({ err: error, repo }, "backup: back up now failed");
        } finally {
            recordOf(engine, repo).pressing -= 1;
            touch(engine, repo);
        }
    }
};

/** The Push button on the main tree: through the gates while hands-off, straight to the push run otherwise. */
export const pushPressed = async (engine: Engine, repo: string, dir: string, options: PushStartOptions): Promise<BackupSendOutcome> => {
    const { settings, handsOff, key } = await situationOf(engine);
    const branch = options.branch ?? (await engine.position(dir, true)).branch;
    const ends = branch === undefined || !handsOff ? undefined : await sendEnds(dir, branch, settings.backupDestination);
    if (branch === undefined || ends === undefined) {
        // Push-run's own plan says what is missing (no branch, no commit, no remote).
        await engine.deps.pushRuns.start(repo, dir, options);
        touch(engine, repo);
        return { status: "started" };
    }
    const outcome = await sendBackup(sendDepsOf(engine, settings), {
        repo,
        dir,
        branch,
        publish: ends.publish,
        from: ends.from,
        to: ends.to,
        by: options.by,
        sentBy: options.sentBy,
    });
    if (outcome.status === "held") {
        engine.problems.meet(repo, gateProblem(outcome.problem), "gate", ends.to, key);
    }
    touch(engine, repo);
    return outcome;
};
