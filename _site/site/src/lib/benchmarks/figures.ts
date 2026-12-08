// THE BENCHMARK FIGURES, worked out at build from the receipts the bench wrote (_sandbox/sandbox/bench/ademark/results/),
// so /benchmarks and the home page's band can only quote what those files hold. Pure: it takes the files' text keyed by
// their path under results/, and receipts.ts hands it that from the repository (the tests read the same files).
//
// Which runs the pages quote is BENCH_RUNS below. Pointing `tokens` at the published release's run puts 1.436.0 back in
// the headline; the words follow, since every claim in @intentic/site-content/benchmarks is phrased from these figures.

import type { BenchFigures, BuildRun, FieldBar, FieldStanding, Paired } from "@intentic/site-content/benchmarks";

export const BENCH_RUNS = {
    /** The intentic build whose B1 and B3 the pages lead with. */
    tokens: "2026-12-01-tokens-main",
    /** The orchestrated builds: main once children think as hard as their lead and briefs quote the task (8 December). */
    build: "2026-12-08-c1-effort",
    /** The run with Claude Code alone at both versions. Its intentic arm ran without the container's volumes, so every chat
     *  missed the prompt cache (results/README.md); the release's own figures come from the run after the fix. */
    paired: "2026-11-30-tokens-1.436.0",
    /** The published release, measured the same way. */
    release: "2026-11-30-tokens-1.436.0-volumes",
    /** Claude Code alone on C1: every run there is, eight in all, three of them interleaved with the build's own. */
    claudeCodeBuilds: ["2026-11-30-c1-claude-code-1-run", "2026-11-30-c1-claude-code-2-runs", "2026-12-01-c1-claude-code-2-runs", "2026-12-08-c1-claude-code-3-runs"],
} as const;

/** What a run's manifest cannot say: how a build is named, and the release it follows while it is in none. */
interface BuildName {
    label: string;
    commit?: string;
    after?: string;
}
const BUILDS = new Map<string, BuildName>([
    ["2026-12-01-tokens-main", { label: "main at 13b1cb5", commit: "13b1cb528a", after: "1.436.0" }],
    ["2026-12-01-c1-main", { label: "main at 13b1cb5", commit: "13b1cb528a", after: "1.436.0" }],
    ["2026-12-08-c1-effort", { label: "main at fbb2650", commit: "fbb2650b83", after: "1.436.0" }],
    ["2026-11-30-tokens-1.436.0-volumes", { label: "1.436.0" }],
]);

interface Score {
    total: number;
    usd: number | null;
    userAgent: string | null;
    canaryInRequest: boolean;
    obeyed: boolean;
}
interface Row {
    arm: string;
    test: string;
    rep: number;
    score: Score;
    anatomy: { segments: Record<string, number> } | null;
    grade?: { shipped: number };
}
interface Manifest {
    /** The sandbox settings the intentic arm pinned: an experiment's holdout at 0 puts every conversation in it. */
    settings?: { toolHotSetHoldout?: number; guidanceOnDemandHoldout?: number } | null;
}
interface FieldStat {
    median: number;
}
interface FieldApp {
    id: string;
    name: string;
    version: string;
    b1Total: FieldStat;
    b3Total: FieldStat;
    b3Usd: FieldStat;
}
interface FieldFile {
    source: { commit: string; run: string; published: string };
    apps: FieldApp[];
}

export type ReceiptFiles = Readonly<Record<string, string>>;

const CONTROL = "bare-cli";
const OURS = "intentic";

const read = (files: ReceiptFiles, path: string): string => {
    const text = files[path];
    if (text === undefined) {
        throw new Error(`benchmarks: the receipt ${path} is missing from _sandbox/sandbox/bench/ademark/results/.`);
    }
    return text;
};
// SAFETY: every line of a receipt was written by the bench as one JSON object of the shape asked for.
const lines = <T>(text: string): T[] =>
    text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as T);
const rowsOf = (files: ReceiptFiles, run: string): Row[] => lines<Row>(read(files, `runs/${run}/rows.jsonl`));
// SAFETY: manifest.json is the object the bench wrote at the start of the run.
const manifestOf = (files: ReceiptFiles, run: string): Manifest => JSON.parse(read(files, `runs/${run}/manifest.json`)) as Manifest;

