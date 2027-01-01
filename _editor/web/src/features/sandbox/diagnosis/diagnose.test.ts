import type { HostReport } from "@intentic/api-contract";
import { CRASH_LOOP_RESTARTS } from "@intentic/sandbox-contract/state/update-probation";
import type { SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import {
    addressOf,
    ALIVE_FRESH_MS,
    ASLEEP_WAKE_PATIENCE_MS,
    diagnose,
    type Diagnosis,
    type DiagnosisInput,
    type Evidence,
    freshReport,
    heldEvidence,
    HOSTED_COLD_PATIENCE_MS,
    HOSTED_WARM_PATIENCE_MS,
    isAlive,
    machineStanding,
    OWN_REDIAL_PATIENCE_MS,
    RESTARTING_PATIENCE_MS,
    showsLife,
    SILENT_PATIENCE_MS,
} from "./diagnose";

// Why a sandbox isn't answering, read off what the probes found. The cases the whole module exists for come first: a
// sandbox that is busy is never called down, however long it stays busy.

const OUTAGE_AT = 1_000_000;

const evidence = (over: Partial<Evidence> = {}): Evidence => ({
    at: OUTAGE_AT + 5_000,
    online: true,
    platform: `ok`,
    netd: undefined,
    loopback: undefined,
    hosted: undefined,
    ...over,
});

const vitals = (over: Partial<SandboxVitals> = {}): SandboxVitals => ({ node: `up`, lagMs: 12_000, restarts: 0, uptimeS: 3600, pressure: null, ...over });

const input = (over: Partial<DiagnosisInput> = {}): DiagnosisInput => ({
    failure: { kind: `timeout`, message: `silent` },
    outageMs: 20_000,
    outageStartedAt: OUTAGE_AT,
    lane: `own`,
    warm: undefined,
    evidence: evidence(),
    hostReport: undefined,
    now: OUTAGE_AT + 20_000,
    ...over,
});

const report = (over: Partial<HostReport> = {}): HostReport => ({
    source: `agent`,
    machine: `rog`,
    os: `windows`,
    stage: `fixing`,
    doing: `Starting Docker Desktop`,
    checks: [{ id: `docker`, label: `Docker's engine`, state: `fixing`, fix: `auto` }],
    at: new Date(OUTAGE_AT + 10_000).toISOString(),
    ...over,
});

describe(`a sandbox that is alive`, () => {
    it(`is busy, not down, when its netd says the daemon is up, at any age of the outage`, () => {
        for (const outageMs of [10_000, 5 * 60_000, 60 * 60_000]) {
            const found = diagnose(input({ outageMs, evidence: evidence({ netd: { kind: `vitals`, vitals: vitals() } }) }));
            expect(found).toEqual({ kind: `busy`, vitals: vitals(), longMs: outageMs });
            expect(isAlive(found)).toBe(true);
        }
    });

    it(`is busy when anything behind the edge answered, which an older sandbox without vitals does`, () => {
        expect(diagnose(input({ evidence: evidence({ netd: { kind: `answered` } }) }))).toEqual({ kind: `busy`, vitals: undefined, longMs: 20_000 });
    });
});

describe(`a daemon netd is restarting`, () => {
    it(`is restarting, then crashing once it has restarted too often or for too long`, () => {
        const restarting = (restarts: number, outageMs = 20_000) =>
            diagnose(input({ outageMs, evidence: evidence({ netd: { kind: `vitals`, vitals: vitals({ node: `restarting`, restarts }) } }) }));
        expect(restarting(CRASH_LOOP_RESTARTS - 1)).toEqual({ kind: `restarting`, restarts: CRASH_LOOP_RESTARTS - 1 });
        expect(restarting(CRASH_LOOP_RESTARTS)).toEqual({ kind: `crashing`, restarts: CRASH_LOOP_RESTARTS });
        expect(restarting(0, RESTARTING_PATIENCE_MS)).toEqual({ kind: `crashing`, restarts: 0 });
    });

    it(`reads an older netd's own 503 the same way`, () => {
        expect(diagnose(input({ evidence: evidence({ netd: { kind: `restarting` } }) }))).toEqual({ kind: `restarting`, restarts: 0 });
        expect(diagnose(input({ outageMs: RESTARTING_PATIENCE_MS, evidence: evidence({ netd: { kind: `restarting` } }) }))).toEqual({ kind: `crashing`, restarts: 0 });
    });

    // The service comes and goes under a machine that is mending it, so the probes alone took its question off the page
    // every few seconds (2026-12-31).
    it(`is its machine's to say while that machine works on it or waits for an answer, and a crash again once its word is old`, () => {
        const crashed = (over: Partial<HostReport>, later: Partial<DiagnosisInput> = {}) =>
            diagnose(input({ evidence: evidence({ netd: { kind: `vitals`, vitals: vitals({ node: `restarting`, restarts: CRASH_LOOP_RESTARTS }) } }), hostReport: report(over), ...later })).kind;
        const needsYou = { stage: `done`, outcome: `needs-you` } as const;
        expect([crashed({}), crashed({ stage: `asking` }), crashed(needsYou)]).toEqual([`machine`, `machine`, `machine`]);
        expect([
            crashed(needsYou, { now: OUTAGE_AT + 10 * 60_000 }),
            crashed({ stage: `done`, outcome: `fixed` }),
            crashed({ at: new Date(OUTAGE_AT - 60 * 60_000).toISOString() }),
            crashed({}, { lane: `hosted` }),
        ]).toEqual([`crashing`, `crashing`, `crashing`, `crashing`]);
    });
});

describe(`this side of the connection`, () => {
    it(`says this device is offline before anything else`, () => {
        expect(diagnose(input({ evidence: evidence({ online: false, netd: { kind: `vitals`, vitals: vitals() } }) }))).toEqual({ kind: `offline` });
    });

    it(`tells a platform that doesn't answer from a network that only blocks the sandbox's address`, () => {
        expect(diagnose(input({ evidence: evidence({ platform: `down`, netd: { kind: `unreachable` } }) }))).toEqual({ kind: `platform-down` });
        expect(diagnose(input({ evidence: evidence({ platform: `ok`, netd: { kind: `unreachable` } }) }))).toEqual({ kind: `unreachable` });
    });

    // The desktop app's offline copy of the editor dials its sandboxes on this computer's own loopback: nothing between
    // it and the sandbox is a network, so not reaching one there is never put on a network, a VPN or Intentic.
    it(`puts a sandbox on this computer's loopback that does not answer on this computer, whatever the platform says`, () => {
        const here = addressOf(`http://127.0.0.1:30559`);
        const silentHere: Diagnosis = { kind: `loopback-down`, address: `127.0.0.1:30559` };
        expect(diagnose(input({ address: here, evidence: evidence({ platform: `not-used`, netd: { kind: `unreachable` } }) }))).toEqual(silentHere);
        expect(diagnose(input({ address: here, evidence: evidence({ platform: `down`, netd: { kind: `unreachable` } }) }))).toEqual(silentHere);
    });

    // Its machine put it to sleep: its loopback refuses for that, and the forward is not to blame (2026-12-18, every
    // sleeping sandbox in the offline copy read "Nothing answers at 127.0.0.1:…, the port forwarding may be stuck").
    it(`says a sandbox asleep on this computer is asleep, not that nothing answers on its loopback`, () => {
        const here = addressOf(`http://127.0.0.1:29957`);
        const slept = report({ stage: `done`, outcome: undefined, doing: undefined, checks: [], asleep: true, at: new Date(OUTAGE_AT).toISOString() });
        const refused = evidence({ platform: `down`, netd: { kind: `unreachable` } });
        expect(diagnose(input({ address: here, evidence: refused, hostReport: slept }))).toEqual({ kind: `asleep`, report: slept, patient: true });
        expect(diagnose(input({ address: here, evidence: refused, hostReport: { ...slept, asleep: false } }))).toEqual({
            kind: `loopback-down`,
            address: `127.0.0.1:29957`,
        });
    });

    it(`reads which addresses are this computer itself`, () => {
        expect(addressOf(`http://127.0.0.1:30559`)).toEqual({ host: `127.0.0.1:30559`, loopback: true });
        expect(addressOf(`http://localhost:8788/`)).toEqual({ host: `localhost:8788`, loopback: true });
        expect(addressOf(`http://[::1]:30559`)).toEqual({ host: `[::1]:30559`, loopback: true });
        expect(addressOf(`http://127.0.0.1.example.com`)).toEqual({ host: `127.0.0.1.example.com`, loopback: false });
        expect(addressOf(`https://sandbox-574ea8038415.sbx.intentic.dev`)).toEqual({ host: `sandbox-574ea8038415.sbx.intentic.dev`, loopback: false });
        expect(addressOf(`not an address`)).toBeUndefined();
        expect(addressOf(null)).toBeUndefined();
    });
});

describe(`an own-machine sandbox that is not dialled in`, () => {
    const noTunnel = evidence({ netd: { kind: `edge`, verdict: `no-tunnel` } });

    it(`waits for it to redial, then says it is not connected`, () => {
        expect(diagnose(input({ outageMs: OWN_REDIAL_PATIENCE_MS - 1, evidence: noTunnel }))).toEqual({ kind: `not-dialled`, patient: true, lastReport: undefined });
        expect(diagnose(input({ outageMs: OWN_REDIAL_PATIENCE_MS, evidence: noTunnel }))).toEqual({ kind: `not-dialled`, patient: false, lastReport: undefined });
    });

    it(`defers to its machine's own report about this outage`, () => {
        const working = report();
        expect(diagnose(input({ evidence: noTunnel, hostReport: working }))).toEqual({ kind: `machine`, report: working, standing: `working` });
        const stuck = report({ stage: `done`, outcome: `needs-you`, doing: undefined });
        expect(diagnose(input({ evidence: noTunnel, hostReport: stuck }))).toEqual({ kind: `machine`, report: stuck, standing: `needs-you` });
    });

    it(`does not take the machine's word for "fixed" for ever: the sandbox has to dial in`, () => {
        const fixed = report({ stage: `done`, outcome: `fixed` });
        const at = Date.parse(fixed.at);
        expect(diagnose(input({ evidence: noTunnel, hostReport: fixed, now: at + 60_000 }))).toEqual({ kind: `machine`, report: fixed, standing: `fixed` });
        expect(diagnose(input({ evidence: noTunnel, hostReport: fixed, now: at + 4 * 60_000, outageMs: 5 * 60_000 }))).toEqual({
            kind: `not-dialled`,
            patient: false,
            lastReport: fixed,
        });
    });

    it(`says it runs here and is offline when this computer's loopback answers`, () => {
        expect(diagnose(input({ evidence: evidence({ netd: { kind: `edge`, verdict: `no-tunnel` }, loopback: true }) }))).toEqual({ kind: `local-only` });
    });

    it(`is asleep while its machine's newest word says so, however long ago it fell asleep, and patient for a while`, () => {
        // Put to sleep hours before this visit: far older than any report freshReport would take about this outage.
        const slept = report({ stage: `done`, outcome: `healthy`, doing: undefined, checks: [], asleep: true, at: new Date(OUTAGE_AT - 5 * 3_600_000).toISOString() });
        expect(diagnose(input({ evidence: noTunnel, hostReport: slept }))).toEqual({ kind: `asleep`, report: slept, patient: true });
        expect(diagnose(input({ evidence: noTunnel, hostReport: slept, outageMs: ASLEEP_WAKE_PATIENCE_MS }))).toEqual({
            kind: `asleep`,
            report: slept,
            patient: false,
        });
        // A silent address with the same report is the same sleeper, and so is a detached connection before any probe.
        expect(diagnose(input({ evidence: evidence({ netd: { kind: `silent` } }), hostReport: slept })).kind).toBe(`asleep`);
        expect(diagnose(input({ failure: { kind: `detached`, message: `` }, evidence: undefined, hostReport: slept })).kind).toBe(`asleep`);
        // The wake's own report replaces it: the machine waking it up is the machine at work.
        const waking = report({ doing: `Waking it up: somebody opened it`, checks: [] });
        expect(diagnose(input({ evidence: noTunnel, hostReport: waking })).kind).toBe(`machine`);
    });

    it(`reads the edge's verdict from the connection before any probe settles`, () => {
        expect(diagnose(input({ failure: { kind: `detached`, message: `` }, evidence: undefined }))).toEqual({ kind: `not-dialled`, patient: true, lastReport: undefined });
    });
});

describe(`a hosted sandbox that is not dialled in`, () => {
    const hosted = (over: Partial<DiagnosisInput>, machine?: Evidence[`hosted`]) =>
        diagnose(input({ lane: `hosted`, warm: true, evidence: evidence({ netd: { kind: `edge`, verdict: `no-tunnel` }, hosted: machine }), ...over }));

    it(`is waking within the patience its pool earns, and down past it`, () => {
        expect(hosted({ outageMs: HOSTED_WARM_PATIENCE_MS - 1 }, `starting`)).toEqual({ kind: `waking`, machine: `starting` });
        expect(hosted({ outageMs: HOSTED_WARM_PATIENCE_MS }, `started`)).toEqual({ kind: `hosted-down`, machine: `started` });
        expect(hosted({ warm: false, outageMs: HOSTED_COLD_PATIENCE_MS - 1 }, `started`)).toEqual({ kind: `waking`, machine: `started` });
    });

    it(`is down at once when its machine failed`, () => {
        expect(hosted({ outageMs: 1_000 }, `failed`)).toEqual({ kind: `hosted-down`, machine: `failed` });
    });

    it(`reads a silent address through the machine's power state`, () => {
        expect(diagnose(input({ lane: `hosted`, warm: true, evidence: evidence({ netd: { kind: `silent` }, hosted: `stopped` }) }))).toEqual({
            kind: `waking`,
            machine: `stopped`,
        });
    });
});

describe(`an address that answers nothing`, () => {
    it(`is waited on while a slept computer's tunnel may still be held, then called stuck`, () => {
        const silent = evidence({ netd: { kind: `silent` } });
        expect(diagnose(input({ outageMs: SILENT_PATIENCE_MS - 1, evidence: silent }))).toEqual({ kind: `silent`, patient: true });
        expect(diagnose(input({ outageMs: SILENT_PATIENCE_MS, evidence: silent }))).toEqual({ kind: `silent`, patient: false });
    });
});

describe(`which of the machine's reports count`, () => {
    it(`takes only a report about this outage, and not a run that stopped writing`, () => {
        const now = OUTAGE_AT + 60_000;
        expect(freshReport(report({ at: new Date(OUTAGE_AT - 31_000).toISOString() }), OUTAGE_AT, now)).toBeUndefined();
        expect(freshReport(report({ at: new Date(OUTAGE_AT - 29_000).toISOString() }), OUTAGE_AT, now)?.machine).toBe(`rog`);
        expect(freshReport(report(), OUTAGE_AT, OUTAGE_AT + 10_000 + 10 * 60_000 + 1)).toBeUndefined();
        expect(freshReport(report({ stage: `done`, outcome: `needs-you` }), OUTAGE_AT, OUTAGE_AT + 60 * 60_000)?.stage).toBe(`done`);
        expect(freshReport(null, OUTAGE_AT, now)).toBeUndefined();
    });

    it(`reads a question in the terminal and every unfinished outcome as the reader's to act on`, () => {
        expect(machineStanding(report({ stage: `asking` }))).toBe(`needs-you`);
        expect(machineStanding(report({ stage: `checking` }))).toBe(`working`);
        expect(machineStanding(report({ stage: `done`, outcome: `healthy` }))).toBe(`fixed`);
        expect(machineStanding(report({ stage: `done`, outcome: `failed` }))).toBe(`needs-you`);
    });
});

// A sandbox under load answers one probe and is late for the next, and the page went from busy to offline and back with
// each. (2026-12-27)
describe(`what one probe leaves of the last`, () => {
    const seen = evidence({ netd: { kind: `vitals`, vitals: vitals() } });
    const later = (netd: Evidence[`netd`], after: number): Evidence => evidence({ at: seen.at + after, platform: `down`, netd });

    it(`keeps a fresh sign of life through one that ran out of time, on the clock of when it was seen`, () => {
        const held = heldEvidence(seen, later({ kind: `silent` }, 12_000));
        expect(held).toMatchObject({ at: seen.at, netd: seen.netd, platform: `down` });
        expect(showsLife(held, seen.at + ALIVE_FRESH_MS)).toBe(true);
        expect(showsLife(held, seen.at + ALIVE_FRESH_MS + 1)).toBe(false);
    });

    it(`gives way to silence once that sign is old, and to any answer at once`, () => {
        const silent = later({ kind: `silent` }, ALIVE_FRESH_MS + 1);
        const gone = later({ kind: `edge`, verdict: `no-tunnel` }, 12_000);
        expect(heldEvidence(seen, silent)).toBe(silent);
        expect(heldEvidence(seen, gone)).toBe(gone);
        expect(heldEvidence(undefined, silent)).toBe(silent);
    });
});
