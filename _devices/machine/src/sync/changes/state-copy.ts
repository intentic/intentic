import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { Log } from "@intentic/local-agent";
import { STATE_COPY_EVERY_MS, type SyncStateCopy } from "@intentic/sandbox-contract/sync/state-copy";
import { isProjectPairing, type noteStateCopy, type Pairing, pairingKey } from "../config.js";
import { pairingEndpoint } from "../endpoint.js";
import { sessionOwner } from "../environment.js";
import { type ExecResult, runProcess } from "../exec.js";
import { syncHeld } from "../holds.js";
import { convergeSession, MUTAGEN_CALL_TIMEOUT_MS, relabelBudget, sessionLabels, stateSessionName, type SyncSessionSpec, transportAnswers } from "../mutagen.js";
import { STATE_COPY_IGNORES } from "../ssh.js";
import { deviceSymlinks, type SymlinkMode } from "../symlinks.js";

/* A COPY OF THE SANDBOX'S OWN STATE, MADE WHEN THE SANDBOX SAYS SO (2026-12-26; the contract's sync/state-copy.ts says
   what it is and why). Every folder holding /work had a second session over the state dir that ran for as long as the
   first, scanned all of it on a timer of its own, and on every reconnect and restart besides. Now there is one only where
   a person turned it on for the sandbox, and it rests PAUSED: each copy resumes it, asks for one cycle, waits for that to
   end and pauses it again. Nothing in the sandbox is read in between, its agent there included, which a paused session
   does not keep running. The session is made to watch nothing as well (mutagen.ts UNWATCHED_MODE), so one left running by
   an agent that was killed mid-copy reads nothing either.

   A file written to while it is being carried (a conversation in the middle of a turn) may keep its earlier version here
   until the next copy. Mutagen would go round again for it at once, and for as long as it is written to; the pause ends
   that, since a copy that keeps scanning is what this replaced.

   Which copy to make, and that it is wanted at all, comes with the change signal this device already holds open
   (sync-changes.ts). Only an answer of the sandbox changes what is wanted: one that cannot be reached is not one that
   turned it off. What is no longer wanted ends with the orphan sweep (mutagen.ts wantedSessionNames), and its files stay:
   nothing here deletes a copy. */

// The first copy of a large state dir over a home connection takes hours; every later one, seconds.
const COPY_TIMEOUT_MS = 6 * 60 * 60_000;

// The state dir into `<localDir>/.intentic`, one-way, sandbox first: the daemon is the only writer. Mutagen halts rather
// than emptying the copy when the sandbox's folder is gone, so a sandbox caught mid-rebuild is not read as one whose
// state was deleted.
export const stateCopySpec = (pairing: Pairing & { readonly localDir: string }, symlinks: SymlinkMode, owner?: string): SyncSessionSpec => ({
    name: stateSessionName(pairingKey(pairing)),
    localDir: join(pairing.localDir, STATE_DIR),
    remote: pairingEndpoint(pairing),
    remoteDir: `${WORKSPACE_ROOT}/${STATE_DIR}`,
    mode: "one-way-replica",
    ignores: STATE_COPY_IGNORES,
    from: "sandbox",
    symlinks,
    ...(owner === undefined ? {} : { labels: sessionLabels(pairing.sandboxId, "state", owner) }),
});

// Mutagen's last word on a call that failed, without its own prefix.
const failureOf = (result: ExecResult): string =>
    result.status === null
        ? `it had not finished after ${COPY_TIMEOUT_MS / 3_600_000} hours`
        : (result.stderr.trim().split("\n").at(-1) ?? "").replace(/^Error: /, "") || `Mutagen exited with code ${result.status}`;

/** Makes one copy, whole. Answers why it was not, or undefined when it was. */
export const makeStateCopy = async (mutagen: string, pairing: Pairing, log: Log): Promise<string | undefined> => {
    if (pairing.localDir === undefined) {
        return undefined;
    }
    const spec = stateCopySpec({ ...pairing, localDir: pairing.localDir }, (await deviceSymlinks()).mode, sessionOwner());
    // Made, or made again to this build's rules, and paused either way.
    if (!(await convergeSession(mutagen, spec, { log, answers: transportAnswers(pairing), relabels: relabelBudget(1), held: true }))) {
        return "its file sync session could not be set up";
    }
    const call = async (verb: "resume" | "flush" | "pause", timeoutMs = MUTAGEN_CALL_TIMEOUT_MS): Promise<ExecResult> =>
        await runProcess(mutagen, ["sync", verb, spec.name], { timeoutMs });
    try {
        const resumed = await call("resume");
        // Waits for the one cycle it asks for, which is the copy.
        const copied = resumed.status === 0 ? await call("flush", COPY_TIMEOUT_MS) : resumed;
        return copied.status === 0 ? undefined : failureOf(copied);
    } finally {
        await call("pause");
    }
};

export interface StateCopySeams {
    // The sandbox's pairing as the watcher's last pass read it.
    readonly pairing: (sandboxId: string) => Pairing | undefined;
    readonly note: typeof noteStateCopy;
    readonly copy: (pairing: Pairing) => Promise<string | undefined>;
    readonly say: Log;
    readonly now: () => number;
}

