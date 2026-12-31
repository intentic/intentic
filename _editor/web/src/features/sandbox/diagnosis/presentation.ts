import type { HostCheck, HostReport } from "@intentic/api-contract";
import type { BootVitals, SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import { t } from "@intentic/ui/i18n";
import { type Progress, spanWords } from "../../../components/progress/progress";
import {
    ASLEEP_WAKE_PATIENCE_MS,
    type Diagnosis,
    FIXED_PATIENCE_MS,
    HOSTED_COLD_PATIENCE_MS,
    HOSTED_WARM_PATIENCE_MS,
    OWN_REDIAL_PATIENCE_MS,
    reportTime,
    RESTARTING_PATIENCE_MS,
    SILENT_PATIENCE_MS,
} from "./diagnose";

// WHAT A DIAGNOSIS SAYS, pure: one title, a sentence where there is a cause to tell, whether anything is still expected
// to happen by itself, and at most one thing to press, with anything else behind "other options". The words are the
// reader's: a cause they can do something about, or a wait they can stop worrying about — never a list of commands to
// choose from. A wait with no cause but itself (a wake, a restart, a reconnect) has a title and no sentence (2026-12-23):
// "your files are just as you left them" answered a worry nobody had until it was read.

// How long a sandbox may be busy before the reader is offered a restart, which ends the work it is busy with.
export const BUSY_RESTART_AFTER_MS = 5 * 60_000;
// Pressure above this share of the last ten seconds is worth naming as the reason it is slow.
const PRESSURE_WORTH_NAMING = 40;

// HOW LONG EACH WAIT USUALLY TAKES, told to the reader beside how long it has run (components/progress/ProgressMeter.vue). Each is
// what a healthy case takes, given what the machinery behind it does. Its patience, the point where the screen stops
// waiting and offers a way back, is diagnose.ts's own constant, so the time the words promise is the time it happens.
export const USUAL_MS = {
    // The probes are bounded at a few seconds each (probes.ts).
    checking: 10_000,
    // A daemon its netd restarts is back within half a minute.
    restarting: 30_000,
    // A hosted machine from the warm pool wakes in about twenty seconds; one built to order pulls its image first. What a
    // reader is shown of a wake is its own sandbox's pace (gates/wait/wakePace.ts), which starts from these.
    wakingWarm: 20_000,
    wakingCold: 2 * 60_000,
    // Asleep on its own machine (2026-10-19): the machine holds its ask open on the platform and hears a wake within a
    // second; the start, the tunnel and the boot took about five seconds on rog, and a machine whose ic or platform cannot
    // hold the ask yet polls every fifteen seconds, so twenty seconds covers both without calling either one late.
    asleep: 20_000,
    // A machine mending it: `ic`'s checks, and a fix such as starting Docker Desktop.
    mending: 2 * 60_000,
    // A machine that says it fixed it: the sandbox dials in within seconds of its container being up.
    fixed: 30_000,
    // A computer that restarted or woke redials within seconds.
    redial: 30_000,
    // The edge lets go of a tunnel whose far side went quiet after 45 s (tunnel `DEAD_AFTER`).
    silent: 45_000,
} as const;

// What a press does. `fix` is the command (or the desktop app's button) that runs `ic sandbox fix` on the machine.
export type DiagnosisAction = "restart-hosted" | "rollback-hosted" | "fix";

export type LinkState = "ok" | "down" | "working" | "unknown";

export interface ChainLink {
    readonly id: "device" | "network" | "machine" | "sandbox";
    readonly label: string;
    readonly state: LinkState;
}

// WHAT A WAIT WAITS FOR, which decides whether it speaks for itself. The sandbox waking (`wake`); it answering, for no
// reason worth more than its name (`answer`), which during a known wake IS the wake, seen halfway, and reads as one; or a
// cause of its own (`cause`), said whatever else is under way: this device's network, its machine mending it, a question
// asked in that machine's terminal.
export type Awaits = "wake" | "answer" | "cause";

export interface DiagnosisNotice {
    readonly title: string;
    // The cause, or what the reader needs to know to act; absent on a wait that is only itself.
    readonly body?: string | undefined;
    // Something is expected to happen by itself: the spinner, and the reason nothing is pressed.
    readonly waiting: boolean;
    readonly tone: "info" | "warning";
    readonly chain: readonly ChainLink[];
    readonly action: DiagnosisAction | undefined;
    readonly otherActions: readonly DiagnosisAction[];
    // The machine's own findings, worth listing: everything it did not find fine.
    readonly findings: readonly HostCheck[];
    // What the same report found fine, named in one line beside the findings: whether Docker, the disk, WSL answered is
    // the first thing a reader asks, and a report that checked them already knows.
    readonly passed: readonly HostCheck[];
    // Said the moment it is known rather than after the silence every outage is first given (availability.ts): a wait
    // with an ESTABLISHED cause, which a reader opening the app has no way to guess. A sandbox asleep, or a machine
    // reporting that it is starting it, explains a workspace that shows nothing yet; holding that back for half a
    // minute left the reader looking at what read as an empty or broken workspace until it woke.
    readonly sayAtOnce: boolean;
    // What a waiting notice waits for (gates/wait/waitReading.ts).
    readonly awaits: Awaits;
    // A wait's own clock: how long it has run, how long it usually takes, and when it stops being a wait. Absent where
    // nothing is expected to happen by itself, or where it waits on the reader.
    readonly wait?: Progress | undefined;
}

export interface PresentationInput {
    readonly diagnosis: Diagnosis;
    readonly name: string;
    readonly lane: "hosted" | "own";
    readonly owner: boolean;
    readonly canRollBack: boolean;
    // The visible part of the outage (gates/useVisibleOutage.ts), the clock most patience is measured on, and now.
    readonly outageMs: number;
    readonly now: number;
    // Hosted only: whether its machine comes warm from the pool, which decides how long a wake usually takes.
    readonly warm?: boolean | undefined;
    // This page asked the platform to start the sandbox's machine just now and the platform found it asleep (client/sandbox/
    // wake/wakeWindow.ts): its waking is established, whatever the provider's state read says by now.
    readonly woken?: boolean | undefined;
}

type Links = readonly [device: LinkState, network: LinkState, machine: LinkState, sandbox: LinkState];

const chainOf = (states: Links, machineLabel: string): ChainLink[] => [
    { id: `device`, label: t(`sandbox.diagnosis.linkDevice`), state: states[0] },
    { id: `network`, label: t(`sandbox.diagnosis.linkNetwork`), state: states[1] },
    { id: `machine`, label: machineLabel, state: states[2] },
    { id: `sandbox`, label: t(`sandbox.diagnosis.linkSandbox`), state: states[3] },
];

// A sandbox on this computer's own loopback: nothing lies between this page and it but this computer, so the chain is
// this computer, which is fine (the page runs on it), and the sandbox, which does not answer.
const localChain = (): ChainLink[] => [
    { id: `machine`, label: t(`sandbox.diagnosis.thisComputer`), state: `ok` },
    { id: `sandbox`, label: t(`sandbox.diagnosis.linkSandbox`), state: `down` },
];

// The edge a sandbox's address usually sits behind, named when the address itself is not known.
const INTENTIC_EDGE = `*.sbx.intentic.dev`;

// A hosted machine whose power state says nothing about a wake: up already, or not known.
const HOSTED_RUNNING: ReadonlySet<string> = new Set([`started`, `unknown`]);

const machineName = (input: PresentationInput, report: HostReport | undefined): string =>
    input.lane === `hosted` ? t(`sandbox.diagnosis.ourMachine`) : report?.machine ?? t(`sandbox.diagnosis.itsComputer`);

// Everything the machine did not find fine, the failures first.
const findingsOf = (report: HostReport): HostCheck[] => {
    const order = { fail: 0, fixing: 1, warn: 2 } as const;
    return report.checks
        .filter((check): check is HostCheck & { state: keyof typeof order } => check.state in order)
        .toSorted((a, b) => order[a.state] - order[b.state]);
};

// Everything the machine checked and found fine, in the order it checked them.
const passedOf = (report: HostReport): HostCheck[] => report.checks.filter((check) => check.state === `ok`);

// The report's two lists, as a notice carries them.
const checksOf = (report: HostReport): Pick<DiagnosisNotice, `findings` | `passed`> => ({ findings: findingsOf(report), passed: passedOf(report) });

/* WHAT A MACHINE THAT NEEDS A HAND IS WAITING FOR (2026-12-15). "It found something it can't fix by itself" was said of
a stuck engine ic restarts the moment someone says yes, so a reader who would have pressed once read that nothing could
be done (one waited 8 hours). The first failure's `fix` decides it: a yes, or a step only a person can take. */
const needsYouBody = (findings: readonly HostCheck[]): string =>
    findings[0]?.fix === `consent` ? t(`sandbox.diagnosis.machineNeedsYesBody`) : t(`sandbox.diagnosis.machineNeedsYouBody`);

// Why it is slow, when its netd says: the pressure that is highest, if it is high enough to be the reason.
const busyReason = (vitals: SandboxVitals | undefined): string | undefined => {
    const pressure = vitals?.pressure;
    if (pressure === null || pressure === undefined) {
        return undefined;
    }
    const top = Math.max(pressure.cpu, pressure.memory, pressure.io);
    if (top < PRESSURE_WORTH_NAMING) {
        return undefined;
    }
    if (pressure.cpu === top) {
        return t(`sandbox.diagnosis.busyCpu`);
    }
    return pressure.memory === top ? t(`sandbox.diagnosis.busyMemory`) : t(`sandbox.diagnosis.busyDisk`);
};

const notice = (
    fields: Pick<DiagnosisNotice, `title` | `waiting`> & Partial<Omit<DiagnosisNotice, `title` | `waiting` | `chain`>>,
    chain: ChainLink[],
): DiagnosisNotice => ({
    tone: fields.waiting ? `info` : `warning`,
    action: undefined,
    otherActions: [],
    findings: [],
    passed: [],
    sayAtOnce: false,
    awaits: `answer`,
    wait: undefined,
    ...fields,
    chain,
});

// The way back for a machine we run: a restart, and the version before the last change where the platform kept one.
const hostedWayBack = (input: PresentationInput, rollbackFirst: boolean): Pick<DiagnosisNotice, `action` | `otherActions`> => {
    if (rollbackFirst && input.canRollBack) {
        return { action: `rollback-hosted`, otherActions: [`restart-hosted`] };
    }
    return { action: `restart-hosted`, otherActions: input.canRollBack ? [`rollback-hosted`] : [] };
};

// A daemon that is up and has a step of its start that never ends is not busy: waiting changes nothing, a restart does.
const stuckNotice = (input: PresentationInput, boot: BootVitals, step: string, machine: string): DiagnosisNotice =>
    notice(
        {
            title: t(`sandbox.wait.stuckTitle`, { name: input.name }),
            body: t(`sandbox.wait.stuckFor`, { step, time: spanWords(boot.forS * 1000) }),
            waiting: false,
            tone: `warning`,
            sayAtOnce: true,
            otherActions: input.owner ? [input.lane === `hosted` ? `restart-hosted` : `fix`] : [],
        },
        chainOf([`ok`, `ok`, `ok`, `working`], machine),
    );

const busyNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "busy" }>, machine: string): DiagnosisNotice => {
    const boot = diagnosis.vitals?.boot;
    if (boot?.state === `stuck` && boot.step !== undefined) {
        return stuckNotice(input, boot, boot.step, machine);
    }
    const reason = busyReason(diagnosis.vitals);
    const long = diagnosis.longMs >= BUSY_RESTART_AFTER_MS;
    const body = long
        ? t(`sandbox.diagnosis.busyLong`, { minutes: Math.floor(diagnosis.longMs / 60_000) })
        : reason ?? t(`sandbox.diagnosis.busyBody`);
    const offer = long && input.owner ? [input.lane === `hosted` ? (`restart-hosted` as const) : (`fix` as const)] : [];
    // No usual length: how long it stays busy is the work's. Its owner is told when a restart is offered.
    const wait = { elapsedMs: diagnosis.longMs, giveUpMs: input.owner ? BUSY_RESTART_AFTER_MS : undefined };
    return notice(
        { title: t(`sandbox.diagnosis.busyTitle`, { name: input.name }), body, waiting: true, tone: `info`, otherActions: offer, wait },
        chainOf([`ok`, `ok`, `ok`, `working`], machine),
    );
};

