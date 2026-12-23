import type { AnnounceRefusal, BootReport, HostedStatus } from "@intentic/api-contract";
import { t } from "@intentic/ui/i18n";
import { sellsPlans } from "../../app/environments/nativeApp";

// Decides what the hosted wait is waiting on, from three sources in boot order: machine power state (from the
// provider), the daemon's own report of its public address, and a platform refusal of a check-in, each covering
// the blind spot of the one before. A wait that knows nothing falls back to a plain spinner; never states what
// is not established.

// Steps in boot order. `done` never reverts: a machine reporting `stopping` mid-boot is Fly replacing it, not the
// wait un-happening.
export type WaitStep = "machine" | "booting" | "connecting" | "ready";

export interface WaitStepView {
    readonly key: WaitStep;
    readonly label: string;
    // "done", passed; "active", where the wait is right now; "todo", not reached.
    readonly state: "done" | "active" | "todo";
}

const waitSteps = (): readonly { key: WaitStep; label: string }[] => [
    { key: `machine`, label: t(`setup.hostedWait.startingMachine`) },
    { key: `booting`, label: t(`setup.hostedWait.startingSandbox`) },
    { key: `connecting`, label: t(`setup.hostedWait.puttingOnInternet`) },
    { key: `ready`, label: t(`setup.hostedWait.ready`) },
];

// A machine built to order spends its first boot pulling the sandbox image. Naming that stage keeps the same
// minutes from reading as a hang.
const coldSteps = (steps: readonly { key: WaitStep; label: string }[]): readonly { key: WaitStep; label: string }[] =>
    steps.map((step) => (step.key === `machine` ? { ...step, label: t(`setup.hostedWait.startingMachineDownloadingSandbox`) } : step));

// `remedy` is always present, never a diagnosis with no next move. `action` is `remake` for a sandbox that never
// checked in (bad address baked in), `reboot` for one that has files and only needs restarting, `none` where
// starting it again is the one thing that cannot help, since the platform has already refused to.
export interface WaitFailure {
    readonly problem: string;
    readonly remedy: string;
    readonly action: "remake" | "reboot" | "none";
    // The platform's decision, where it is one: spent hours are answered with a bigger plan (AddSandboxRun.vue).
    readonly refusal?: WakeRefusal;
}

// The two shapes the platform refuses to start a machine in (sandbox.wake: PAYMENT_REQUIRED, FORBIDDEN). Each is a
// decision, not a fault, so neither may be narrated as a machine that won't come up.
export type WakeRefusal = "hours" | "suspended";

// Built when read, so the sentences follow the language picked after boot.
const refused = (): Record<WakeRefusal, WaitFailure> => ({
    // The hours may be the account's free ones or the machine's own month on its paid plan; the refusal does not say
    // which, so the sentence names neither.
    hours: {
        problem: t(`setup.hostedWait.hoursProblem`),
        remedy: sellsPlans() ? t(`setup.hostedWait.hoursRemedy`) : t(`setup.hostedWait.hoursRemedyNoPlans`),
        action: `none`,
        refusal: `hours`,
    },
    suspended: {
        problem: t(`setup.hostedWait.suspendedProblem`),
        remedy: t(`setup.hostedWait.suspendedRemedy`),
        action: `none`,
    },
});

export interface HostedWaitView {
    readonly steps: readonly WaitStepView[];
    // Set once something has failed; the card shows this instead of the step list, never both.
    readonly failure: WaitFailure | undefined;
    // Estimate from the machine's origin (warm: seconds, cold: minutes), plus elapsed time past a minute.
    readonly note: string;
    // Whether the sandbox is confirmed reachable; undefined means it hasn't said (old image, non-probing lane).
    readonly reachable: boolean | undefined;
    // Whether the daemon's boot chain has not yet converged; false when it reports nothing (older images).
    readonly booting: boolean;
    // The workspace can be opened: the daemon proved its own address answers, its boot chain converged, and nothing
    // failed. The only reading that opens it before HAND_OVER_CEILING_MS (useRegistryWatch.ts).
    readonly ready: boolean;
    // Waited past HAND_OVER_CEILING_MS with nothing failed: a daemon that has checked in is handed over anyway, and the
    // workspace's own connecting state carries on retrying (connectionNotice.ts, justSetUp.ts).
    readonly overdue: boolean;
}