export interface StateCopies {
    // What a sandbox's answer said of its copy; undefined from one older than the choice, where nobody made it.
    readonly said: (sandboxId: string, said: SyncStateCopy | undefined) => void;
    // The sandbox stopped answering: what it offered last no longer stands, what it wants does.
    readonly lost: (sandboxId: string) => void;
    // A pass of the watcher, with its pairings read afresh: a copy put off by a hold or a failure is tried again.
    readonly pass: () => void;
}

// What this device holds of one sandbox's copy in memory, ahead of the pairing the last pass read.
interface Standing {
    // What it was last told, while the pairing read may still be the one from before.
    wanted?: boolean | undefined;
    // That being written down, before anything is made of it.
    writing?: Promise<void> | undefined;
    // The copy to make now.
    offered?: number | undefined;
    made: number;
    failedAt: number;
    copying: boolean;
}

export const createStateCopies = ({ pairing: pairingOf, note, copy, say, now }: StateCopySeams): StateCopies => {
    const standings = new Map<string, Standing>();
    const standingOf = (sandboxId: string): Standing => {
        const held = standings.get(sandboxId) ?? { made: 0, failedAt: Number.NEGATIVE_INFINITY, copying: false };
        standings.set(sandboxId, held);
        return held;
    };
    const wants = (standing: Standing, pairing: Pairing): boolean => standing.wanted ?? pairing.stateCopy?.wanted ?? false;
    // The copy to make now, if there is one this device has not made and nothing stands in its way.
    const due = (standing: Standing, pairing: Pairing): number | undefined => {
        const { offered } = standing;
        const ready =
            pairing.mode === "sync" &&
            pairing.localDir !== undefined &&
            !isProjectPairing(pairing) &&
            // The folder's own files are compared with the sandbox's first (mutagen.ts adoptBeforeFirstSession).
            pairing.adoptFolder !== true &&
            !syncHeld(pairing, now());
        const waited = now() - standing.failedAt >= STATE_COPY_EVERY_MS;
        const made = Math.max(standing.made, pairing.stateCopy?.run ?? 0);
        return offered !== undefined && offered > made && ready && waited && !standing.copying && wants(standing, pairing) ? offered : undefined;
    };
    const attempt = async (sandboxId: string): Promise<void> => {
        const standing = standingOf(sandboxId);
        const pairing = pairingOf(sandboxId);
        const run = pairing && due(standing, pairing);
        if (pairing === undefined || run === undefined) {
            return;
        }
        standing.copying = true;
        try {
            // The sweep ends a session the record does not say is wanted, so the record comes first.
            await standing.writing;
            const failure = await copy(pairing).catch(errorMessage);
            if (failure === undefined) {
                standing.made = run;
                await note(sandboxId, { run, at: now(), failure: undefined });
                return;
            }
            standing.failedAt = now();
            const after = pairingOf(sandboxId);
            // Turned off or held still meanwhile, it was stopped rather than failed.
            if (after !== undefined && wants(standing, after) && !syncHeld(after, now())) {
                say(`  ${sandboxId}: the copy of its own state did not finish (${failure}); trying again in ten minutes, once its disk is quiet`);
                await note(sandboxId, { failure });
            }
        } finally {
            standing.copying = false;
        }
    };
    const start = (sandboxId: string): void =>
        void attempt(sandboxId).catch((error: unknown) => say(`  ${sandboxId}: the copy of its own state could not be recorded (${errorMessage(error)})`));
    // Writes down what a sandbox wants where that is not what the pairing says.
    const settle = (sandboxId: string, standing: Standing, pairing: Pairing, wanted: boolean): void => {
        if (wants(standing, pairing) === wanted) {
            return;
        }
        standing.wanted = wanted;
        const folder = pairing.localDir === undefined ? "its folder" : join(pairing.localDir, STATE_DIR);
        say(
            wanted
                ? `  ${sandboxId}: asked to keep a copy of its own state in ${folder}; each is made when the sandbox says its disk is quiet`
                : `  ${sandboxId}: no longer asked to keep a copy of its own state; what is in ${folder} stays as it is`,
        );
        const writing = note(sandboxId, { wanted, failure: undefined })
            // Not written down: the pairing's word stands again, and the sandbox's next answer is written instead.
            .catch(() => void (standing.wanted = undefined))
            .then(() => {
                if (standing.writing === writing) {
                    standing.writing = undefined;
                }
            });
        standing.writing = writing;
    };
    return {
        said: (sandboxId, said) => {
            const standing = standingOf(sandboxId);
            const pairing = pairingOf(sandboxId);
            standing.offered = said?.wanted === true ? said.run : undefined;
            const wanted = said === undefined ? false : said.wanted;
            // A sandbox that cannot read its own setting says neither.
            if (pairing !== undefined && wanted !== undefined) {
                settle(sandboxId, standing, pairing, wanted);
            }
            start(sandboxId);
        },
        lost: (sandboxId) => {
            standingOf(sandboxId).offered = undefined;
        },
        pass: () => {
            for (const [sandboxId, standing] of standings) {
                // Prune entries for unpaired sandboxes once idle so dead entries don't allocate Promises every 5 s.
                if (pairingOf(sandboxId) === undefined && !standing.copying && standing.writing === undefined) {
                    standings.delete(sandboxId);
                    continue;
                }
                // Read afresh, the pairing is the word again: a setup that replaced it asks to be told anew.
                if (standing.writing === undefined) {
                    standing.wanted = undefined;
                }
                start(sandboxId);
            }
        },
    };
};