/* A WAKE FROM SLEEP IS NOT A REPAIR (2026-11-17). `ic sandbox wakes` reports the start in the fix engine's stages, a
`fixing` while it runs and a `done` after, so a sandbox opened after a sleep read "Waking acme", then "rog is fixing
acme", then "rog fixed acme": a repair nobody needed, named between the sleep and the sandbox back. Its reports now say
`waking`, and it reads "Waking" throughout, on the asleep notice's clock so the meter carries on rather than restarting.
Only a start that failed reads otherwise, and it names the wake, not a fault found. */
const wakeNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "machine" }>): DiagnosisNotice => {
    const { report } = diagnosis;
    const machine = machineName(input, report);
    if (diagnosis.standing === `needs-you`) {
        return notice(
            {
                title: t(`sandbox.diagnosis.wakeFailedTitle`, { machine, name: input.name }),
                body: t(`sandbox.diagnosis.wakeFailedBody`),
                waiting: false,
                ...checksOf(report),
                action: input.owner ? `fix` : undefined,
            },
            chainOf([`ok`, `ok`, `down`, `unknown`], machine),
        );
    }
    const started = diagnosis.standing === `fixed`;
    // The diagnosis's own patience on the outage's clock: none while the machine is still starting it (its report goes
    // stale first), and FIXED_PATIENCE_MS from the word that it started.
    const left = FIXED_PATIENCE_MS - Math.max(0, input.now - reportTime(report));
    return notice(
        {
            title: t(`sandbox.diagnosis.asleepTitle`, { name: input.name }),
            waiting: true,
            awaits: `wake`,
            sayAtOnce: true,
            wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.asleep, giveUpMs: started ? input.outageMs + Math.max(0, left) : undefined },
        },
        chainOf(started ? [`ok`, `ok`, `ok`, `working`] : [`ok`, `ok`, `working`, `unknown`], machine),
    );
};

const machineNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "machine" }>): DiagnosisNotice => {
    const { report } = diagnosis;
    if (report.waking === true) {
        return wakeNotice(input, diagnosis);
    }
    const machine = machineName(input, report);
    const checks = checksOf(report);
    if (diagnosis.standing === `working`) {
        return notice(
            {
                title: t(`sandbox.diagnosis.machineWorkingTitle`, { machine, name: input.name }),
                body: report.doing ?? t(`sandbox.diagnosis.machineChecking`),
                waiting: true,
                ...checks,
                // The machine's own word, current: it is mending it.
                sayAtOnce: true,
                awaits: `cause`,
                wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.mending },
            },
            chainOf([`ok`, `ok`, `working`, `unknown`], machine),
        );
    }
    if (diagnosis.standing === `fixed`) {
        return notice(
            {
                title: t(`sandbox.diagnosis.machineFixedTitle`, { machine, name: input.name }),
                body: t(`sandbox.diagnosis.machineFixedBody`),
                waiting: true,
                // On the report's clock, not the outage's: the sandbox has this long from the word "fixed" to dial in.
                wait: { elapsedMs: Math.max(0, input.now - reportTime(report)), expectedMs: USUAL_MS.fixed, giveUpMs: FIXED_PATIENCE_MS },
            },
            chainOf([`ok`, `ok`, `ok`, `working`], machine),
        );
    }
    const asking = report.stage === `asking`;
    return notice(
        {
            title: asking ? t(`sandbox.diagnosis.machineAskingTitle`, { machine }) : t(`sandbox.diagnosis.machineNeedsYouTitle`, { machine, name: input.name }),
            body: asking ? (report.doing ?? t(`sandbox.diagnosis.machineAskingBody`)) : needsYouBody(checks.findings),
            waiting: asking,
            awaits: `cause`,
            ...checks,
            action: asking || !input.owner ? undefined : `fix`,
        },
        chainOf([`ok`, `ok`, `down`, `unknown`], machine),
    );
};

const notDialledNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "not-dialled" }>): DiagnosisNotice => {
    const machine = machineName(input, diagnosis.lastReport);
    if (diagnosis.patient) {
        return notice(
            {
                title: t(`sandbox.diagnosis.redialTitle`, { name: input.name }),
                waiting: true,
                wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.redial, giveUpMs: OWN_REDIAL_PATIENCE_MS },
            },
            chainOf([`ok`, `ok`, `unknown`, `unknown`], machine),
        );
    }
    return notice(
        {
            title: t(`sandbox.diagnosis.notConnectedTitle`, { name: input.name }),
            body: diagnosis.lastReport === undefined ? t(`sandbox.diagnosis.notConnectedBody`) : t(`sandbox.diagnosis.notConnectedHeardBefore`, { machine }),
            waiting: false,
            action: input.owner ? `fix` : undefined,
        },
        chainOf([`ok`, `ok`, `down`, `unknown`], machine),
    );
};

// Asleep on its own machine: this visit has asked for it back, which its keeper there does within a minute while that
// computer is on. Past that, the attended fix starts it (`ic sandbox fix` wakes a sleeping sandbox when a person asks).
const asleepNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "asleep" }>): DiagnosisNotice => {
    const machine = machineName(input, diagnosis.report);
    if (diagnosis.patient) {
        return notice(
            {
                title: t(`sandbox.diagnosis.asleepTitle`, { name: input.name }),
                waiting: true,
                awaits: `wake`,
                sayAtOnce: true,
                wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.asleep, giveUpMs: ASLEEP_WAKE_PATIENCE_MS },
            },
            chainOf([`ok`, `ok`, `working`, `unknown`], machine),
        );
    }
    return notice(
        {
            title: t(`sandbox.diagnosis.asleepStuckTitle`, { name: input.name }),
            body: t(`sandbox.diagnosis.asleepStuckBody`, { machine }),
            waiting: false,
            action: input.owner ? `fix` : undefined,
        },
        chainOf([`ok`, `ok`, `down`, `unknown`], machine),
    );
};

