import { t } from "@intentic/ui/i18n";
import { expectRestart, type RestartQuiet } from "../../../../models/sandbox/live/sandboxRestart";
import { setSwapPolicy } from "./devRebuildLevers";
import { type DevRebuildRun, fill, noteWait, reach, rebuildRunning } from "./devRebuildRun";
import { stageStart } from "./devRebuildStages";

// RESTART NOW, ANSWERED BY THE PRESS. A held gate is let through by removing its hold file; the gate looks for it every
// two seconds and the log is read every four, and only then did anything on screen move. The toast's button stood
// unchanged for those seconds and was pressed again and again. So the press is the answer: the hold ends on this page
// at once, the restart step begins, and the restart is claimed from the press (sandboxRestart.ts `fromPress`), so the
// lane says the sandbox is restarting before it actually drops (the run's own mark says so only once it is quiet). What
// the run looked like before is kept, so a refusal puts the held gate and its button back, as a hold is put back
// (devRebuildLevers.ts setHold).

// How long a press stands for the gate's own word: a gate still holding well past its look and the next read never took
// the press (another window held it again, or the release was turned away unseen), and the run says it waits again.
const PRESS_HEARD_WITHIN_MS = 30_000;

// allow(module-state): the press outlives the card or toast it was made on, as the run it moves does (useDevRebuild.ts)
const presses = new Map<string, () => void>();
// allow(module-state): what each press changed, kept until the gate speaks, for a refusal to put back
const beforePress = new Map<string, Partial<DevRebuildRun>>();

/** The restart a press claims: the sandbox the run's own mark was laid for, and the words its silence is said in. */
export interface PressedRestart {
    readonly sandbox: string | undefined;
    readonly quiet: RestartQuiet;
}

const claim = (slug: string, { sandbox, quiet }: PressedRestart): void => {
    if (presses.has(slug) || sandbox === undefined) {
        return;
    }
    presses.set(slug, expectRestart({ sandbox, id: `dev-rebuild`, what: quiet.title, quiet, fromPress: true }));
};

/** Whether a press's claim on the restart stands, which already says everything the run's own claim would. */
export const pressClaimed = (slug: string): boolean => presses.has(slug);

/** Ends a press's claim on the restart: the run settled, a new one began, or the press was put back. */
export const unpress = (slug: string): void => {
    presses.get(slug)?.();
    presses.delete(slug);
    beforePress.delete(slug);
};

const unrelease = (run: DevRebuildRun, slug: string): void => {
    const before = beforePress.get(slug);
    unpress(slug);
    if (before !== undefined) {
        Object.assign(run, before);
    }
    run.releasedAt = undefined;
};

/**
 * Whether a gate the log reads as holding is one this browser already let through and that has not looked yet. Asked
 * on every read: the gate's own word that it let the swap through ends the press's standing (its claim on the restart
 * stays until the run settles), and a gate still holding past the window undoes the press.
 */
export const pressStands = (run: DevRebuildRun, slug: string, holding: boolean): boolean => {
    if (run.releasedAt === undefined) {
        return false;
    }
    if (!holding) {
        run.releasedAt = undefined;
        beforePress.delete(slug);
        return false;
    }
    if (Date.now() - run.releasedAt <= PRESS_HEARD_WITHIN_MS) {
        return true;
    }
    unrelease(run, slug);
    return false;
};

/**
 * Draws a held gate as let through, before its own word says so: by a press here, or by the sandbox itself once no agent
 * is mid-turn (it says so a few seconds before it goes). Nothing for a gate not holding, or let through already.
 */
export const gateLetThrough = (slug: string, run: DevRebuildRun, restart: PressedRestart): void => {
    if (run.releasedAt !== undefined || !rebuildRunning(run.phase) || !run.waiting) {
        return;
    }
    const { waiting, waitingSince, waits, stage, stageAt, fraction, detail, layers } = run;
    beforePress.set(slug, { waiting, waitingSince, waits, stage, stageAt: { ...stageAt }, fraction, detail, layers });
    noteWait(run, false);
    run.releasedAt = Date.now();
    if (reach(run, `swap`)) {
        fill(run, stageStart(`swap`));
    }
    claim(slug, restart);
};

/**
 * Lets the restart through. A gate holding is let through from the press, before the machine has answered, and put back
 * if it refuses; a gate not holding yet only has its timing changed, as any pick of it does. Answers the refusal's
 * sentence, or undefined when it took.
 */
export const releaseGate = async (slug: string, run: DevRebuildRun, hostId: string, restart: PressedRestart): Promise<string | undefined> => {
    if (run.releasedAt !== undefined) {
        return undefined;
    }
    if (!rebuildRunning(run.phase) || !run.waiting) {
        return setSwapPolicy(slug, run, hostId, `built`);
    }
    gateLetThrough(slug, run, restart);
    const refused = await setSwapPolicy(slug, run, hostId, `built`, t(`sandbox.useDevRebuild.restartNotLetThrough`));
    // Only while the press still stands: a gate that has spoken since, or a run that ended, said its own word.
    if (refused !== undefined && run.releasedAt !== undefined) {
        unrelease(run, slug);
    }
    return refused;
};
