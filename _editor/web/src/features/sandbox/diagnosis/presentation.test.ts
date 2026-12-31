import type { HostReport } from "@intentic/api-contract";
import type { Diagnosis } from "./diagnose";
import { ASLEEP_WAKE_PATIENCE_MS, FIXED_PATIENCE_MS, HOSTED_COLD_PATIENCE_MS, HOSTED_WARM_PATIENCE_MS } from "./diagnose";
import { BUSY_RESTART_AFTER_MS, presentDiagnosis, type PresentationInput, USUAL_MS } from "./presentation";

// What each diagnosis offers and promises: at most one thing to press, nothing while waiting is still the answer, and
// nothing at all to somebody the press would refuse.

// The report fixtures below are written at this instant; `now` sits a minute after it.
const REPORTED_AT = Date.parse(`2026-09-30T10:00:00.000Z`);
type Over = Partial<PresentationInput>;
const present = (diagnosis: Diagnosis, over: Over = {}) =>
    presentDiagnosis({ diagnosis, name: `acme`, lane: `own`, owner: true, canRollBack: false, outageMs: 20_000, now: REPORTED_AT + 60_000, ...over });

const report = (over: Partial<HostReport> = {}): HostReport => ({
    source: `agent`,
    machine: `rog`,
    os: `windows`,
    stage: `done`,
    outcome: `needs-you`,
    checks: [
        { id: `docker-app`, label: `Docker Desktop`, state: `ok` },
        { id: `wsl`, label: `WSL`, state: `skip` },
        { id: `disk`, label: `Free disk space`, state: `warn`, problem: `9 GB free on C:`, remedy: `Free some space.`, fix: `you` },
        { id: `docker`, label: `Docker's engine`, state: `fail`, problem: `It stopped answering.`, remedy: `Restart Docker Desktop.`, fix: `consent` },
    ],
    at: `2026-09-30T10:00:00.000Z`,
    ...over,
});
const slept = report({ outcome: `healthy`, checks: [], asleep: true });
const fixing = report({ stage: `fixing`, outcome: undefined, checks: [], doing: `Starting Docker Desktop` });
const asking = report({ stage: `asking`, outcome: undefined, doing: `Restart Docker Desktop?` });
// `ic sandbox wakes` reports a start from sleep in the fix engine's stages: a wake, never a repair.
const wakeStarting = report({ stage: `fixing`, outcome: undefined, checks: [], waking: true });
const wakeStarted = report({ outcome: `healthy`, checks: [], waking: true });
const wakeFailed = report({ outcome: `failed`, waking: true });

const busy = (longMs: number): Diagnosis => ({ kind: `busy`, vitals: undefined, longMs });
const stuck: Diagnosis = {
    ...busy(60_000),
    kind: `busy`,
    vitals: {
        node: `up`,
        lagMs: 2,
        restarts: 0,
        uptimeS: 1_300,
        pressure: null,
        boot: { state: `stuck`, opening: [`agents`], step: `Preparing the workspace repo`, forS: 1_140 },
    },
    longMs: 60_000,
};
const hosted: Over = { lane: `hosted` };
const member: Over = { owner: false };

