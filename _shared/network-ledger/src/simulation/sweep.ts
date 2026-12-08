import { type Report, runScenario, type ScenarioOptions } from "./scenario.js";
import { addReached, type GovernanceReached, noGovernanceReached } from "./shadow.js";

/* SEEDS IN BULK for the integration suites: each seed is one test, so the runner reports every second or two, a seed
   is held to the per-test timeout, and a failure names its seed, which replays alone (`runScenario(seed, options)`).
   A chunk of seeds per test kept the runner silent for as long as the chunk ran, since it prints only as a test ends,
   and on a loaded CI host that was past ten minutes (run 48142913650). LEDGER_SIM_SEEDS scales every suite's seed count.
   The default, 0.1, runs a tenth, a few minutes, so `test` fits beside the rest of CI; 1 runs the full counts the
   README reports, about 40 minutes. */

const scale = Number(process.env["LEDGER_SIM_SEEDS"] ?? "0.1");
const SEED_SCALE = Number.isFinite(scale) && scale > 0 ? scale : 0.1;
// The governed seeds whose runs must reach, together, what the per-close checks are about.
const GOVERNED_CHUNK = 10;

export interface Failure {
    readonly summary: string;
    readonly violations: readonly string[];
}

// The seeds a suite of `total` from `first` runs, after scaling, `least` at the fewest.
export const seedsOf = (first: number, total: number, least = 1): number[] =>
    Array.from({ length: Math.max(least, Math.round(total * SEED_SCALE)) }, (_, at) => first + at);

const failureIn = (report: Report): Failure | undefined =>
    report.violations.length === 0 ? undefined : { summary: report.summary, violations: report.violations.slice(0, 5) };

// One seed's summary and first violations, or undefined when every check held.
export const failureOf = async (seed: number, options: ScenarioOptions = {}): Promise<Failure | undefined> => failureIn(await runScenario(seed, options));

export interface GovernedChunk {
    readonly seeds: readonly number[];
    // One of its seeds, run governed, keeping what the run reached.
    readonly failureOf: (seed: number) => Promise<Failure | undefined>;
    // How often its seeds' runs reached what the per-close checks are about; a seed no test has run (a filtered run)
    // runs here.
    readonly reached: () => Promise<GovernanceReached>;
}

const governedChunk = (seeds: readonly number[]): GovernedChunk => {
    const reachedBy = new Map<number, GovernanceReached>();
    const failureOfSeed = async (seed: number): Promise<Failure | undefined> => {
        const report = await runScenario(seed, { governance: true });
        const reached = noGovernanceReached();
        addReached(reached, report.observer.governance);
        reachedBy.set(seed, reached);
        return failureIn(report);
    };
    return {
        seeds,
        failureOf: failureOfSeed,
        reached: async () => {
            const total = noGovernanceReached();
            for (const seed of seeds) {
                if (!reachedBy.has(seed)) {
                    await failureOfSeed(seed);
                }
                addReached(total, reachedBy.get(seed) ?? noGovernanceReached());
            }
            return total;
        },
    };
};

// A governed suite's seeds in chunks of ten, at least one: a governed seed costs about four of the others (more
// closes, more owners, more entries), and ten of them reach contested tags, laws taking effect, a handover and
// registrations between them.
export const governedChunksOf = (first: number, total: number): GovernedChunk[] => {
    const seeds = seedsOf(first, total, GOVERNED_CHUNK);
    return Array.from({ length: Math.ceil(seeds.length / GOVERNED_CHUNK) }, (_, at) => governedChunk(seeds.slice(at * GOVERNED_CHUNK, (at + 1) * GOVERNED_CHUNK)));
};
