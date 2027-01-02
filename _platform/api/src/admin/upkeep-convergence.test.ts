import type { HostReport } from "@intentic/api-contract";
import { convergenceDigestLines, upkeepConvergence } from "./upkeep-convergence.js";

const report = (machine: string, at: string, upkeep?: HostReport[`upkeep`], env?: string): HostReport => ({
    source: `agent`,
    machine,
    os: `windows`,
    stage: `done`,
    checks: [],
    at,
    ...(env === undefined ? {} : { env }),
    ...(upkeep === undefined ? {} : { upkeep }),
});

describe(`upkeepConvergence`, () => {
    it(`counts each machine once, by its newest report, per agent version, newest version first`, () => {
        const rows = upkeepConvergence([
            report(`rog`, `2026-10-05T10:00:00Z`, { found: 9, fixed: 0, skipped: 2, agentVersion: `1.329.0` }),
            report(`rog`, `2026-10-06T10:00:00Z`, { found: 5, fixed: 5, skipped: 1, agentVersion: `1.330.0`, kinds: { "stale-pairing": 3, "retired-generation": 2 } }),
            report(`rog`, `2026-10-06T09:00:00Z`, { found: 0, fixed: 0, skipped: 0, agentVersion: `1.330.0` }, `archlinux`),
            report(`omen`, `2026-10-06T08:00:00Z`, { found: 1, fixed: 1, skipped: 0, agentVersion: `1.329.0` }),
            report(`old`, `2026-10-06T08:00:00Z`),
        ]);
        expect(rows).toEqual([
            { version: `1.330.0`, machines: 2, holding: 1, found: 5, fixed: 5, kinds: { "stale-pairing": 3, "retired-generation": 2 } },
            { version: `1.329.0`, machines: 1, holding: 0, found: 1, fixed: 1, kinds: {} },
        ]);
    });

    it(`raises one digest line only for machines on the newest agent that still hold leftovers`, () => {
        const rows = upkeepConvergence([report(`rog`, `2026-10-06T10:00:00Z`, { found: 5, fixed: 4, skipped: 1, agentVersion: `1.330.0`, kinds: { trash: 5 } })]);
        // The operator has nothing to press on it, so it never stands in their count of what needs them.
        expect(convergenceDigestLines(rows)).toMatchObject([{ severity: `info` }]);
        expect(convergenceDigestLines(upkeepConvergence([report(`rog`, `2026-10-06T10:00:00Z`, { found: 2, fixed: 2, skipped: 0, agentVersion: `1.330.0` })]))).toEqual([]);
    });

    it(`leaves out what upkeep only reports, and still tells what it failed to clear beside it`, () => {
        const reported = report(`webinar`, `2027-01-01T10:00:00Z`, { found: 2, fixed: 0, skipped: 2, agentVersion: `1.509.0`, kinds: { ic: 1, agent: 1 } });
        expect(convergenceDigestLines(upkeepConvergence([reported]))).toEqual([]);
        const stuck = report(`rog`, `2027-01-01T10:00:00Z`, { found: 2, fixed: 0, skipped: 2, agentVersion: `1.509.0`, kinds: { ic: 1, trash: 1 } });
        const [line] = convergenceDigestLines(upkeepConvergence([reported, stuck]));
        expect(line?.state).toBe(`1 of 2 not cleared`);
        expect(line?.detail).toContain(`Found on them: trash 1.`);
    });
});