export interface HostedWaitInput {
    // The machine as the provider reports it, `unknown` when the platform cannot ask, which is not a failure.
    readonly machine: HostedStatus[`machine`] | undefined;
    // The daemon's own last word, null until it has one.
    readonly boot: BootReport | null;
    // The last check-in we refused and why, null in the ordinary case of never having refused one.
    readonly refusal: AnnounceRefusal | null;
    // Whether the daemon has ever checked in (`lastSeenAt` exists); distinguishes silent from unreachable.
    readonly announced: boolean;
    // Machine origin: warm pool (seconds) or built to order (minutes, image pull); undefined keeps the old estimate.
    readonly warm: boolean | undefined;
    // Elapsed wait time; only escalates an otherwise-progressing wait, never invents a diagnosis on its own.
    readonly waitedMs: number;
    // How long the CURRENT down reading has held, 0 whenever the machine last read as anything else. The hosted
    // lane keeps this clock (flow/useHostedLane.ts), since a pure view of one poll cannot tell a stop from a transition.
    readonly downForMs: number;
    // Whether a start this page asked for is in flight. A machine somebody is already starting is not a machine
    // that won't come up, so no verdict is passed over one.
    readonly waking: boolean;
    // Why the platform refused to start it, when it did. A decision somebody made, so it ends the wait at once
    // rather than waiting out a clock that could only mislabel it.
    readonly wakeRefusal: WakeRefusal | undefined;
}

const MINUTE_MS = 60_000;
// Long enough that a cold first boot isn't accused of being broken; applies only when nothing better is known.
const SILENT_MS = 3 * MINUTE_MS;
// The daemon's give-up window (reach-report.ts REACH_GIVE_UP_MS), for a probe still `checking` or silent about retrying.
const UNREACHABLE_MS = 5 * MINUTE_MS;
// When a probe that keeps failing starts being quoted under the steps: long enough that a boot's ordinary first
// misses are never narrated, short enough that nobody watches a bare spinner for the whole give-up window.
const PROBE_LOUD_MS = MINUTE_MS;
// When each origin's promise is spent, and the note turns to reassurance: warm past ~1 min, cold past its range.
const WARM_SPENT_MS = 90_000;
const COLD_SPENT_MS = 5 * MINUTE_MS;
// Ceiling for a stuck machine: SILENT_MS never fires while the provider reports `starting`/`created`.
const MACHINE_STUCK_MS = 10 * MINUTE_MS;
// How long the card holds a sandbox that has checked in but not yet proven it can be reached. Handing over on a bare
// check-in opened an editor reading "Offline" and "Finish setup" over a machine sixteen seconds old (UX review
// 2026-10-18, F02); holding forever would trap a sandbox whose image never reports reachability (older images).
export const HAND_OVER_CEILING_MS = 2 * MINUTE_MS;
// When the card says, in words, what the connecting step is waiting for.
const CONNECTING_LOUD_MS = 20_000;

/* WHAT THE SANDBOX ITSELF IS SAYING, while it is still saying it. */
const stillTrying = (input: HostedWaitInput, inFor: string): string | undefined => {
    const detail = input.boot?.reach === `unreachable` ? input.boot.detail : undefined;
    return detail === undefined || input.waitedMs < PROBE_LOUD_MS ? undefined : t(`setup.hostedWait.stillTrying`, { prefix: inFor, detail });
};

// Note under the step list. The estimate comes from the machine's origin, never the clock; the clock only tracks
// how much of that promise is spent.
const noteFor = (input: HostedWaitInput): string => {
    const { warm, waitedMs } = input;
    const minutes = Math.floor(waitedMs / MINUTE_MS);
    const inFor = minutes >= 1 ? `${t(`setup.hostedWait.minutesIn`, { minutes })} ` : ``;
    const failing = stillTrying(input, inFor);
    if (failing !== undefined) {
        return failing;
    }
    if (warm === false) {
        return waitedMs > COLD_SPENT_MS ? t(`setup.hostedWait.coldLong`, { prefix: inFor }) : t(`setup.hostedWait.coldBuilding`, { prefix: inFor });
    }
    // Warm and unknown share the same promise: a stamp not yet read behaves like the old, origin-less estimate.
    return waitedMs > WARM_SPENT_MS ? t(`setup.hostedWait.warmLong`, { prefix: inFor }) : t(`setup.hostedWait.warmUsual`);
};

