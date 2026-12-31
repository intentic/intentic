import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { INTEGRATION_NAME } from "../../../constants/src/test-suites.mjs";
import { covers, digest, type Mapped, mapTest } from "./coverage.ts";
import { brokenBy, type Fault, faultsIn } from "./faults.ts";
import { pool } from "./pool.ts";
import { type Bench, type Outcome, runTrial, type Trial } from "./trial.ts";

// WHAT THE TESTS NOTICE. Every fault of the sources asked about is served to the tests that run its line, and the cases
// that fail are the ones that noticed. What was learned is kept as it is learned, under a key that says what the tests
// and everything they load were, so a run that was stopped, or that ran out of time, goes on where it was.

// Raise when a trial would answer differently for the same code: everything learned before is then learned again.
const VERSION = "1";
// A process start costs more than most test files, so those are asked a dozen at a time.
const TOGETHER = 12;
// How many of the tests that only pass through a line are asked, where none that is about it noticed. A daemon module can
// have three hundred; a fault none of these catches is called unnoticed "by the N asked", which the report says.
const MOST_OTHERS = 24;
const SAY_EVERY_MS = 15_000;

export interface TestFile {
    readonly file: string;
    /** Changes with the test and everything it loads. */
    readonly key: string;
    /** One of the tests the question is about, which gets a verdict. */
    readonly own: boolean;
    /** The sources it is a test of, from the repository's top; everything it runs when left out. */
    readonly about?: readonly string[] | undefined;
}

export interface Subject {
    readonly bench: Bench;
    /** The repository's top directory. */
    readonly top: string;
    /** Where what is learned is kept between runs. */
    readonly store: string;
    readonly tests: readonly TestFile[];
    /** The text of each source to break, by path from the repository's top. */
    readonly sources: ReadonlyMap<string, string>;
    /** Which of its faults are asked about; all of them when left out. */
    readonly wanted?: ((fault: Fault) => boolean) | undefined;
}

export interface Limits {
    readonly jobs: number;
    /** When no more faults are started; what is left is counted. */
    readonly deadline: number;
    readonly say: (line: string) => void;
}

/** `file > case`, or `file` alone where the whole file fell over: it no longer loaded, or never ended. */
export type Noticer = string;

export const caseId = (file: string, name: string): string => `${file} > ${name}`;

export interface Tried {
    readonly fault: Fault;
    /** Whether a test ran its line and time allowed it to be tried. */
    readonly state: "tried" | "never run" | "not reached";
    readonly noticed: readonly Noticer[];
    /** How many test files were asked, and how many run the line. */
    readonly asked: number;
    readonly covering: number;
}

export interface Measured {
    readonly tests: readonly (Mapped & Pick<TestFile, "own" | "about">)[];
    readonly tried: readonly Tried[];
}

type OwnedMap = Mapped & Pick<TestFile, "own" | "about">;

const isAbout = ({ own, about }: OwnedMap, path: string): boolean => own && about?.includes(path) !== false;

// Says how far it is every so often, on a long stretch only.
const progress = (say: Limits["say"], what: string, total: number): (() => void) => {
    let done = 0;
    let said = Date.now();
    return () => {
        done += 1;
        if (Date.now() - said > SAY_EVERY_MS) {
            said = Date.now();
            say(`${what}: ${String(done)} of ${String(total)}`);
        }
    };
};

// Which cases failed that pass unbroken. A file that no longer reports did notice, all of it. Where a run said nothing at
// all it was killed or crashed, and the files are asked one at a time which of them it was.
const noticers = async (tests: readonly Mapped[], run: (files: readonly Mapped[]) => Promise<Outcome>): Promise<Noticer[]> => {
    const outcome = await run(tests);
    const passing = new Map(tests.map((test) => [test.file, test.cases]));
    const failed = outcome.cases
        .filter((found) => found.failed && passing.get(found.file)?.[found.name] !== undefined)
        .map(({ file, name }) => caseId(file, name));
    // An error between tests fails the run and names no case.
    const unnamed = outcome.code !== 0 && failed.length === 0 && tests.every(({ unfit }) => unfit.length === 0);
    if (outcome.cases.length > 0 && !unnamed) {
        return [...new Set([...failed, ...outcome.silent])];
    }
    if (tests.length === 1) {
        return outcome.code === 0 ? [] : tests.map(({ file }) => file);
    }
    const alone: Noticer[] = [];
    for (const test of tests) {
        alone.push(...(await noticers([test], run)));
    }
    return alone;
};

