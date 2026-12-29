// IS THIS BROWSER SLOWER THAN THAT ONE? Two sides, A (what people have) and B (what may replace it), each an engine, the
// windows' program on it and what that is started with. They are run by turns for many rounds, and each figure is compared
// within its round (rounds.ts, stats.ts).
//
//   sudo node scripts/speed/compare.ts --engine <folder> --program <program> [--b-engine <folder>] [--b-program <program>]
//       [--switch=<switch>]… [--b-switch=<switch>]… [--rounds 12] [--minutes 60] [--only speedometer,memory] [--json <file>]
//
// B is A but for what is said of it, so with none of the three it is A against itself, which has to come out as "no
// difference seen". `--switch` is for both.
//
// Needs Xvfb, setpriv and tar. Root, because only root is told what memory a page's process holds; the browser runs as
// nobody all the same. Its profiles are kept in memory where there is room, for a disk has its own ups and downs
// (TMPDIR names another folder). Exits 0 whatever the verdicts are, and 1 where it could not measure.
import { chmodSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Side } from "./browser.ts";
import { chromiumOf, FIGURES, type FigureName, type Measured, type Place, RUNS } from "./figures.ts";
import { isMemoryKnown } from "./processes.ts";
import { report, type Result } from "./report.ts";
import { type Name, orderOf } from "./rounds.ts";
import { Screen } from "./screen.ts";
import { serve } from "./site.ts";
import { compare, geometricMean, type Pair } from "./stats.ts";
import { fetchSuite } from "./suite.ts";

/** One run may be held up by what has nothing to do with either side. More than these, and it is one of them that cannot be measured. */
const MISSES = 4;

const { values } = parseArgs({
    options: {
        engine: { type: "string" },
        program: { type: "string" },
        switch: { type: "string", multiple: true, default: [] },
        "b-engine": { type: "string" },
        "b-program": { type: "string" },
        "b-switch": { type: "string", multiple: true, default: [] },
        rounds: { type: "string", default: "12" },
        minutes: { type: "string", default: "60" },
        only: { type: "string" },
        json: { type: "string" },
    },
});
const { engine, program, json } = values;
if (engine === undefined || program === undefined) {
    throw new Error("usage: compare.ts --engine <folder> --program <program> [--b-engine <folder>] [--b-program <program>] [--b-switch=<switch>]…");
}
const sides: Readonly<Record<Name, Side>> = {
    a: { engine: resolve(engine), program: resolve(program), switches: values.switch },
    b: {
        engine: resolve(values["b-engine"] ?? engine),
        program: resolve(values["b-program"] ?? program),
        switches: [...values.switch, ...values["b-switch"]],
    },
};
const only = new Set((values.only?.split(",") ?? Object.keys(FIGURES)) as FigureName[]);
for (const name of only) {
    if (!(name in FIGURES)) {
        throw new Error(`no such figure: ${name}. There are ${Object.keys(FIGURES).join(", ")}`);
    }
}
if (only.has("memory") && !isMemoryKnown) {
    only.delete("memory");
    console.log("Memory is left out: only root is told what a page's process holds.");
}

/** In memory where a gigabyte is free there. */
const isRoomInMemory = (): boolean => {
    try {
        const { bavail, bsize } = statfsSync("/dev/shm");
        return bavail * bsize > 2 ** 30;
    } catch {
        return false;
    }
};
const folder = mkdtempSync(join(process.env["TMPDIR"] ?? (isRoomInMemory() ? "/dev/shm" : "/tmp"), "browser-speed-"));
// The browser's own user goes through it to its profile.
chmodSync(folder, 0o711);
// However this ends: a browser ends by itself once nobody is at the other end of its wire, and the screen with this program.
process.once("exit", () => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
for (const signal of ["SIGINT", "SIGTERM"]) {
    // Not once: a second one (`timeout` sends two) would end this before the folder is gone.
    process.on(signal, () => process.exit(1));
}

type Samples = Map<FigureName, Record<Name, number[]>>;

/** One round: each of `runs` on both sides. What one of a pair could not measure is left out of both. */
const measure = async (runs: typeof RUNS, round: number, place: Place, missed: (why: unknown) => void): Promise<Samples> => {
    const samples: Samples = new Map([...only].map((name) => [name, { a: [], b: [] }]));
    for (const [at, { run }] of runs.entries()) {
        const both: Partial<Record<Name, Measured>> = {};
        try {
            for (const name of orderOf(round + at)) {
                both[name] = await run(sides[name], place);
            }
        } catch (error) {
            missed(error);
            continue;
        }
        for (const [figure, sample] of samples) {
            const [a, b] = [both.a?.[figure], both.b?.[figure]];
            if (a !== undefined && b !== undefined) {
                sample.a.push(a);
                sample.b.push(b);
            }
        }
    }
    return samples;
};

const began = performance.now();
const minutes = (): number => (performance.now() - began) / 60_000;
const place: Place = { folder, screen: await Screen.open(folder), pages: await serve(import.meta.dirname), suite: await serve(await fetchSuite()) };
const runs = RUNS.filter(({ gives }) => gives.some((name) => only.has(name)));
const rounds: Partial<Record<FigureName, Pair[]>> = {};
// Before anything else, and a side that does not start ends it here.
const [a, b] = [
    { ...sides.a, chromium: await chromiumOf(sides.a, place) },
    { ...sides.b, chromium: await chromiumOf(sides.b, place) },
];
const result = (): Result => ({
    a,
    b,
    processors: `${cpus().length} of ${cpus()[0]?.model.trim()}`,
    loads,
    minutes: minutes(),
    rounds,
    figures: Object.fromEntries(
        Object.entries(rounds)
            .filter(([, pairs]) => pairs.length > 1)
            .map(([name, pairs]) => [name, compare(pairs, FIGURES[name as FigureName].worse, only.size)]),
    ),
});
const loads: number[] = [];
let misses = 0;
const missed = (why: unknown): void => {
    misses += 1;
    console.log(`  one run is left out: ${why instanceof Error ? why.message : String(why)}`);
    if (misses > MISSES) {
        throw new Error(`${misses} runs could not be measured`, { cause: why });
    }
};

let longest = 0;
// Always an even number of them, so that each side went first as often as the other.
const asked = Math.ceil(Number(values.rounds) / 2) * 2;
for (let round = 0; round < asked; round += 1) {
    if (round % 2 === 0 && round > 0 && minutes() + 2 * longest > Number(values.minutes)) {
        console.log(`No time for more rounds in ${values.minutes} minutes.`);
        break;
    }
    const before = minutes();
    loads.push(loadavg()[0] ?? 0);
    for (const [name, samples] of await measure(runs, round, place, missed)) {
        if (samples.a.length > 0) {
            (rounds[name] ??= []).push({ a: geometricMean(samples.a), b: geometricMean(samples.b) });
        }
    }
    longest = Math.max(longest, minutes() - before);
    console.log(
        `round ${round + 1}, ${minutes().toFixed(1)} minutes: ${Object.entries(rounds)
            .map(([name, pairs]) => `${name} ${pairs.at(-1)?.a.toFixed(1)} and ${pairs.at(-1)?.b.toFixed(1)}`)
            .join(", ")}`,
    );
    if (json !== undefined && round % 2 === 1) {
        writeFileSync(json, `${JSON.stringify(result(), null, 4)}\n`);
    }
}
console.log(`\n${report(result())}`);
process.exit();
