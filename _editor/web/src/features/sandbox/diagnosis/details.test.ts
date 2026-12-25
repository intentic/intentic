import { initialConnection, type ConnectionState } from "../../../client/sandbox/connection";
import { outageDetails } from "./details";

// The raw lines behind "Technical details": what the connection, the probes and the machine said, verbatim. The rule
// under test: each fact appears once and as observed, and nothing is invented where nothing was observed.

const NOW = Date.parse(`2026-10-19T12:00:00.000Z`);

const down: ConnectionState = {
    ...initialConnection,
    phase: `retrying`,
    failure: { kind: `timeout`, message: `no heartbeat for 45s` },
    attempt: 7,
    retryDelayMs: 4_000,
    unavailableSince: NOW - 125_000,
};

describe(`an outage's technical details`, () => {
    it(`list what each probe found, and leave out what was never asked`, () => {
        const lines = outageDetails({
            connection: down,
            evidence: {
                at: NOW - 5_000,
                online: true,
                platform: `ok`,
                netd: { kind: `vitals`, vitals: { node: `restarting`, lagMs: null, restarts: 2, uptimeS: 30, pressure: { cpu: 12, memory: 80, io: 3 } } },
                loopback: undefined,
                hosted: undefined,
            },
            report: undefined,
            diagnosis: { kind: `restarting`, restarts: 2 },
            now: NOW,
        });
        expect(lines).toContain(`sandbox address: netd answered; daemon restarting, 2 restart(s), up 30s, pressure cpu 12% memory 80% io 3%`);
        expect(lines).toContain(`platform: ok`);
        expect(lines).toContain(`diagnosis: restarting`);
        expect(lines.some((line) => line.startsWith(`hosted machine:`) || line.startsWith(`this computer's loopback:`))).toBe(false);
    });

    // The desktop app's offline copy of the editor answers the sandbox list itself: its answer is no word of the platform's.
    it(`say the platform was not used where this page opened the sandbox without it, never that it answered`, () => {
        const lines = outageDetails({
            connection: down,
            evidence: { at: NOW - 5_000, online: true, platform: `not-used`, netd: { kind: `unreachable` }, loopback: undefined, hosted: undefined },
            report: undefined,
            diagnosis: { kind: `loopback-down`, address: `127.0.0.1:30559` },
            now: NOW,
        });
        expect(lines).toContain(`platform: not used (this computer's own sandboxes, opened without Intentic)`);
        expect(lines).not.toContain(`platform: ok`);
        expect(lines.at(-1)).toBe(`diagnosis: loopback-down`);
    });
});
