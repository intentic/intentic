import { SANDBOX_RECOVERY_DAYS as RECOVERY_DAYS, type SandboxSummary } from "@intentic/api-contract";
import { type NoticeModel, noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { shallowReactive } from "vue";
import { beginDeviceWork } from "../../../../models/sandbox/devices/deviceWork";
import { manageDeviceSandbox } from "../../../../models/sandbox/devices/useDevices";
import { askRemoveSandbox, closeRemoveSandbox, removeSandboxAsked } from "../../../../models/sandbox/removal/removeSandbox";
import { connectedByAddress } from "../../../../models/sandbox/removal/connectedByAddress";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { dismissOperation, startOperation } from "../../../../workbench/operations/operations";
import type { MachineDoor } from "../../live/sandboxDoors";
import { enterStep, expectedMs, finishStep, REMOVAL_GIVE_UP_MS, removalKey, type RemovalProgress, type RemovalStep, startProgress, stepsLeft } from "./removalPlan";

// A REMOVAL, FROM THE END OF ITS COUNTDOWN TO HOW IT ENDED, run where no dialog can take it along: the countdown's end
// (models/sandbox/removal/removeSandbox.ts) starts it, or a retry from the dialog, and its end is said where the reader is. The
// dialog (RemoveSandboxDialog.vue) asks, counts down and draws the run; it is the window's one dialog, but it can still go
// (the shell left once the last sandbox is gone), and nothing here waits on it.

/** What one run removes: the row, its steps and those already done, and where the container out there is deleted. */
export interface RemovalPlan {
    readonly row: SandboxSummary;
    readonly steps: readonly RemovalStep[];
    readonly done: readonly RemovalStep[];
    readonly door: MachineDoor | undefined;
    readonly slug: string | undefined;
}

/** What a run reaches beyond the sandbox: the account row's drop, the sandbox on screen, and Recently deleted. */
export interface RemovalSeams {
    /** Drops the account row, as the switcher does it (a member's leave first, and where to go with none left). */
    readonly removeRow: (row: SandboxSummary) => Promise<void>;
    /** The sandbox on screen, whose own daemon carries a relay with no `at`. */
    readonly onScreen: () => string | undefined;
    readonly openDeleted: () => void;
}

/** Where a removal deletes, as it was when it began: a container a run already put away is no longer listed there. */
export interface RemovalDoor {
    readonly door: MachineDoor | undefined;
    readonly slug: string | undefined;
}

// allow(module-state): where each removal in this window deletes, for its retry, read by the dialog shown again on it
const doors = shallowReactive(new Map<string, RemovalDoor>());

/** Where the removal of `id` deletes, as it was when it began; undefined before one began here. */
export const removalDoorOf = (id: string | undefined): RemovalDoor | undefined => (id === undefined ? undefined : doors.get(id));

const deleteThere = async (row: SandboxSummary, door: MachineDoor, slug: string, seams: RemovalSeams, line: (text: string) => void): Promise<void> => {
    const doing = t(`sandbox.deviceOps.workingRemove`, { name: row.name });
    // The machine's card and the Devices tile carry it while the reader looks elsewhere.
    const endMark = beginDeviceWork({
        machine: door.machineKey,
        sandboxes: [row.id],
        doing,
        what: t(`sandbox.deviceOps.doingOn`, { doing, machine: door.machineLabel }),
    });
    try {
        // Carried by the door itself where it can (this computer, through the app, from a local window), else by whichever
        // of the owner's sandboxes reaches that machine. When that is the box being deleted, its daemon dies relaying the
        // call, so the stream ends instead of answering; that is the removal landing, and only a refusal the device sent
        // still counts as a failure.
        await (door.carry?.(slug) ??
            manageDeviceSandbox(door.hostId, slug, `remove`, {
                severing: door.severs,
                at: door.relay === seams.onScreen() ? undefined : door.relay,
                onLine: line,
            }));
    } finally {
        endMark();
    }
};

// One step of a plan: the container out there, or the account row.
const runStep = async (plan: RemovalPlan, step: RemovalStep, seams: RemovalSeams, line: (text: string) => void): Promise<void> => {
    if (step === `account`) {
        await seams.removeRow(plan.row);
        return;
    }
    if (plan.door === undefined || plan.slug === undefined) {
        throw new Error(t(`sandbox.removeSandbox.machineGone`));
    }
    await deleteThere(plan.row, plan.door, plan.slug, seams, line);
};

// The app's sentence for a step that failed: whose step it was, in the reader's words.
const failedSentence = (plan: RemovalPlan, step: RemovalStep): string => {
    if (step === `device`) {
        return t(`sandbox.sandboxSwitcher.couldntDeleteThere`, { machine: plan.door?.machineLabel ?? `` });
    }
    if (connectedByAddress(plan.row)) {
        return t(`sandbox.removeSandbox.couldntDisconnect`, { name: plan.row.name });
    }
    return plan.row.tier === `owner`
        ? t(`sandbox.removeSandbox.couldntRemove`, { name: plan.row.name })
        : t(`sandbox.removeSandbox.couldntLeave`, { name: plan.row.name });
};

// How it ended, said once: a receipt with the way to Recently deleted, or (with the dialog shut or on another sandbox)
// the failure where the reader is, with the way back to the retry.
const announce = (row: SandboxSummary, outcome: { readonly state: string; readonly failure: NoticeModel | undefined }, seams: RemovalSeams): void => {
    const watching = removeSandboxAsked.value?.id === row.id;
    // A disconnected row is no sandbox put away: nothing waits in Recently deleted, and it comes back by connecting again.
    const disconnected = connectedByAddress(row);
    const ownRow = row.tier === `owner` && !disconnected;
    const { report } = useNotifications();
    if (outcome.state === `done`) {
        if (watching) {
            closeRemoveSandbox();
        } else {
            // Nobody will open a dialog on a row that is gone, so the run is put away here rather than on the next open.
            dismissOperation(removalKey(row.id));
        }
        report({
            tone: `done`,
            title: disconnected
                ? t(`sandbox.removeSandbox.disconnected`, { name: row.name })
                : ownRow
                  ? t(`sandbox.removeSandbox.removed`, { name: row.name })
                  : t(`sandbox.removeSandbox.left`, { name: row.name }),
            detail: ownRow ? t(`sandbox.removeSandbox.removedDetail`, { count: RECOVERY_DAYS }, RECOVERY_DAYS) : undefined,
            actions: ownRow ? [{ label: t(`sandbox.removeSandbox.openDeleted`), run: seams.openDeleted }] : undefined,
        });
        return;
    }
    if (!watching && outcome.failure !== undefined) {
        report({
            tone: `problem`,
            title: outcome.failure.title,
            detail: outcome.failure.detail,
            actions: [{ label: t(`shell.operations.show`), run: () => askRemoveSandbox(row) }],
        });
    }
};

/**
 * Runs what is left of `plan` as the sandbox's one removal (`removalKey`), then says how it ended. Every step is safe to
 * ask for twice (removalPlan.ts), so a retry runs what is left and nothing else. A start while one runs does nothing.
 */
export const runRemoval = async (plan: RemovalPlan, seams: RemovalSeams): Promise<void> => {
    const { row } = plan;
    doors.set(row.id, { door: plan.door, slug: plan.slug });
    let at: RemovalStep = plan.steps[0] ?? `account`;
    const left = stepsLeft(plan);
    const begun = (): RemovalProgress => startProgress(plan.steps, plan.done, Date.now());
    const outcome = await startOperation<void, NoticeModel, RemovalProgress>(removalKey(row.id), {
        what: connectedByAddress(row)
            ? t(`sandbox.removeSandbox.disconnecting`, { name: row.name })
            : row.tier === `owner`
              ? t(`sandbox.removeSandbox.removing`, { name: row.name })
              : t(`sandbox.removeSandbox.leaving`, { name: row.name }),
        progress: begun(),
        expectedMs: expectedMs(left),
        giveUpMs: left.includes(`device`) ? REMOVAL_GIVE_UP_MS : undefined,
        // Said by announce(), in the reader's own place whether the dialog is open or not.
        quiet: true,
        failed: (error) => noticeFrom(error, failedSentence(plan, at)),
        task: async (report) => {
            for (const step of left) {
                at = step;
                report.progress((previous) => enterStep(previous ?? begun(), step, Date.now()));
                await runStep(plan, step, seams, report.line);
                report.progress((previous) => finishStep(previous ?? begun(), step));
            }
        },
    });
    if (outcome !== undefined) {
        announce(row, outcome, seams);
    }
};