// States meaning the machine won't come up on its own: `failed` outright, or sitting `stopped`/`destroyed`.
const DEAD_MACHINE = new Set([`stopped`, `suspended`, `destroying`, `destroyed`, `failed`]);

/* A downward hosted reading is the snapshot every boot starts from. */
export const machineIsDown = (machine: HostedStatus[`machine`] | undefined): boolean =>
    machine === `gone` || (machine !== undefined && DEAD_MACHINE.has(machine));

// The down states a plain start still fixes: the machine and its disk are there, nobody is tearing them down. A
// machine mid-teardown, or gone from the provider, needs a replacement instead, which is the button's job.
const STARTABLE = new Set([`stopped`, `suspended`, `failed`]);

/* Whether a stopped machine is one the page may simply start again, instead of telling its reader it stopped. */
export const machineStartable = (machine: HostedStatus[`machine`] | undefined): boolean => machine !== undefined && STARTABLE.has(machine);

// How long a down reading must hold to be a verdict. The page reads the provider every 12s, so this is three
// or four consecutive answers — long enough that no transition survives it, short enough that a machine that
// really is off is named inside a minute.
const DOWN_SETTLED_MS = 45_000;

const at = (steps: readonly { key: WaitStep; label: string }[], active: WaitStep): WaitStepView[] => {
    const index = steps.findIndex((step) => step.key === active);
    return steps.map((step, position) => ({
        ...step,
        state: position < index ? `done` : position === index ? `active` : `todo`,
    }));
};

// A failure and the step it happened at, the shape both readers below answer in.
type Stall = { readonly step: WaitStep; readonly failure: WaitFailure };

// Failures established by fact, not by elapsed time; they outrank every other reading, including a machine that
// looks like it's booting.
const finalFailure = (input: HostedWaitInput): Stall | undefined => {
    // Refusal outranks every other signal, which would otherwise narrate progress that can't happen.
    if (input.refusal !== null) {
        return {
            step: `connecting`,
            failure: {
                problem: t(`setup.hostedWait.wrongAddressProblem`, { announced: input.refusal.announced, expected: input.refusal.expected }),
                remedy: t(`setup.hostedWait.wrongAddressRemedy`),
                // The wrong address is baked into this machine; rebooting it would reproduce it.
                action: `remake`,
            },
        };
    }
    // A start the platform has refused is the one account of a stopped machine that outranks the provider's own
    // reading: the machine is down because somebody decided it stays down, and the reader can act on that.
    if (input.wakeRefusal !== undefined) {
        return { step: `machine`, failure: refused()[input.wakeRefusal] };
    }
    // Both readings below are the provider's, and neither is final until it has settled: see machineIsDown. A
    // start already in flight answers a down machine, so nothing is said about one while that start is running.
    if (input.waking || !machineIsDown(input.machine) || input.downForMs < DOWN_SETTLED_MS) {
        return undefined;
    }
    // Machine gone entirely, as final as a refusal; starting over means a new, empty machine.
    if (input.machine === `gone`) {
        return {
            step: `machine`,
            failure: {
                problem: t(`setup.hostedWait.goneProblem`),
                remedy: t(`setup.hostedWait.goneRemedy`),
                // `reboot`, not `remake`: restart replaces a gone machine; `remake` refuses anything that has ever
                // connected.
                action: `reboot`,
            },
        };
    }
    // Settled stopped or failed, and not coming back on its own; nothing inside the box can fix that.
    return {
        step: `machine`,
        failure: {
            problem: t(`setup.hostedWait.stoppedProblem`),
            remedy: t(`setup.hostedWait.stoppedRemedy`),
            action: `reboot`,
        },
    };
};

// Only a verdict once the daemon's window is spent; before that a tunnel is ordinarily still coming up.
// `checking` counts here too, once spent.
const unreachableFailure = (input: HostedWaitInput): Stall | undefined => {
    const failing = input.boot?.reach === `unreachable` || input.boot?.reach === `checking`;
    /* THE DAEMON'S OWN GIVE-UP OUTRANKS THIS PAGE'S CLOCK. */
    const spent = input.boot?.retrying === false || input.waitedMs > UNREACHABLE_MS;
    if (!failing || !spent) {
        return undefined;
    }
    return {
        step: `connecting`,
        failure: {
            problem: input.boot?.detail ?? t(`setup.hostedWait.unreachableProblem`),
            /* PROMISES NOTHING A RESTART CANNOT KEEP. */
            remedy: t(`setup.hostedWait.unreachableRemedy`),
            // Box and files are healthy; only the boot's networking half could need rerunning.
            action: `reboot`,
        },
    };
};

