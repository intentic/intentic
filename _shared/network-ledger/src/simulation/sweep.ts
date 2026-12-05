import { type Report, runScenario, type ScenarioOptions } from "./scenario.js";
import { addReached, type GovernanceReached, noGovernanceReached } from "./shadow.js";

/* SEEDS IN BULK for the integration suites: each chunk of seeds is one test, so a failure names its seeds and replays
   alone (`runScenario(seed, options)`). LEDGER_SIM_SEEDS scales every suite's seed count. The default, 0.1, runs a
   tenth (at least one chunk per suite), a few minutes, so `test` fits beside the rest of CI; 1 runs the full counts the
   README reports, about 40 minutes. */

const scale = Number(process.env["LEDGER_SIM_SEEDS"] ?? "0.1");
const SEED_SCALE = Number.isFinite(scale) && scale > 0 ? scale : 0.1;
const CHUNK = 40;

export interface Failure {
    readonly summary: string;
    readonly violations: readonly string[];
}

// The failing seeds of a chunk, each with its summary and first violations.
export const sweep = async (from: number, count: number, options: ScenarioOptions = {}, check: (report: Report) => readonly string[] = (report) => report.violations): Promise<Failure[]> => {
    const failures: Failure[] = [];
    for (let seed = from; seed < from + count; seed++) {
        const report = await runScenario(seed, options);
        const violations = check(report);
        if (violations.length > 0) {
            failures.push({ summary: report.summary, violations: violations.slice(0, 5) });
        }
    }
    return failures;
};

// A chunk of governed seeds: its failures, and how often its runs reached what the per-close checks are about.
export const sweepGoverned = async (from: number, count: number): Promise<{ readonly failures: Failure[]; readonly reached: GovernanceReached }> => {
    const reached = noGovernanceReached();
    const failures = await sweep(from, count, { governance: true }, (report) => {
        addReached(reached, report.observer.governance);
        return report.violations;
    });
    return { failures, reached };
};

// The chunks a suite of `total` seeds from `first` runs as, after scaling. A governed seed costs about four of the others
// (more closes, more owners, more entries), so its suites pass a smaller chunk, which keeps each test well inside the
// integration timeout on a busy machine.
export const chunksOf = (first: number, total: number, chunk = CHUNK): { readonly from: number; readonly count: number }[] => {
    const scaled = Math.max(chunk, Math.round(total * SEED_SCALE));
    return Array.from({ length: Math.ceil(scaled / chunk) }, (_, at) => ({ from: first + at * chunk, count: Math.min(chunk, scaled - at * chunk) }));
};
