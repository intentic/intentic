import type {
    IntenticOsChannel,
    IntenticOsGraphicsDriver,
    IntenticOsStatus,
    IntenticOsUpdateCheck,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { t } from "@intentic/ui/i18n";
import { ref, shallowRef } from "vue";
import { track } from "../../analytics";
import { revealLog } from "../../desktop";
import {
    osChannel,
    osDisplaylink,
    osGraphics,
    osReboot,
    osRebootToRecovery,
    osRollback,
    osShowRecoveryKey,
    osShutdown,
    osStatus,
    osUpdate,
    osUpdateCheck,
    type OsRunEnd,
    type OsRunEvent,
    type OsVerb,
} from "../../desktopOs";
import { endOf, foldRun, restartOf, startRun, waitingOf, waitingVersionOf, type OsRunProgress } from "./systemCard";

// THIS SYSTEM (src-tauri/src/os.rs runs the OS's own `ic os`): what Intentic OS says of itself, read when a window
// starts, when System settings opens or gets the keyboard back, and after every change; and the changes the reader makes
// there (../../systemSettings/), each asked about first in the window itself (`osQuestion`) where it takes this computer
// down or changes what its next boot runs. Every window hears every change's lines (`desktop://os-run`), whichever started
// it. On a computer that is not Intentic OS there is nothing here.

/** What ic last said of this system; undefined on a computer that is not Intentic OS, and until ic has said. */
export const osState = ref<IntenticOsStatus | undefined>(undefined);
/** A change under way: this window's own, or one another window started. */
export const osRun = ref<OsRunProgress | undefined>(undefined);
/** How the last change this window followed ended, until the reader puts it away or another begins. */
export const osRunEnd = ref<OsRunEnd | undefined>(undefined);
/** A change this window asked for that never ran (the OS's ic missing), in the app's words. */
export const osRunError = ref<string | undefined>(undefined);
/** What the last check for updates found. */
export const osCheck = ref<IntenticOsUpdateCheck | undefined>(undefined);
export const osChecking = ref(false);
export const osCheckError = ref<string | undefined>(undefined);
/** The transcript of a change that did not finish, in the machine's own file manager. */
export const showOsLog = (path: string): void => {
    revealLog(path).catch((error) => console.error(`[device] the system change's log could not be shown:`, error));
};

/* Only the newest read writes: an answer from before a change ended would put the old state back on screen. */
let reads = 0;

/** Ask ic again what this system is. No answer (ic did not answer this once) leaves what was last known. */
export const loadOs = async (): Promise<void> => {
    reads += 1;
    const read = reads;
    let status: IntenticOsStatus | null;
    try {
        status = await osStatus();
    } catch (error) {
        console.error(`[device] this system's status could not be read:`, error);
        return;
    }
    if (read !== reads) {
        return;
    }
    osState.value = status ?? undefined;
};

// The verb of this window's own change once its answer is in: what is still on its way of that run (its last lines, its
// exit) says nothing the answer did not, and must not put a finished run back on screen. A run's `started` clears it.
let answered: OsVerb | undefined;

/** One moment of a change, from whichever window started it (`desktop://os-run`). */
export const hearOsRun = (event: OsRunEvent): void => {
    if (event.kind === `started`) {
        answered = undefined;
        osRunEnd.value = undefined;
        osRunError.value = undefined;
    } else if (event.verb === answered) {
        if (event.kind === `exit`) {
            answered = undefined;
        }
        return;
    }
    const end = endOf(event);
    osRun.value = foldRun(osRun.value, event);
    if (end !== undefined) {
        osRunEnd.value = end;
        // Skip spawning `ic os status` when the computer is already going down.
        if (!(end.outcome === `done` && end.apply)) {
            void loadOs();
        }
    }
};

/** What is asked before a change that takes this computer down or changes what its next boot runs. */
export interface OsQuestion {
    readonly title: string;
    readonly body: string;
    /** The press that says yes, named for what it does. */
    readonly ok: string;
    /** What it does cannot be undone from here. */
    readonly destructive?: boolean;
    readonly answer: (yes: boolean) => void;
}

/** The question on screen, which System settings draws; none while nothing is asked. */
export const osQuestion = shallowRef<OsQuestion | undefined>(undefined);

/** Put a question up, and what the reader said to it (this file's, power.ts's before a sleep, and a sandbox's verbs'). A second one asked meanwhile answers the first with a no. */
export const agreed = (question: Omit<OsQuestion, `answer`>): Promise<boolean> =>
    new Promise((resolve) => {
        osQuestion.value?.answer(false);
        osQuestion.value = {
            ...question,
            answer: (yes) => {
                osQuestion.value = undefined;
                resolve(yes);
            },
        };
    });

/**
 * Run one change, once the reader says yes where there is a `question`. Minutes long for a download: the window follows
 * its lines. Two at once are the app's to refuse, which it answers as `busy`, whichever window asked.
 */
const change = async (
    verb: OsVerb,
    apply: boolean,
    ask: () => Promise<OsRunEnd>,
    question?: Omit<OsQuestion, `answer`>,
    channel?: IntenticOsChannel,
): Promise<void> => {
    if (osRun.value !== undefined) {
        return;
    }
    // Asked again after the answer: another window may have started a change while the question was up.
    if (question !== undefined && (!(await agreed(question)) || osRun.value !== undefined)) {
        return;
    }
    osRunEnd.value = undefined;
    osRunError.value = undefined;
    const mine = startRun(verb, apply, channel);
    osRun.value = mine;
    const startedAt = Date.now();
    let end: OsRunEnd | undefined;
    let failure: string | undefined;
    try {
        end = await ask();
    } catch (error) {
        failure = String(error);
    }
    // Outcomes and a duration: never a line of what ic said.
    track(`desktop_os_change`, { verb, apply, outcome: end?.outcome ?? `failed`, seconds: Math.round((Date.now() - startedAt) / 1000) });
    if (end?.ran === false && osRun.value !== mine) {
        // Refused because another change ran: that one goes on, as this window's reading of it.
        osRunEnd.value = end;
        return;
    }
    if (end?.ran === true && osRun.value !== undefined) {
        answered = verb;
    }
    osRun.value = undefined;
    osRunEnd.value = end;
    osRunError.value = failure;
    // Skip spawning `ic os status` when the computer is already going down.
    if (!(end?.outcome === `done` && end.apply)) {
        await loadOs();
    }
};

/** What restarting comes to, in the reader's words: into a staged update, into the version before, or as it is. */
const restartWords = (status: IntenticOsStatus | undefined): string => {
    const version = status === undefined ? undefined : waitingVersionOf(status);
    switch (status === undefined ? undefined : waitingOf(status)) {
        case `update`:
            return t(`desktop.os.confirm.restartUpdate`);
        case `rollback`:
            return version === undefined ? t(`desktop.os.confirm.restartRollback`) : t(`desktop.os.confirm.restartRollbackTo`, { version });
        default:
            return t(`desktop.os.restartNote`);
    }
};

/** Restart this computer, into what waits for its next boot where something does: every sandbox restarts with it, its
 *  turns resumed after. */
export const restartOs = (): Promise<void> => {
    const status = osState.value;
    const question = { title: t(`desktop.os.confirm.restartTitle`), body: restartWords(status), ok: t(`desktop.os.confirm.restart`) };
    return status !== undefined && restartOf(status) === `applyUpdate`
        ? change(`update`, true, () => osUpdate(true), question)
        : change(`reboot`, true, osReboot, question);
};

/** Restart into the menu that repairs this computer (another version, the disk's check, the screen settings it came with),
 *  once the reader says yes. */
export const restartToRecovery = (): Promise<void> =>
    change(`recovery`, true, osRebootToRecovery, {
        title: t(`desktop.os.confirm.recoveryTitle`),
        body: t(`desktop.os.confirm.recovery`),
        ok: t(`desktop.os.confirm.restart`),
    });

/** Why the disk's recovery key could not be put on the screen, in ic's words. */
export const osKeyError = ref<string | undefined>(undefined);

/** Put the disk's recovery key on this computer's own screen, until the reader has kept it or left that screen. */
export const showRecoveryKey = async (): Promise<void> => {
    osKeyError.value = undefined;
    try {
        await osShowRecoveryKey();
    } catch (error) {
        osKeyError.value = String(error);
        return;
    }
    await loadOs();
};

/** Turn this computer off, once the reader says yes. */
export const shutDownOs = (): Promise<void> =>
    change(`shutdown`, true, osShutdown, {
        title: t(`desktop.os.confirm.shutDownTitle`),
        body: t(`desktop.os.confirm.shutDown`),
        ok: t(`desktop.os.settings.shutDown`),
    });

/** Download the newer version a check found and stage it for the next boot. Nothing restarts, so nothing is asked. */
export const downloadOsUpdate = (): Promise<void> => change(`update`, false, () => osUpdate(false));

/** Queue the previous version for the next boot, once the reader says yes. Nothing restarts yet. */
export const rollBackOs = (): Promise<void> => {
    const version = osState.value?.rollback?.version ?? undefined;
    return change(`rollback`, false, () => osRollback(false), {
        title: version === undefined ? t(`desktop.os.confirm.rollbackTitle`) : t(`desktop.os.confirm.rollbackTitleTo`, { version }),
        body: t(`desktop.os.confirm.rollback`),
        ok: t(`desktop.os.confirm.rollBack`),
    });
};

/** Stage this edition from the other channel for the next boot, once the reader says yes. */
export const switchOsChannel = (channel: IntenticOsChannel): Promise<void> =>
    change(
        `channel`,
        false,
        () => osChannel(channel),
        {
            title: t(`desktop.os.confirm.channelTitle.${channel}`),
            body: t(`desktop.os.confirm.channel.${channel}`),
            ok: t(`desktop.os.confirm.switch`),
        },
        channel,
    );

/** Use this driver for the older NVIDIA card from the next restart on. Its row says so at once and one press takes it back, so
 *  nothing is asked. */
export const useGraphicsDriver = (driver: IntenticOsGraphicsDriver): Promise<void> => change(`graphics`, false, () => osGraphics(driver));

/** Accept Synaptics' agreement and have its program for docks fetched, or take it away again. Nothing else is asked: the press
 *  stands beside the agreement, and another one undoes it. */
export const useDockScreens = (accept: boolean): Promise<void> => change(`displaylink`, false, () => osDisplaylink(accept));

/** Ask the image's registry whether a newer version is out on this channel. Downloads nothing. */
export const checkOsUpdate = async (): Promise<void> => {
    if (osChecking.value) {
        return;
    }
    osChecking.value = true;
    osCheckError.value = undefined;
    try {
        osCheck.value = await osUpdateCheck();
    } catch (error) {
        osCheck.value = undefined;
        osCheckError.value = String(error);
    } finally {
        osChecking.value = false;
    }
};

/** Put away how the last change ended. */
export const dismissOsRun = (): void => {
    osRunEnd.value = undefined;
    osRunError.value = undefined;
};