it.each<{ name: string; diagnosis: Diagnosis; over?: Over; waiting: boolean; offers: readonly string[] }>([
    { name: `busy`, diagnosis: busy(60_000), waiting: true, offers: [] },
    { name: `busy for long`, diagnosis: busy(BUSY_RESTART_AFTER_MS), waiting: true, offers: [`or fix`] },
    { name: `busy for long, hosted`, diagnosis: busy(BUSY_RESTART_AFTER_MS), over: hosted, waiting: true, offers: [`or restart-hosted`] },
    { name: `busy for long, to a member`, diagnosis: busy(BUSY_RESTART_AFTER_MS), over: member, waiting: true, offers: [] },
    { name: `up and stuck in its boot`, diagnosis: stuck, waiting: false, offers: [`or fix`] },
    { name: `up and stuck in its boot, to a member`, diagnosis: stuck, over: member, waiting: false, offers: [] },
    { name: `redialling`, diagnosis: { kind: `not-dialled`, patient: true, lastReport: undefined }, waiting: true, offers: [] },
    { name: `not connected`, diagnosis: { kind: `not-dialled`, patient: false, lastReport: undefined }, waiting: false, offers: [`fix`] },
    { name: `not connected, to a member`, diagnosis: { kind: `not-dialled`, patient: false, lastReport: undefined }, over: member, waiting: false, offers: [] },
    { name: `asleep`, diagnosis: { kind: `asleep`, report: slept, patient: true }, waiting: true, offers: [] },
    { name: `still asleep`, diagnosis: { kind: `asleep`, report: slept, patient: false }, waiting: false, offers: [`fix`] },
    { name: `still asleep, to a member`, diagnosis: { kind: `asleep`, report: slept, patient: false }, over: member, waiting: false, offers: [] },
    { name: `hosted machine down`, diagnosis: { kind: `hosted-down`, machine: `failed` }, over: hosted, waiting: false, offers: [`restart-hosted`] },
    {
        name: `hosted machine down with a rollback kept`,
        diagnosis: { kind: `hosted-down`, machine: `started` },
        over: { ...hosted, canRollBack: true },
        waiting: false,
        offers: [`restart-hosted`, `or rollback-hosted`],
    },
    // What keeps crashing is likeliest the version: the way back leads.
    {
        name: `hosted and crashing with a rollback kept`,
        diagnosis: { kind: `crashing`, restarts: 4 },
        over: { ...hosted, canRollBack: true },
        waiting: false,
        offers: [`rollback-hosted`, `or restart-hosted`],
    },
    { name: `machine at work on it`, diagnosis: { kind: `machine`, report: fixing, standing: `working` }, waiting: true, offers: [] },
    { name: `machine that needs a hand`, diagnosis: { kind: `machine`, report: report(), standing: `needs-you` }, waiting: false, offers: [`fix`] },
    { name: `machine asking in its own terminal`, diagnosis: { kind: `machine`, report: asking, standing: `needs-you` }, waiting: true, offers: [] },
    { name: `machine waking it`, diagnosis: { kind: `machine`, report: wakeStarting, standing: `working` }, waiting: true, offers: [] },
    { name: `machine whose wake failed`, diagnosis: { kind: `machine`, report: wakeFailed, standing: `needs-you` }, waiting: false, offers: [`fix`] },
    { name: `offline`, diagnosis: { kind: `offline` }, waiting: true, offers: [] },
    { name: `loopback down`, diagnosis: { kind: `loopback-down`, address: `127.0.0.1:30559` }, waiting: true, offers: [] },
])(`offers $offers for $name (waiting: $waiting)`, ({ diagnosis, over, waiting, offers }) => {
    const shown = present(diagnosis, over);
    expect(shown.waiting).toBe(waiting);
    expect([...(shown.action === undefined ? [] : [shown.action]), ...shown.otherActions.map((other) => `or ${other}`)]).toEqual([...offers]);
});

it(`names what a daemon that is up is stuck on, and for how long, rather than calling it busy`, () => {
    expect(present(stuck)).toMatchObject({
        title: `Part of acme has not started`,
        body: `It is up, but has been stuck on “Preparing the workspace repo” for 19 minutes. Restarting it ends that step.`,
        tone: `warning`,
        sayAtOnce: true,
    });
});

it(`lists what the machine left for the reader, the failures first, beside what it found fine and nothing it skipped`, () => {
    const shown = present({ kind: `machine`, report: report(), standing: `needs-you` });
    expect([shown.findings, shown.passed].map((checks) => checks.map((check) => check.id))).toEqual([[`docker`, `disk`], [`docker-app`]]);
});

// A stuck engine ic restarts on a yes once read "it found something it can't fix by itself", and its reader waited.
it(`says a yes is all it takes when the first failure is one the fix closes on a yes`, () => {
    expect(present({ kind: `machine`, report: report(), standing: `needs-you` }).body).toBe(`It can fix this once you say yes.`);
    const yours = report({ checks: [{ id: `disk`, label: `Disk space`, state: `fail`, problem: `0 GB free on C:`, fix: `you` }] });
    expect(present({ kind: `machine`, report: yours, standing: `needs-you` }).body).toBe(`It found something it can't fix by itself.`);
});