const silentNotice = (input: PresentationInput, patient: boolean, machine: string): DiagnosisNotice => {
    if (patient) {
        return notice(
            {
                title: t(`sandbox.diagnosis.silentTitle`, { name: input.name }),
                waiting: true,
                wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.silent, giveUpMs: SILENT_PATIENCE_MS },
            },
            chainOf([`ok`, `ok`, `unknown`, `unknown`], machine),
        );
    }
    const wayBack = !input.owner ? {} : input.lane === `hosted` ? hostedWayBack(input, false) : { action: `fix` as const };
    return notice(
        { title: t(`sandbox.diagnosis.stuckTitle`, { name: input.name }), body: t(`sandbox.diagnosis.stuckBody`), waiting: false, ...wayBack },
        chainOf([`ok`, `ok`, `unknown`, `down`], machine),
    );
};

const crashingNotice = (input: PresentationInput, restarts: number, machine: string): DiagnosisNotice => {
    const wayBack = !input.owner ? {} : input.lane === `hosted` ? hostedWayBack(input, true) : { action: `fix` as const };
    return notice(
        {
            title: t(`sandbox.diagnosis.crashingTitle`, { name: input.name }),
            body: restarts > 0 ? t(`sandbox.diagnosis.crashingBody`, { count: restarts }, restarts) : t(`sandbox.diagnosis.crashingBodyUncounted`),
            waiting: false,
            ...wayBack,
        },
        chainOf([`ok`, `ok`, `ok`, `down`], machine),
    );
};

const hostedDownNotice = (input: PresentationInput, diagnosis: Extract<Diagnosis, { kind: "hosted-down" }>, machine: string): DiagnosisNotice => {
    const wayBack = input.owner ? hostedWayBack(input, false) : {};
    return notice(
        {
            title: t(`sandbox.diagnosis.hostedDownTitle`, { name: input.name }),
            body: diagnosis.machine === `failed` ? t(`sandbox.diagnosis.hostedFailedBody`) : t(`sandbox.diagnosis.hostedStuckBody`),
            waiting: false,
            ...wayBack,
        },
        chainOf([`ok`, `ok`, `down`, `unknown`], machine),
    );
};

// A hosted wake: about twenty seconds from the warm pool, a few minutes for a machine built to order.
const wakingWait = (input: PresentationInput): Progress =>
    input.warm === false
        ? { elapsedMs: input.outageMs, expectedMs: USUAL_MS.wakingCold, giveUpMs: HOSTED_COLD_PATIENCE_MS }
        : { elapsedMs: input.outageMs, expectedMs: USUAL_MS.wakingWarm, giveUpMs: HOSTED_WARM_PATIENCE_MS };

