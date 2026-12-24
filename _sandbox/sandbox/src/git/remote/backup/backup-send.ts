import type { BackupDestination, BackupProblemKind, SecretFinding } from "@intentic/sandbox-contract/schemas/git/backup";
import type { PushSentBy } from "@intentic/sandbox-contract/schemas/git/push-refusal";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../../../opt.js";
import type { PushRuns, PushStartOptions } from "../../ops/push-run.js";
import { reviewBranchOf } from "./backup-review.js";

// THE ONE WAY A BACKUP IS SENT. Every push the backup engine starts (backup-status.ts: the quiet moment, boot, after a
// follow, a retry, the back-up rule's moment, Back up now, "it is not a secret") and every press of the Push button
// while the sandbox runs hands-off comes through `sendBackup`: the registered gates first, then the push run
// (ops/push-run.ts), so the repository's own pre-push hook runs and the push shows in its terminal and on the panel.
//
// SEAMS for what builds on it:
// - Gates (`BackupGate`): a check that may hold a push before it starts, such as the secret check. Registered with the
//   engine (Backup.registerGate); each is asked in order with what would be sent, and the first that answers a problem
//   holds the push, which the status then shows as that problem. A gate that throws holds it too: a check that could
//   not run has not said the push is safe.
// - Allowance: `allowedThrough` is the commit a person let go with backupAllow ("it is not a secret"); a gate reads it
//   off its context and lets through what it covers. Anything a later commit brings is the gate's to check again.
// - Destination: `destination` is settings.backupDestination. `branch` sends the tracked branch (or a first publish
//   with `-u`). `pull-request` sends the same push run onto the branch's review branch instead, `intentic/<branch>` on
//   the same remote (backup-review.ts): never forced, the branch keeps tracking what it tracked, and a review branch the
//   host deleted is created again. A branch never published is published as itself under either, since there is no
//   tracked branch yet for a pull request to go into. The pull request is opened or found once the push went
//   (backup-pull-request.ts, from backup-feeds.ts).

/** What a gate is asked about: the push about to start. */
export interface BackupGateContext {
    readonly repo: string;
    // The repository's main-tree checkout.
    readonly dir: string;
    // What the remote already has: the upstream's sha, or with the pull-request destination the review branch's when it
    // builds on it; absent when the branch was never published.
    readonly from?: string | undefined;
    // HEAD's sha: what would be sent.
    readonly to: string;
    // The commit a person let go for this repository (backupAllow), when they did; everything up to it may be sent.
    readonly allowedThrough?: string | undefined;
}

/** What a gate that holds a push says: a problem in the status's own terms (schemas/git/backup.ts). */
export interface BackupGateProblem {
    readonly kind: BackupProblemKind;
    readonly reason: string;
    readonly findings?: readonly SecretFinding[] | undefined;
    readonly paths?: readonly string[] | undefined;
}

/** A check before a push: undefined lets it go, a problem holds it. */
export type BackupGate = (context: BackupGateContext) => Promise<BackupGateProblem | undefined>;

/** One send: the repository, where it stands, and who asked when a person did. */
export interface BackupTarget {
    readonly repo: string;
    readonly dir: string;
    readonly branch: string;
    // The branch tracks nothing yet: this push publishes it (`push -u <remote> <branch>`, push-run's own plan).
    readonly publish: boolean;
    readonly from?: string | undefined;
    readonly to: string;
    // Who pressed, the person a refusal is told to; absent, the owner and maintainers hear it.
    readonly by?: { readonly email: string } | undefined;
    // A Push pressed in a review sent through the gates (`push`); absent, backing up sent it.
    readonly sentBy?: PushSentBy | undefined;
}

export interface BackupSendDeps {
    readonly pushRuns: Pick<PushRuns, "start">;
    readonly gates: () => readonly BackupGate[];
    readonly allowedThrough: (repo: string) => string | undefined;
    readonly destination: BackupDestination;
}

export type BackupSendOutcome =
    // The push run started, or joined one going (asked for once more after it: `again`).
    | { readonly status: "started" }
    // A gate held it; nothing was sent.
    | { readonly status: "held"; readonly problem: BackupGateProblem };

/** The gates, in order, until one holds the push. */
const runGates = async (gates: readonly BackupGate[], context: BackupGateContext): Promise<BackupGateProblem | undefined> => {
    for (const gate of gates) {
        let problem: BackupGateProblem | undefined;
        try {
            problem = await gate(context);
        } catch (error) {
            problem = { kind: "other", reason: `the check before backing up could not run: ${errorMessage(error)}` };
        }
        if (problem !== undefined) {
            return problem;
        }
    }
    return undefined;
};

/** Sends one repository's branch to its remote, unless a gate holds it. */
export const sendBackup = async (deps: BackupSendDeps, target: BackupTarget): Promise<BackupSendOutcome> => {
    const held = await runGates(deps.gates(), {
        repo: target.repo,
        dir: target.dir,
        from: target.from,
        to: target.to,
        allowedThrough: deps.allowedThrough(target.repo),
    });
    if (held !== undefined) {
        return { status: "held", problem: held };
    }
    // `again`: a push of this repository already going may have read the branch before the commit that asked for this
    // one, so one more follows it; several asks fold into one (push-run.ts).
    const onto = deps.destination === "pull-request" && !target.publish ? reviewBranchOf(target.branch) : undefined;
    const options: PushStartOptions = {
        branch: target.branch,
        again: true,
        ...opt("by", target.by),
        ...opt("onto", onto),
        sentBy: target.sentBy ?? "backup",
    };
    await deps.pushRuns.start(target.repo, target.dir, options);
    return { status: "started" };
};