// Only a wait whose cause is established is said at once, over a workspace that would otherwise show nothing for half a
// minute; what it waits for decides whether a known wake speaks for it.
it.each<{ name: string; diagnosis: Diagnosis; over?: Over; atOnce: boolean; awaits: ReturnType<typeof present>[`awaits`] }>([
    { name: `asleep on its machine`, diagnosis: { kind: `asleep`, report: slept, patient: true }, atOnce: true, awaits: `wake` },
    { name: `its machine starting it`, diagnosis: { kind: `machine`, report: wakeStarting, standing: `working` }, atOnce: true, awaits: `wake` },
    { name: `its machine having started it`, diagnosis: { kind: `machine`, report: wakeStarted, standing: `fixed` }, atOnce: true, awaits: `wake` },
    { name: `its machine mending it`, diagnosis: { kind: `machine`, report: fixing, standing: `working` }, atOnce: true, awaits: `cause` },
    { name: `a hosted machine stopped`, diagnosis: { kind: `waking`, machine: `stopped` }, over: hosted, atOnce: true, awaits: `wake` },
    // The edge's "detached" alone is also what a container restarting for a few seconds looks like: a reconnect, not a wake.
    { name: `a hosted machine nobody read`, diagnosis: { kind: `waking`, machine: undefined }, over: hosted, atOnce: false, awaits: `answer` },
    { name: `a hosted machine up already`, diagnosis: { kind: `waking`, machine: `started` }, over: hosted, atOnce: false, awaits: `answer` },
    { name: `a hosted machine this page woke`, diagnosis: { kind: `waking`, machine: `started` }, over: { ...hosted, woken: true }, atOnce: true, awaits: `wake` },
    { name: `silence`, diagnosis: { kind: `silent`, patient: true }, atOnce: false, awaits: `answer` },
    { name: `a restart`, diagnosis: { kind: `restarting`, restarts: 1 }, atOnce: false, awaits: `answer` },
    { name: `this device offline`, diagnosis: { kind: `offline` }, atOnce: false, awaits: `cause` },
    { name: `a blocked address`, diagnosis: { kind: `unreachable` }, atOnce: false, awaits: `cause` },
])(`says $name at once: $atOnce, awaiting its $awaits`, ({ diagnosis, over, atOnce, awaits }) => {
    const shown = present(diagnosis, over);
    expect({ atOnce: shown.sayAtOnce, awaits: shown.awaits }).toEqual({ atOnce, awaits });
});

// The time the words promise is the time the way back appears: each wait's clock is the diagnosis's own patience.
it.each<{ name: string; diagnosis: Diagnosis; over?: Over; wait: unknown }>([
    { name: `asleep`, diagnosis: { kind: `asleep`, report: slept, patient: true }, wait: { elapsedMs: 20_000, expectedMs: USUAL_MS.asleep, giveUpMs: ASLEEP_WAKE_PATIENCE_MS } },
    { name: `still asleep`, diagnosis: { kind: `asleep`, report: slept, patient: false }, wait: undefined },
    // On the report's clock, a minute old: the sandbox has this long from the word "fixed" to dial in.
    {
        name: `fixed by its machine`,
        diagnosis: { kind: `machine`, report: report({ outcome: `fixed`, checks: [] }), standing: `fixed` },
        over: { outageMs: 600_000 },
        wait: { elapsedMs: 60_000, expectedMs: USUAL_MS.fixed, giveUpMs: FIXED_PATIENCE_MS },
    },
    // On the outage's clock, so the meter carries on from the asleep notice's: what is left of the same patience.
    {
        name: `started by its machine`,
        diagnosis: { kind: `machine`, report: wakeStarted, standing: `fixed` },
        wait: { elapsedMs: 20_000, expectedMs: USUAL_MS.asleep, giveUpMs: 20_000 + FIXED_PATIENCE_MS - 60_000 },
    },
    { name: `asked in its terminal`, diagnosis: { kind: `machine`, report: asking, standing: `needs-you` }, wait: undefined },
    { name: `waking warm`, diagnosis: { kind: `waking`, machine: `starting` }, over: { ...hosted, warm: true }, wait: { elapsedMs: 20_000, expectedMs: USUAL_MS.wakingWarm, giveUpMs: HOSTED_WARM_PATIENCE_MS } },
    { name: `waking cold`, diagnosis: { kind: `waking`, machine: `starting` }, over: { ...hosted, warm: false }, wait: { elapsedMs: 20_000, expectedMs: USUAL_MS.wakingCold, giveUpMs: HOSTED_COLD_PATIENCE_MS } },
    { name: `busy`, diagnosis: busy(60_000), wait: { elapsedMs: 60_000, giveUpMs: BUSY_RESTART_AFTER_MS } },
    { name: `busy, to a member`, diagnosis: busy(60_000), over: member, wait: { elapsedMs: 60_000, giveUpMs: undefined } },
    { name: `offline`, diagnosis: { kind: `offline` }, wait: { elapsedMs: 20_000 } },
])(`times a sandbox $name`, ({ diagnosis, over, wait }) => {
    expect(present(diagnosis, over).wait).toEqual(wait as never);
});

// The sandbox's name was once missing from this sentence, and the address was ours even for a sandbox on its owner's own.
it(`names the sandbox and the address that is blocked`, () => {
    const body = present({ kind: `unreachable`, host: `sandbox-82789f4106b4.example.com` }).body;
    expect(body).toContain(`acme's address`);
    expect(body).toContain(`blocking sandbox-82789f4106b4.example.com`);
});