export const presentDiagnosis = (input: PresentationInput): DiagnosisNotice => {
    const { diagnosis, name } = input;
    const machine = machineName(input, undefined);
    // A wait on this side's network: nothing here can say how long it lasts, only how long it has.
    const network = { elapsedMs: input.outageMs };
    switch (diagnosis.kind) {
        case `checking`:
            return notice(
                {
                    title: t(`sandbox.diagnosis.checkingTitle`, { name }),
                    waiting: true,
                    wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.checking },
                },
                [],
            );
        case `offline`:
            return notice(
                { title: t(`sandbox.diagnosis.offlineTitle`), body: t(`sandbox.diagnosis.offlineBody`, { name }), waiting: true, awaits: `cause`, wait: network },
                chainOf([`down`, `unknown`, `unknown`, `unknown`], machine),
            );
        case `platform-down`:
            return notice(
                { title: t(`sandbox.diagnosis.platformDownTitle`), body: t(`sandbox.diagnosis.platformDownBody`, { name }), waiting: true, awaits: `cause`, wait: network },
                chainOf([`ok`, `down`, `unknown`, `unknown`], machine),
            );
        case `unreachable`:
            return notice(
                {
                    title: t(`sandbox.diagnosis.unreachableTitle`, { name }),
                    body: t(`sandbox.diagnosis.unreachableBody`, { name, host: diagnosis.host ?? INTENTIC_EDGE }),
                    waiting: true,
                    awaits: `cause`,
                    tone: `warning`,
                    wait: network,
                },
                chainOf([`ok`, `down`, `unknown`, `unknown`], machine),
            );
        case `loopback-down`:
            return notice(
                {
                    title: t(`sandbox.diagnosis.loopbackDownTitle`, { name }),
                    body: t(`sandbox.diagnosis.loopbackDownBody`, { address: diagnosis.address }),
                    waiting: true,
                    awaits: `cause`,
                    tone: `warning`,
                    wait: network,
                },
                localChain(),
            );
        case `busy`:
            return busyNotice(input, diagnosis, machine);
        case `restarting`:
            return notice(
                {
                    title: t(`sandbox.diagnosis.restartingTitle`, { name }),
                    waiting: true,
                    wait: { elapsedMs: input.outageMs, expectedMs: USUAL_MS.restarting, giveUpMs: RESTARTING_PATIENCE_MS },
                },
                chainOf([`ok`, `ok`, `ok`, `working`], machine),
            );
        case `crashing`:
            return crashingNotice(input, diagnosis.restarts, machine);
        case `waking`: {
            // Only on the platform's word that its machine is not running, or that this page's own wake found it asleep: the
            // edge's "detached" alone is also what a container restarting for a few seconds looks like, which is a reconnect
            // and deserves no card. A stopped machine reads `started` a second or two after the wake and boots for twenty
            // more, and a visitor back after days saw a stale board for that long with nothing said (2026-11-23).
            const slept = input.woken === true || (diagnosis.machine !== undefined && !HOSTED_RUNNING.has(diagnosis.machine));
            return notice(
                {
                    title: t(slept ? `sandbox.diagnosis.asleepTitle` : `sandbox.diagnosis.redialTitle`, { name }),
                    waiting: true,
                    awaits: slept ? `wake` : `answer`,
                    sayAtOnce: slept,
                    wait: wakingWait(input),
                },
                chainOf([`ok`, `ok`, `working`, `unknown`], machine),
            );
        }
        case `hosted-down`:
            return hostedDownNotice(input, diagnosis, machine);
        case `machine`:
            return machineNotice(input, diagnosis);
        case `not-dialled`:
            return notDialledNotice(input, diagnosis);
        case `asleep`:
            return asleepNotice(input, diagnosis);
        case `local-only`:
            return notice(
                { title: t(`sandbox.diagnosis.localOnlyTitle`, { name }), body: t(`sandbox.diagnosis.localOnlyBody`), waiting: false },
                chainOf([`ok`, `down`, `ok`, `ok`], t(`sandbox.diagnosis.thisComputer`)),
            );
        case `silent`:
            return silentNotice(input, diagnosis.patient, machine);
    }
};
