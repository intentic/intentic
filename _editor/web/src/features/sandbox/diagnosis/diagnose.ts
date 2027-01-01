import type { HostReport, HostedStatus } from "@intentic/api-contract";
import { CRASH_LOOP_RESTARTS } from "@intentic/sandbox-contract/state/update-probation";
import type { EdgeVerdict, SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import type { ConnectionFailure } from "../../../client/sandbox/connection";

// WHY A SANDBOX ISN'T ANSWERING, as a pure function of what could be observed while it wasn't. The connection machine
// (connection.ts) knows only that a stream failed and how; this file adds what a few bounded probes found out after
// (probes.ts) and what the machine the sandbox runs on reported to the platform (`hostReport`), and names the one cause
// they establish. Its first job is the distinction every surface used to get wrong: a sandbox that is BUSY (its netd
// says the daemon is up, or anything behind the edge answered) is never described as down, and never offered a way back.

// What the probe of the sandbox's own address found (probes.ts `probeNetd`).
export type NetdProbe =
    // netd answered its vitals route: the container is up, and this is how its daemon is.
    | { readonly kind: "vitals"; readonly vitals: SandboxVitals }
    // Something behind the edge answered, just not with vitals: an older sandbox's daemon, or a netd refusing on its
    // behalf. Either way the container is up.
    | { readonly kind: "answered" }
    // The edge answered for it, and holds no working tunnel.
    | { readonly kind: "edge"; readonly verdict: EdgeVerdict }
    // netd said its daemon is restarting (503, no edge verdict).
    | { readonly kind: "restarting" }
    // Nothing answered within the probe's budget: a tunnel the edge still holds (a computer that slept a moment ago is
    // held for up to 45 s), or a daemon too stalled to answer.
    | { readonly kind: "silent" }
    // This browser could not reach the address at all: its network, or something on it blocking ours.
    | { readonly kind: "unreachable" };

export type HostedMachineState = HostedStatus[`machine`];

export interface Evidence {
    // When the probe that produced this settled.
    readonly at: number;
    // What the browser says of its own network (`navigator.onLine`); only its `false` is trustworthy.
    readonly online: boolean;
    // Whether the platform answered the last refresh of the sandbox list; `not-used` where this page runs without it (the
    // desktop app's own copy of the editor on this computer's sandboxes, app/environments/local.ts `sandboxFace`), so a
    // list it answers itself says nothing of the platform.
    readonly platform: "ok" | "down" | "not-used" | undefined;
    readonly netd: NetdProbe | undefined;
    // Own machine, probed only where no permission prompt would be raised: the sandbox answered on this computer's own
    // loopback address.
    readonly loopback: boolean | undefined;
    // Hosted only: the machine's power state, as the platform asked its provider.
    readonly hosted: HostedMachineState | undefined;
}

export type Lane = "hosted" | "own";

export interface DiagnosisInput {
    // Network-shaped failures only: a refusal, a removal and a missing address each have their own screen.
    readonly failure: ConnectionFailure | undefined;
    // The visible part of the current outage (gates/useVisibleOutage.ts).
    readonly outageMs: number;
    // When the current outage began, to tell a report written about it from one written before it.
    readonly outageStartedAt: number | undefined;
    readonly lane: Lane;
    // Hosted only: whether the machine came warm from the pool (seconds to wake) or is built to order (minutes).
    readonly warm: boolean | undefined;
    readonly evidence: Evidence | undefined;
    readonly hostReport: HostReport | null | undefined;
    readonly now: number;
    // Where the sandbox's own address points (`addressOf`), for words that name it rather than a domain it may not use.
    readonly address?: SandboxAddress | undefined;
}

// A sandbox's own address as `host[:port]`, and whether that host is this computer itself.
export interface SandboxAddress {
    readonly host: string;
    readonly loopback: boolean;
}

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([`127.0.0.1`, `localhost`, `[::1]`]);

// Where a daemon URL points; undefined for one that does not parse. The desktop app's offline copy of the editor lists
// this computer's sandboxes at `http://127.0.0.1:<port>` (its local/machineFace.ts), the one place a list row's own
// address is loopback: nothing stands between this page and such a sandbox, no network, VPN or Intentic.
export const addressOf = (daemonUrl: string | null | undefined): SandboxAddress | undefined => {
    if (daemonUrl === null || daemonUrl === undefined || !URL.canParse(daemonUrl)) {
        return undefined;
    }
    const url = new URL(daemonUrl);
    return { host: url.host, loopback: LOOPBACK_HOSTNAMES.has(url.hostname) };
};

// How the machine a sandbox runs on is doing, from its own report.
export type MachineStanding = "working" | "needs-you" | "fixed";

export type Diagnosis =
    // Nothing observed yet beyond a failed stream.
    | { readonly kind: "checking" }
    // This device has no network.
    | { readonly kind: "offline" }
    // The platform does not answer this device either.
    | { readonly kind: "platform-down" }
    // The platform answers and the sandbox's address does not reach anything from here: a network in between. `host` is
    // that address's, where it is known.
    | { readonly kind: "unreachable"; readonly host?: string | undefined }
    // The sandbox's address is this computer's own loopback and nothing answers there: its container, or the port
    // forwarding that publishes it here (Docker's, WSL's). No network is involved, so none is blamed.
    | { readonly kind: "loopback-down"; readonly address: string }
    // Alive and slow. `since` is how long the outage has lasted.
    | { readonly kind: "busy"; readonly vitals: SandboxVitals | undefined; readonly longMs: number }
    | { readonly kind: "restarting"; readonly restarts: number }
    | { readonly kind: "crashing"; readonly restarts: number }
    // Hosted: its machine is on its way up, and it has not outlasted the patience its situation earns.
    | { readonly kind: "waking"; readonly machine: HostedMachineState | undefined }
    // Hosted: its machine failed, is gone, or is on and never connected.
    | { readonly kind: "hosted-down"; readonly machine: HostedMachineState | undefined }
    // Own machine: that machine's own recent account of it.
    | { readonly kind: "machine"; readonly report: HostReport; readonly standing: MachineStanding }
    // Own machine: its keeper put it to sleep for want of use, and this visit has asked for it back. `patient` while the
    // keeper may yet be starting it.
    | { readonly kind: "asleep"; readonly report: HostReport; readonly patient: boolean }
    // Own machine: not dialled in, and nothing heard from the machine about it. `patient` while it may yet redial.
    | { readonly kind: "not-dialled"; readonly patient: boolean; readonly lastReport: HostReport | undefined }
    // Own machine: it answers on this very computer and not through Intentic, so this computer's way out is the fault.
    | { readonly kind: "local-only" }
    // The address answers nothing and says nothing. `patient` while that may still be a slept computer being let go.
    | { readonly kind: "silent"; readonly patient: boolean };

/* PATIENCE, per cause. Each is how long a wait is still a wait: past it, the reader is handed what they can do. */

// A sandbox asleep on its own machine: the keeper there asks for wakes every fifteen seconds, and a start and a boot take
// under a minute; past this the computer itself is likely off or asleep.
export const ASLEEP_WAKE_PATIENCE_MS = 3 * 60_000;
// A computer that restarted, or woke, redials within seconds; a machine agent that noticed the silence (it looks after
// 60 s) has reported by well before this, and a report outranks this patience whenever it lands.
export const OWN_REDIAL_PATIENCE_MS = 100_000;
// A hosted machine from the warm pool wakes in about twenty seconds; one built to order pulls its image first.
export const HOSTED_WARM_PATIENCE_MS = 90_000;
export const HOSTED_COLD_PATIENCE_MS = 5 * 60_000;
// The edge lets go of a tunnel whose far side went quiet after 45 s (tunnel `DEAD_AFTER`), so silence this long is no
// longer a slept computer being let go.
export const SILENT_PATIENCE_MS = 60_000;
// A daemon netd restarted this many times in its ten-minute window is not coming back by restarting: the contract's
// CRASH_LOOP_RESTARTS, which ic's health.blood and the platform's hosted gate hold to the same number.
// A restart that has not come back in this long is not a restart any more.
export const RESTARTING_PATIENCE_MS = 2 * 60_000;
// A report older than the outage by more than this describes another one; the agent may write a moment before this
// browser notices, so a little before counts.
const REPORT_LEAD_MS = 30_000;
// A machine still "checking" or "fixing" this long after it last wrote has stopped writing.
const REPORT_STALE_MS = 10 * 60_000;
// "Fixed" is the machine's word; the sandbox itself has this long to prove it by dialling in.
export const FIXED_PATIENCE_MS = 3 * 60_000;

export const reportTime = (report: HostReport): number => Date.parse(report.at);

// The machine's report, if it is about THIS outage and still current.
export const freshReport = (report: HostReport | null | undefined, outageStartedAt: number | undefined, now: number): HostReport | undefined => {
    if (report === null || report === undefined || outageStartedAt === undefined) {
        return undefined;
    }
    const at = reportTime(report);
    if (Number.isNaN(at) || at < outageStartedAt - REPORT_LEAD_MS) {
        return undefined;
    }
    return report.stage !== `done` && now - at > REPORT_STALE_MS ? undefined : report;
};

export const machineStanding = (report: HostReport): MachineStanding => {
    if (report.stage === `asking`) {
        return `needs-you`;
    }
    if (report.stage !== `done`) {
        return `working`;
    }
    return report.outcome === `healthy` || report.outcome === `fixed` ? `fixed` : `needs-you`;
};

// How long a machine's finished "needs you" still says more than the crash seen from here: past it, what it found may have
// been mended since, and the crash is what is left.
const NEEDS_YOU_FRESH_MS = 2 * 60_000;

/* A SERVICE THAT KEEPS STOPPING, unless the machine under it is at work on it or waiting for an answer: then that is the
   cause, and its question the one thing to do. Judged by the last probe alone, the notice went from "waiting for you" to
   "keeps crashing" and back every few seconds as the service came and went, and the question was never answered (2026-12-31). */
const crashing = (input: DiagnosisInput, restarts: number): Diagnosis => {
    const report = input.lane === `own` ? freshReport(input.hostReport, input.outageStartedAt, input.now) : undefined;
    if (report !== undefined && report.asleep !== true) {
        const standing = machineStanding(report);
        if (report.stage !== `done` || (standing === `needs-you` && input.now - reportTime(report) <= NEEDS_YOU_FRESH_MS)) {
            return { kind: `machine`, report, standing };
        }
    }
    return { kind: `crashing`, restarts };
};

const vitalsDiagnosis = (vitals: SandboxVitals, input: DiagnosisInput): Diagnosis => {
    if (vitals.node === `up`) {
        return { kind: `busy`, vitals, longMs: input.outageMs };
    }
    if (vitals.restarts >= CRASH_LOOP_RESTARTS || input.outageMs >= RESTARTING_PATIENCE_MS) {
        return crashing(input, vitals.restarts);
    }
    return { kind: `restarting`, restarts: vitals.restarts };
};

const HOSTED_DOWN: ReadonlySet<HostedMachineState> = new Set([`failed`, `gone`, `destroyed`, `destroying`]);

// Not dialled in, on a machine the platform runs: its power state says whether this is still a boot.
const hostedDetached = (input: DiagnosisInput): Diagnosis => {
    const machine = input.evidence?.hosted;
    if (machine !== undefined && HOSTED_DOWN.has(machine)) {
        return { kind: `hosted-down`, machine };
    }
    const patience = input.warm === false ? HOSTED_COLD_PATIENCE_MS : HOSTED_WARM_PATIENCE_MS;
    return input.outageMs < patience ? { kind: `waking`, machine } : { kind: `hosted-down`, machine };
};

// Whether the machine's newest word is that it put the sandbox to sleep: however old, since a sandbox sleeps for hours,
// and nothing but a later report (the wake's own) says otherwise.
const asleepReport = (report: HostReport | null | undefined): HostReport | undefined => (report?.asleep === true ? report : undefined);

// Not dialled in, on somebody's own machine: asleep first, then its own report, then this computer's loopback, then
// patience.
const ownDetached = (input: DiagnosisInput): Diagnosis => {
    const sleeping = asleepReport(input.hostReport);
    if (sleeping !== undefined) {
        return { kind: `asleep`, report: sleeping, patient: input.outageMs < ASLEEP_WAKE_PATIENCE_MS };
    }
    const report = freshReport(input.hostReport, input.outageStartedAt, input.now);
    if (report !== undefined) {
        const standing = machineStanding(report);
        const provedWrong = standing === `fixed` && input.now - reportTime(report) > FIXED_PATIENCE_MS;
        if (!provedWrong) {
            return { kind: `machine`, report, standing };
        }
    }
    if (input.evidence?.loopback === true) {
        return { kind: `local-only` };
    }
    const lastReport = input.hostReport ?? undefined;
    return { kind: `not-dialled`, patient: input.outageMs < OWN_REDIAL_PATIENCE_MS, lastReport };
};

const detached = (input: DiagnosisInput): Diagnosis => (input.lane === `hosted` ? hostedDetached(input) : ownDetached(input));

// Nothing answered: a hosted machine's power state can still say more; an own machine's report can too.
const silent = (input: DiagnosisInput): Diagnosis => {
    if (input.lane === `hosted` && input.evidence?.hosted !== undefined && input.evidence.hosted !== `started`) {
        return hostedDetached(input);
    }
    if (input.lane === `own` && (asleepReport(input.hostReport) !== undefined || freshReport(input.hostReport, input.outageStartedAt, input.now) !== undefined)) {
        return ownDetached(input);
    }
    return { kind: `silent`, patient: input.outageMs < SILENT_PATIENCE_MS };
};

const unreachable = (input: DiagnosisInput): Diagnosis => {
    if (input.address?.loopback === true) {
        // A sandbox its machine put to sleep refuses on its loopback for that reason, not for a stuck forward: the desktop
        // app's face on this computer's sandboxes dials only loopbacks, and read every sleeping one as broken (2026-12-18).
        if (input.lane === `own` && asleepReport(input.hostReport) !== undefined) {
            return ownDetached(input);
        }
        return { kind: `loopback-down`, address: input.address.host };
    }
    return input.evidence?.platform === `down` ? { kind: `platform-down` } : { kind: `unreachable`, host: input.address?.host };
};

const fromNetd = (netd: NetdProbe, input: DiagnosisInput): Diagnosis => {
    switch (netd.kind) {
        case `vitals`:
            return vitalsDiagnosis(netd.vitals, input);
        case `answered`:
            return { kind: `busy`, vitals: undefined, longMs: input.outageMs };
        case `restarting`:
            return input.outageMs >= RESTARTING_PATIENCE_MS ? crashing(input, 0) : { kind: `restarting`, restarts: 0 };
        case `edge`:
            return detached(input);
        case `silent`:
            return silent(input);
        case `unreachable`:
            return unreachable(input);
    }
};

export const diagnose = (input: DiagnosisInput): Diagnosis => {
    const { evidence } = input;
    if (evidence?.online === false) {
        return { kind: `offline` };
    }
    if (evidence?.netd !== undefined) {
        return fromNetd(evidence.netd, input);
    }
    // No probe has settled yet: the connection's own reading is all there is.
    return input.failure?.kind === `detached` ? detached(input) : { kind: `checking` };
};

// A sign of life older than this is no evidence of life any more.
export const ALIVE_FRESH_MS = 45_000;

const aliveProbe = (netd: NetdProbe | undefined): boolean => netd?.kind === `answered` || (netd?.kind === `vitals` && netd.vitals.node === `up`);

/** Whether what was gathered shows the sandbox alive, as of `now`. */
export const showsLife = (evidence: Evidence | undefined, now: number): boolean =>
    evidence !== undefined && now - evidence.at <= ALIVE_FRESH_MS && aliveProbe(evidence.netd);

/**
 * What the next probe leaves known. One that merely ran out of time says nothing a loaded sandbox would not: its netd
 * answers one ask and is late for the next. Its last sign of life stands until it is old, with the time it was seen, rather
 * than the page calling it offline and back with every probe.
 */
export const heldEvidence = (before: Evidence | undefined, next: Evidence): Evidence =>
    before !== undefined && next.netd?.kind === `silent` && showsLife(before, next.at) ? { ...next, netd: before.netd, at: before.at } : next;

// Whether the sandbox has shown a sign of life: the busy reading, and the one every "is it down" question defers to.
export const isAlive = (diagnosis: Diagnosis): boolean => diagnosis.kind === `busy`;