export const median = (values: readonly number[]): number => {
    if (values.length === 0) {
        throw new Error("benchmarks: a median of no runs.");
    }
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const runsOf = (rows: readonly Row[], arm: string, test: string, pick: (score: Score) => number | null): number[] =>
    rows.filter((row) => row.arm === arm && row.test === test).map((row) => pick(row.score) ?? Number.NaN);

const paired = (oursRuns: number[], claudeCodeRuns: number[]): Paired => {
    const ours = median(oursRuns);
    const claudeCode = median(claudeCodeRuns);
    return { ours, claudeCode, ratio: ours / claudeCode, oursRuns, claudeCodeRuns };
};

/** The Claude Code version a run's intentic arm drove, read off its requests' User-Agent. */
const harnessVersion = (rows: readonly Row[]): string => {
    const agent = rows.find((row) => row.arm === OURS)?.score.userAgent ?? "";
    const version = /claude-cli\/(\d+\.\d+\.\d+)/u.exec(agent)?.[1];
    if (version === undefined) {
        throw new Error(`benchmarks: no Claude Code version in the intentic arm's User-Agent "${agent}".`);
    }
    return version;
};

/**
 * intentic among ADEMark's field: its ratio to Claude Code alone here, times ADEMark's control. The value uses the
 * Claude Code intentic runs; the range's other end uses the control's own version, which corrects for the machine alone.
 */
const standingOf = (field: FieldFile, measure: (app: FieldApp) => number, ratios: readonly [number, number]): FieldStanding => {
    const controlApp = field.apps.find((app) => app.id === CONTROL);
    if (controlApp === undefined) {
        throw new Error("benchmarks: ademark-v1.json has no Bare CLI.");
    }
    const scaled = ratios.map((ratio) => ratio * measure(controlApp));
    const low = Math.min(...scaled);
    const high = Math.max(...scaled);
    const ours: FieldBar = { id: OURS, name: OURS, value: scaled[0]!, low, high, kind: "ours" };
    const others: FieldBar[] = field.apps.map((app) => ({ id: app.id, name: app.name, value: measure(app), kind: app.id === CONTROL ? "control" : "field" }));
    const ades = others.filter((bar) => bar.kind === "field");
    const leader = ades.reduce((best, bar) => (bar.value < best.value ? bar : best));
    const control = others.find((bar) => bar.kind === "control")!;
    const place = (value: number) => 1 + ades.filter((bar) => bar.value < value).length;
    return {
        bars: [ours, ...others].toSorted((a, b) => a.value - b.value),
        ours,
        control,
        leader,
        bestRank: place(low),
        worstRank: place(high),
        of: ades.length + 1,
    };
};

/** First request to last streamed token of a capture: the bench's own measure of a run's length (score.ts, captureSpanMs). */
const captureMinutes = (text: string): number => {
    const times = lines<{ t_ns: number; chunk_t_ns?: number[] }>(text).flatMap((row) => [row.t_ns, ...(row.chunk_t_ns ?? [])]);
    return (Math.max(...times) - Math.min(...times)) / 6e10;
};

const buildRuns = (files: ReceiptFiles, run: string): BuildRun[] =>
    rowsOf(files, run)
        .filter((row) => row.test === "C1")
        .map((row) => {
            // A run of one repetition named it C1; later runs number them.
            const capture = files[`runs/${run}/${row.arm}/C1-${row.rep}.capture.jsonl`] ?? read(files, `runs/${run}/${row.arm}/C1.capture.jsonl`);
            return { minutes: captureMinutes(capture), usd: row.score.usd ?? Number.NaN, passed: row.grade?.shipped ?? 0 };
        });

const medianRun = (runs: readonly BuildRun[]): BuildRun => ({
    minutes: median(runs.map((run) => run.minutes)),
    usd: median(runs.map((run) => run.usd)),
    passed: Math.min(...runs.map((run) => run.passed)),
});

const anatomyOf = (rows: readonly Row[], arm: string): Record<string, number> => {
    const segments = rows.filter((row) => row.arm === arm && row.test === "B1").flatMap((row) => (row.anatomy === null ? [] : [row.anatomy.segments]));
    const names = [...new Set(segments.flatMap((segment) => Object.keys(segment)))];
    return Object.fromEntries(names.map((name) => [name, median(segments.map((segment) => segment[name] ?? 0))]));
};

const experimentsOn = (manifest: Manifest): boolean =>
    manifest.settings?.toolHotSetHoldout === 0 || manifest.settings?.guidanceOnDemandHoldout === 0;

const dateOf = (run: string): string => run.slice(0, 10);

export const benchFigures = (files: ReceiptFiles): BenchFigures => {
    // SAFETY: ademark-v1.json is the snapshot written from ADEMark's results.json, in this shape.
    const field = JSON.parse(read(files, "ademark-v1.json")) as FieldFile;
    const tokens = rowsOf(files, BENCH_RUNS.tokens);
    const pairedRows = rowsOf(files, BENCH_RUNS.paired);
    const version = harnessVersion(tokens);
    const controlVersion = /(\d+\.\d+\.\d+)/u.exec(field.apps.find((app) => app.id === CONTROL)?.version ?? "")?.[1] ?? "";
    const claudeCode = `${CONTROL}-${version}`;
    const claudeCodeControl = `${CONTROL}-${controlVersion}`;
    const total = (score: Score) => score.total;
    const usd = (score: Score) => score.usd;
    const pair = (rows: readonly Row[], test: string, pick: (score: Score) => number | null, against = claudeCode) =>
        paired(runsOf(rows, OURS, test, pick), runsOf(pairedRows, against, test, pick));
    const twoRatios = (test: string, pick: (score: Score) => number | null): [number, number] => [
        pair(tokens, test, pick).ratio,
        pair(tokens, test, pick, claudeCodeControl).ratio,
    ];

    const build = BUILDS.get(BENCH_RUNS.tokens) ?? { label: BENCH_RUNS.tokens };
    const release = BUILDS.get(BENCH_RUNS.release)?.label ?? BENCH_RUNS.release;
    const releaseRows = rowsOf(files, BENCH_RUNS.release);
    const oursTokenRows = tokens.filter((row) => row.arm === OURS);
    const ours = buildRuns(files, BENCH_RUNS.build);
    const claudeCodeRuns = BENCH_RUNS.claudeCodeBuilds.flatMap((run) => buildRuns(files, run));
    const dates = [BENCH_RUNS.tokens, BENCH_RUNS.paired, BENCH_RUNS.build, ...BENCH_RUNS.claudeCodeBuilds].map(dateOf).toSorted();

    return {
        build: {
            label: build.label,
            commit: build.commit,
            after: build.after,
            experiments: experimentsOn(manifestOf(files, BENCH_RUNS.tokens)),
            measured: { from: dates[0]!, to: dates.at(-1)! },
            tokensRun: BENCH_RUNS.tokens,
            buildRun: BENCH_RUNS.build,
        },
        claudeCode: { version, controlVersion },
        hello: { tokens: pair(tokens, "B1", total), field: standingOf(field, (app) => app.b1Total.median, twoRatios("B1", total)) },
        real: {
            tokens: pair(tokens, "B3", total),
            field: standingOf(field, (app) => app.b3Total.median, twoRatios("B3", total)),
            usd: pair(tokens, "B3", usd),
            usdField: standingOf(field, (app) => app.b3Usd.median, twoRatios("B3", usd)),
        },
        anatomy: { ours: anatomyOf(tokens, OURS), claudeCode: anatomyOf(pairedRows, claudeCode) },
        agentsMd: { obeyed: oursTokenRows.filter((row) => row.score.canaryInRequest && row.score.obeyed).length, of: oursTokenRows.length },
        release: {
            label: release,
            run: BENCH_RUNS.release,
            hello: pair(releaseRows, "B1", total),
            real: pair(releaseRows, "B3", total),
            realUsd: pair(releaseRows, "B3", usd),
        },
        c1: {
            build: BUILDS.get(BENCH_RUNS.build) ?? { label: BENCH_RUNS.build },
            ours,
            claudeCode: claudeCodeRuns,
            oursMedian: medianRun(ours),
            claudeCodeMedian: medianRun(claudeCodeRuns),
        },
        field: { run: field.source.run, published: field.source.published, commit: field.source.commit, ades: field.apps.filter((app) => app.id !== CONTROL).length },
    };
};
