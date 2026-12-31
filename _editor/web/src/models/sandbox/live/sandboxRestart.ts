import { t } from "@intentic/ui/i18n";
import { restartOf, restartsLeft, type RestartWork } from "../../../workbench/operations/operationRestarts";
import { operationsGoing, type RunGoing } from "../../../workbench/operations/operations";

// THE RESTART, AS SOMETHING EVERY SURFACE CAN SAY. Several runs end by replacing this sandbox's container (a rebuild
// from a checkout, a hosted environment build, a staged update, a recreate on the host, a move), and each reported only
// on the card it was started from. By the time the restart lands the reader is somewhere else, and what reaches them
// there is a workspace that stops answering: a silence every surface was left to read as a fault. The operations ledger
// holds the one fact they were missing, that the silence was asked for, and by what: a run says it ends in a restart
// (operationFacts.ts), and one still to come, or asked for before a reload, is kept past it (operationRestarts.ts).
//
// Read here for the surfaces, and it says nothing on its own. A restart is only worth words while the sandbox is
// actually quiet, so the join is made by the reader (the lane, the gate), never here; what this answers is a standing
// expectation, not a notice.

/**
 * The lane's story every restart card tells (notifications.ts `story`): held for the owner, under way, then how it
 * ended. One card through all three, so the one a press was made on is the one that answers it.
 */
export const RESTART_STORY = `sandbox-restart`;

/**
 * How long a restart this browser asked for is what a silence means. Every other threshold in the app is patience
 * for silence NOBODY can account for; this one is accounted for, by a press the reader made and a container that is
 * provably being replaced, so it outranks them while it lasts. Well past the half minute a swap takes, and short
 * enough that a restart which never came back stops being called a restart and gets the words that come with a door.
 */
export const RESTART_PATIENCE_MS = 2 * 60_000;

// The runs going that end in a restart of `sandbox`: a run may restart another than the one it was started on.
const restarting = (sandbox: string | undefined): readonly RunGoing[] =>
    sandbox === undefined ? [] : operationsGoing().filter((run) => restartOf(run, run.startedAt)?.sandbox === sandbox);

/** What to say about this sandbox being quiet; the newest wins. Undefined when nothing here could have restarted it. */
export const restartExpected = (sandbox: string | undefined): RestartWork | undefined =>
    sandbox === undefined
        ? undefined
        : [...restarting(sandbox).flatMap((run) => restartOf(run, run.startedAt) ?? []), ...restartsLeft(sandbox)]
              .filter((work) => work.notYet !== true)
              .toSorted((a, b) => b.startedAt - a.startedAt)[0];

/** The settings gear's sentence while work here is waiting on its owner to restart, which outranks anything running. */
export const restartWaiting = (sandbox: string | undefined): string | undefined =>
    restarting(sandbox)
        .map((run) => run.endsInRestart?.waits)
        .find((waits) => waits !== undefined);

/** The settings gear's sentence while work that ends in a restart is running here; several are counted, not listed.
 * Work waiting on its owner is not running: it is said by `restartWaiting` instead. */
export const restartRunning = (sandbox: string | undefined): string | undefined => {
    if (sandbox === undefined) {
        return undefined;
    }
    const running = [...restarting(sandbox).filter((run) => run.endsInRestart?.waits === undefined), ...restartsLeft(sandbox).filter((work) => !work.carried)];
    const first = running[0];
    if (first === undefined) {
        return undefined;
    }
    return running.length === 1 ? first.what : t(`sandbox.sandboxRestart.countRunning`, { count: running.length });
};