// Failures the clock decides, each windowed so a boot going fine is never accused of being stuck; reached only
// when nothing above already ended the wait.
const stalledFailure = (input: HostedWaitInput): Stall | undefined => {
    const unreachable = unreachableFailure(input);
    if (unreachable !== undefined) {
        return unreachable;
    }
    if (input.announced || input.boot !== null) {
        return undefined;
    }
    // Long silence stated plainly, not as failure: it may still arrive, and the machine keeps trying. Never said
    // over a machine currently reading down, whose first four words would be untrue.
    if (input.waitedMs > SILENT_MS && input.machine !== `starting` && input.machine !== `created` && !machineIsDown(input.machine)) {
        return {
            step: `booting`,
            failure: {
                problem: t(`setup.hostedWait.silentProblem`),
                remedy: t(`setup.hostedWait.keepsTryingRemedy`),
                action: `reboot`,
            },
        };
    }
    // Ceiling for `starting`/`created`, exempt from SILENT_MS as an ordinary cold pull; past double that it's stuck.
    if (input.waitedMs > MACHINE_STUCK_MS) {
        return {
            step: `machine`,
            failure: {
                problem: t(`setup.hostedWait.stuckProblem`),
                remedy: t(`setup.hostedWait.keepsTryingRemedy`),
                action: `reboot`,
            },
        };
    }
    return undefined;
};

// The daemon's own account of its chain, when it gave one and the chain is still running.
const converging = (input: HostedWaitInput): { readonly step: string | undefined } | undefined =>
    input.boot?.boot !== undefined && !input.boot.boot.ready ? { step: input.boot.boot.step } : undefined;

// The healthy readings, in order. Each is a fact somebody established, never elapsed time.
const healthyStep = (input: HostedWaitInput, reachable: boolean | undefined): WaitStep => {
    // A reachable box still converging its workspace still reads as booting to the reader.
    if (converging(input) !== undefined) {
        return `booting`;
    }
    if (reachable === true) {
        return `ready`;
    }
    // The daemon exists and is either testing its address or waiting for the tunnel to bind.
    if (input.boot !== null || input.announced) {
        return `connecting`;
    }
    return input.machine === `started` ? `booting` : `machine`;
};

// Running but not answering yet is the one step a reader sees no progress in, so it is said rather than spun; the
// sandbox's own words about a failing probe (`stillTrying`) say more, and keep the line once they speak.
const connectingNote = (input: HostedWaitInput, current: WaitStep): string | undefined =>
    current === `connecting` && input.waitedMs >= CONNECTING_LOUD_MS && stillTrying(input, ``) === undefined
        ? t(`setup.hostedWait.connectingNote`)
        : undefined;

export const hostedWaitView = (input: HostedWaitInput): HostedWaitView => {
    const reachable = input.boot === null ? undefined : input.boot.reach === `reachable`;
    const chain = converging(input);
    // Step labels are origin-first, clock-second; when the daemon names its step, the booting row echoes it.
    const origin = input.warm === false ? coldSteps(waitSteps()) : waitSteps();
    const steps =
        chain?.step === undefined
            ? origin
            : origin.map((step) =>
                  step.key === `booting` ? { ...step, label: t(`setup.hostedWait.startingSandbox2`, { step: chain.step }) } : step,
              );
    const note = noteFor(input);
    // Every clock below times a boot, and a start in flight is a boot about to begin: only what somebody
    // established (a refused check-in, a refused start) may speak over one.
    const stall = finalFailure(input) ?? (input.waking ? undefined : stalledFailure(input));
    const booting = chain !== undefined;
    if (stall !== undefined) {
        return { steps: at(steps, stall.step), note, failure: stall.failure, reachable, booting, ready: false, overdue: false };
    }
    const current = healthyStep(input, reachable);
    const ready = current === `ready` && !machineIsDown(input.machine);
    return {
        steps: at(steps, current),
        note: connectingNote(input, current) ?? note,
        failure: undefined,
        reachable,
        booting,
        ready,
        overdue: !ready && input.waitedMs >= HAND_OVER_CEILING_MS,
    };
};
