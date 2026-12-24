import { pushProblemKind } from "@intentic/sandbox-contract/schemas/git/backup-problem";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { Logger } from "pino";
import type { RuleCommandRun } from "../../rules/rule-command.js";
import { pushRefusal } from "../git.js";
import type { RepoFollowOutcome } from "../remote/follow-origin.js";
import { clashReason } from "../remote/follow-upstream.js";

// A push the remote refuses only for having newer commits (a pull request merged meanwhile, CI's formatter) is not over:
// those commits are brought in as following the remote brings them (remote/follow-origin.ts `catchUp`) and it goes again,
// one run throughout, so nobody is asked, notified or shown a problem about it.

// How often one push brings the remote's newer commits in and goes again. More than once only for a remote that moved
// again meanwhile, which a slow pre-push hook makes likelier; past that somebody else is pushing as fast as this is.
const CATCH_UPS = 2;

/** Brings a main-tree repository up to its remote now (remote/follow-origin.ts `catchUp`). */
export type CatchUp = (repo: string, branch?: string) => Promise<RepoFollowOutcome>;

/** What a push that could not go again says of it, over git's own words. */
export type Stopped = Pick<PushRun, "reason" | "stoppedBy">;

// Whether the remote refused only for having commits this branch does not, which bringing them in answers.
const remoteMovedOn = (run: RuleCommandRun): boolean =>
    run.status === "failed" &&
    run.timedOut !== true &&
    pushProblemKind({ output: run.output, refusedBy: pushRefusal(run.output, run.exitCode) }) === "remote-ahead";

// What a catch-up means to the push that asked for it: go again, with how many commits came in, or stop, with why where
// asking again would only meet it once more. Anything else (a turn in the main tree, a remote that stopped answering)
// leaves the refusal as git said it.
const afterCatchUp = (outcome: RepoFollowOutcome): { readonly again?: number; readonly stopped?: Stopped } => {
    switch (outcome.status) {
        case "fast-forwarded":
        case "merged":
            return { again: outcome.commits };
        // Brought in by a round of following between the refusal and this look.
        case "current":
            return { again: 0 };
        case "conflicted":
            return { stopped: { reason: clashReason(outcome.paths), stoppedBy: { kind: "clash", paths: [...outcome.paths] } } };
        case "refused":
            return outcome.paths.length === 0 ? {} : { stopped: { reason: outcome.reason, stoppedBy: { kind: "uncommitted", paths: [...outcome.paths] } } };
        default:
            return {};
    }
};

export interface CatchingUpPush {
    readonly started: PushRun;
    readonly branch: string | undefined;
    // Absent for a push that settles on its first refusal.
    readonly catchUp: CatchUp | undefined;
    readonly attempt: (running: PushRun) => Promise<RuleCommandRun>;
    readonly publish: (run: PushRun) => void;
    readonly stoppedByHand: () => boolean;
    readonly logger: Logger;
}

/** Sends a push, going again behind the remote's newer commits; answers its last attempt and why it could go no further. */
export const sendCatchingUp = async (push: CatchingUpPush): Promise<{ readonly run: RuleCommandRun; readonly stopped?: Stopped | undefined }> => {
    const { started, catchUp, attempt, publish } = push;
    let broughtIn = 0;
    const going = (): PushRun => (broughtIn > 0 ? { ...started, broughtIn } : started);
    let run = await attempt(started);
    if (catchUp === undefined) {
        return { run };
    }
    for (let left = CATCH_UPS; left > 0 && remoteMovedOn(run); left -= 1) {
        // Out of its terminal until it goes again, behind whichever pushes are queued there by then.
        publish(going());
        const { again, stopped } = afterCatchUp(await catchUp(started.repo, push.branch));
        // Stopped by hand meanwhile, it goes on to an attempt that runs nothing and answers cancelled.
        if (again === undefined && !push.stoppedByHand()) {
            return { run, stopped };
        }
        broughtIn += again ?? 0;
        push.logger.info({ repo: started.repo, broughtIn: again }, "push: the remote had moved on, going again");
        publish(going());
        run = await attempt(going());
    }
    return { run };
};