const inBatches = <T>(items: readonly T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const usual = (tests: readonly Mapped[]): Pick<Trial, "usualMs" | "slowestMs" | "peakBytes"> => ({
    usualMs: tests.reduce((sum, { ms }) => sum + ms, 0),
    slowestMs: Math.max(0, ...tests.map(({ slowestMs }) => slowestMs)),
    peakBytes: Math.max(0, ...tests.map(({ peakBytes }) => peakBytes)),
});

/**
 * Who notices `fault` among the tests that run its line: every one that is about its file, and only where none of those
 * does, the ones that pass through, until the first. That a test far away would fail too is no reason to do without the
 * one that says what broke, and asking them all made a package take an hour.
 */
export const whoNotices = async (subject: Subject, fault: Fault, covering: readonly OwnedMap[]): Promise<{ noticed: Noticer[]; asked: number }> => {
    const broken = { file: join(subject.top, fault.path), text: brokenBy(subject.sources.get(fault.path) ?? "", fault) };
    const run = (tests: readonly Mapped[]): Promise<Outcome> =>
        runTrial(subject.bench, { files: tests.map(({ file }) => file), broken, ...usual(tests) });
    const about = covering.filter((test) => isAbout(test, fault.path));
    const passing = covering.filter((test) => !isAbout(test, fault.path)).slice(0, MOST_OTHERS);
    const noticed = about.length === 0 ? [] : await noticers(about, run);
    let asked = about.length;
    if (noticed.length === 0) {
        for (const batch of inBatches(passing, TOGETHER)) {
            const found = await noticers(batch, run);
            asked += batch.length;
            noticed.push(...found);
            if (found.length > 0) {
                break;
            }
        }
    }
    return { noticed: noticed.toSorted(), asked };
};

interface Learned {
    readonly noticed: readonly Noticer[];
    readonly asked: number;
}

// A file a day, each dropped whole once it is old (subject.ts, pruneStore), so nothing here has to be rewritten.
const learnedIn = (dir: string): Map<string, Learned> => {
    const known = new Map<string, Learned>();
    mkdirSync(dir, { recursive: true });
    for (const line of readdirSync(dir).flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))) {
        try {
            const { k, noticed, asked } = JSON.parse(line) as Learned & { k: string };
            known.set(k, { noticed, asked });
        } catch {
            // the empty line at the end, or one cut short when a run was stopped
        }
    }
    return known;
};

export const measure = async (subject: Subject, { jobs, deadline, say }: Limits): Promise<Measured> => {
    const { bench, top, store, sources, wanted = () => true } = subject;
    const mapped: OwnedMap[] = [];
    const mapping = progress(say, "reading which test runs which line", subject.tests.length);
    await pool(subject.tests, jobs, async ({ file, key, own, about }) => {
        mapped.push({ ...(await mapTest(bench, { file, key: digest([VERSION, key]), top, store: join(store, "maps") })), own, about });
        mapping();
    });
    // The quick kind first, then the ones that load least, which test a thing most directly.
    const weight = new Map(mapped.map((test) => [test.file, Object.keys(test.lines).length]));
    const tests = mapped.toSorted(
        (a, b) =>
            Number(INTEGRATION_NAME.test(a.file)) - Number(INTEGRATION_NAME.test(b.file)) ||
            (weight.get(a.file) ?? 0) - (weight.get(b.file) ?? 0) ||
            (a.file < b.file ? -1 : 1),
    );

    const faults = [...sources].flatMap(([path, text]) => faultsIn(path, text)).filter(wanted);
    const known = learnedIn(join(store, "noticed"));
    const kept = join(store, "noticed", `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const asks = faults.map((fault) => {
        const covering = tests.filter((test) => covers(test, fault.path, fault.line));
        return { fault, covering, k: digest([VERSION, fault.id, ...covering.map((test) => `${test.key}${isAbout(test, fault.path) ? "+" : ""}`)]) };
    });
    const open = asks.filter(({ covering, k }) => covering.length > 0 && !known.has(k));
    say(
        `${String(faults.length)} faults in ${String(sources.size)} files, ${String(tests.length)} test files; ${String(open.length)} faults to try, the rest known or on lines no test runs`,
    );
    const trying = progress(say, "trying faults", open.length);
    await pool(
        open,
        jobs,
        async ({ fault, covering, k }) => {
            const found = await whoNotices(subject, fault, covering);
            known.set(k, found);
            appendFileSync(kept, `${JSON.stringify({ k, ...found })}\n`);
            trying();
        },
        () => Date.now() > deadline,
    );
    const tried = asks.map(({ fault, covering, k }): Tried => {
        const found = known.get(k);
        const state = covering.length === 0 ? "never run" : found === undefined ? "not reached" : "tried";
        return { fault, state, noticed: found?.noticed ?? [], asked: found?.asked ?? 0, covering: covering.length };
    });
    return { tests, tried };
};
