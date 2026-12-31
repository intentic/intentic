import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { requires } from "../requires.js";
import { readImports } from "./closure.ts";
import { compareWith } from "./compare.ts";
import { type Limits, measure, type Subject } from "./measure.ts";
import { sealProblem } from "./sealed.ts";
import { type Asked, testsReaching } from "./subject.ts";
import { watchTrials } from "./watch.ts";

const room = requires(sealProblem(mkdtempSync(join(tmpdir(), "seal-"))) === undefined, "bubblewrap (bwrap) and the right to use it", {
    absentOnCi: "its containers may not make namespaces of their own",
});

const CODE = `export const isBig = (n: number): boolean => n > 3;
export const downTo = (n: number): number => {
    let left = n;
    while (left > 0) {
        left -= 1;
    }
    return left;
};
`;
const COMMAS = `export const commas = (text: string): number => {
    let count = 0;
    for (let at = text.indexOf(","); at !== -1; at = text.indexOf(",", at + 1)) {
        count += 1;
    }
    return count;
};
`;
const STRONG = `import { expect, test } from "bun:test";
import { downTo, isBig } from "./a.js";
test("four is big and three is not", () => {
    expect([isBig(4), isBig(3)]).toEqual([true, false]);
});
test("counts down", () => {
    expect(downTo(3)).toBe(0);
});
`;
const WEAK = `import { expect, test } from "bun:test";
import { isBig } from "./a.js";
test("answers something", () => {
    expect(isBig(9)).toBeDefined();
});
`;

const watch = watchTrials();
afterAll(watch.end);

let top = "";
let subject: Subject;
const asked: Asked = { dir: "p", name: "p", sources: ["p/src/a.ts"], within: ["p"] };
const limits: Limits = { jobs: 4, deadline: Date.now() + 10 * 60_000, say: () => undefined };
const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), text);
};
const subjectNow = (): Subject => ({ ...subject, tests: testsReaching(top, asked, readImports()), sources: new Map([["p/src/a.ts", CODE]]) });

beforeEach(() => {
    top = mkdtempSync(join(tmpdir(), "worth-"));
    const mine = mkdtempSync(join(tmpdir(), "worth-own-"));
    write("pnpm-lock.yaml", "");
    write("p/src/a.ts", CODE);
    write("p/src/strong.test.ts", STRONG);
    subject = {
        top,
        store: join(mine, "store"),
        bench: { bun: process.execPath, cwd: join(top, "p"), tmp: mine, cache: join(mine, "cache"), watch },
        tests: [],
        sources: new Map(),
    };
});

test.skipIf(!room.runs)(room.title("each fault is laid at the case that notices it, and the source is never touched"), async () => {
    const { tried } = await measure(subjectNow(), limits);
    const by = (line: number, kind: string): readonly string[] | undefined =>
        tried.find(({ fault }) => fault.line === line && fault.kind === kind)?.noticed;
    expect(by(1, "> became >=")).toEqual(["src/strong.test.ts > four is big and three is not"]);
    expect(by(4, "> became >=")).toEqual(["src/strong.test.ts > counts down"]);
    expect(by(4, "condition always false")).toEqual(["src/strong.test.ts > counts down"]);
    expect(readFileSync(join(top, "p/src/a.ts"), "utf8")).toBe(CODE);
});

test.skipIf(!room.runs)(
    room.title("a test that only passes through is asked where none that is about the code noticed, and not before"),
    async () => {
        write("p/src/b.ts", `import { isBig } from "./a.js";\nexport const both = (a: number, b: number): boolean => isBig(a) && isBig(b);\n`);
        write(
            "p/src/b.test.ts",
            `import { expect, test } from "bun:test";\nimport { both } from "./b.js";\ntest("both", () => expect([both(9, 9), both(9, 3)]).toEqual([true, false]));\n`,
        );
        const one = async (): Promise<readonly string[] | undefined> => {
            const { tried } = await measure({ ...subjectNow(), wanted: ({ line, kind }) => line === 1 && kind === "> became >=" }, limits);
            return tried[0]?.noticed;
        };
        expect(await one()).toEqual(["src/strong.test.ts > four is big and three is not"]);
        rmSync(join(top, "p/src/strong.test.ts"));
        write("p/src/weak.test.ts", WEAK);
        expect(await one()).toEqual(["src/b.test.ts > both"]);
    },
);

test.skipIf(!room.runs)(room.title("a program the test starts runs the broken code too"), async () => {
    rmSync(join(top, "p/src/strong.test.ts"));
    write("p/src/main.ts", `import { isBig } from "./a.js";\nconsole.log(isBig(3));\n`);
    write(
        "p/src/main.test.ts",
        `import { expect, test } from "bun:test";\nimport "./a.js";\ntest("prints", () => expect(Bun.spawnSync([process.execPath, "src/main.ts"]).stdout.toString()).toBe("false\\n"));\n`,
    );
    const { tried } = await measure({ ...subjectNow(), wanted: ({ line, kind }) => line === 1 && kind === "> became >=" }, limits);
    expect(tried.map(({ noticed }) => noticed)).toEqual([["src/main.test.ts > prints"]]);
});

test.skipIf(!room.runs)(room.title("a loop that never ends is laid at its file, and leaves the others their say"), async () => {
    write("p/src/commas.ts", COMMAS);
    write(
        "p/src/commas.test.ts",
        `import { expect, test } from "bun:test";\nimport { commas } from "./commas.js";\ntest("counts", () => expect(commas("a,b,c")).toBe(2));\n`,
    );
    write(
        "p/src/loads.test.ts",
        `import { expect, test } from "bun:test";\nimport { commas } from "./commas.js";\ntest("none", () => expect(commas("a")).toBe(0));\n`,
    );
    const both = { ...asked, sources: ["p/src/commas.ts"] };
    const { tried } = await measure(
        // Looks from the comma it is on for ever, and never gives the runner its turn to stop it.
        {
            ...subject,
            tests: testsReaching(top, both, readImports()),
            sources: new Map([["p/src/commas.ts", COMMAS]]),
            wanted: ({ kind, line }) => line === 3 && kind === "+ became -",
        },
        limits,
    );
    expect(tried.map(({ noticed }) => noticed)).toEqual([["src/commas.test.ts"]]);
});

test.skipIf(!room.runs)(room.title("a run that fills memory without end is stopped at its ceiling, and laid at its file"), async () => {
    const filling = `export const fill = (): number => {
    const kept: Uint8Array[] = [];
    for (let left = 3; left > 0; left = left - 1) {
        kept.push(new Uint8Array(4 * 1024 ** 2).fill(1));
    }
    return kept.length;
};
`;
    write("p/src/fill.ts", filling);
    write(
        "p/src/fill.test.ts",
        `import { expect, test } from "bun:test";\nimport { fill } from "./fill.js";\ntest("three", () => expect(fill()).toBe(3));\n`,
    );
    const full = { ...asked, sources: ["p/src/fill.ts"] };
    let killed = 0;
    // A lower ceiling than its own, so that this test does not take the gigabyte it is about.
    const low: typeof watch = {
        ...watch,
        started: (pid, ceiling, kill) =>
            watch.started(pid, Math.min(ceiling, 300 * 1024 ** 2), () => {
                killed += 1;
                kill();
            }),
    };
    const { tried } = await measure(
        {
            ...subject,
            bench: { ...subject.bench, watch: low },
            tests: testsReaching(top, full, readImports()),
            sources: new Map([["p/src/fill.ts", filling]]),
            wanted: ({ line, kind }) => line === 3 && kind === "- became +",
        },
        limits,
    );
    expect(tried.map(({ noticed }) => noticed)).toEqual([["src/fill.test.ts"]]);
    expect(killed).toBeGreaterThan(0);
});

test.skipIf(!room.runs)(room.title("what was learned is not asked again, and what time did not reach is counted, not guessed"), async () => {
    const late = await measure(subjectNow(), { ...limits, deadline: 0 });
    expect(new Set(late.tried.map(({ state }) => state))).toEqual(new Set(["not reached"]));
    const first = await measure(subjectNow(), limits);
    const again = await measure({ ...subjectNow(), bench: { ...subject.bench, bun: "/bin/false" } }, limits);
    expect(again.tried).toEqual(first.tried);
});

test.skipIf(!room.runs)(
    room.title("a run can write to no file but its own, reaches no network and sees no process or socket of the machine"),
    async () => {
        const reach = join(top, "p/src/reach.txt");
        write(
            "p/src/room.test.ts",
            `import { expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import "./a.js";
test("closed in", () => {
    expect(() => writeFileSync(${JSON.stringify(reach)}, "x")).toThrow();
    expect(() => writeFileSync("/proc/sysrq-trigger", "x")).toThrow();
    expect(readdirSync("/run")).toEqual([]);
    expect(Object.keys(networkInterfaces()).filter((name) => name !== "lo")).toEqual([]);
    expect(readdirSync("/proc").filter((name) => /^\\d+$/.test(name)).length).toBeLessThan(10);
    writeFileSync(tmpdir() + "/mine", "x");
});
`,
        );
        const { tests } = await measure(subjectNow(), { ...limits, deadline: 0 });
        const closed = tests.find(({ file }) => file === "src/room.test.ts");
        expect([Object.keys(closed?.cases ?? {}), closed?.unfit]).toEqual([["closed in"], []]);
        expect(existsSync(reach)).toBe(false);
    },
);

test.skipIf(!room.runs)(room.title("a cleanup that swapped a test for a weaker one is told each fault nobody notices any more"), async () => {
    const git = (...args: string[]): string =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: top, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "before");
    rmSync(join(top, "p/src/strong.test.ts"));
    write("p/src/weak.test.ts", WEAK);
    const { problem, tests, lost, noticedBefore } = await compareWith({
        ...subject,
        commit: git("rev-parse", "HEAD"),
        asked,
        named: false,
        imports: readImports(),
        limits,
    });
    expect([problem, tests]).toEqual([undefined, ["p/src/strong.test.ts"]]);
    expect(noticedBefore).toBeGreaterThan(0);
    expect(lost.filter(({ fault }) => fault.line === 1).map(({ fault, before }) => [fault.kind, before])).toContainEqual([
        "> became >=",
        ["src/strong.test.ts > four is big and three is not"],
    ]);
    // The weaker one still sees an answer that is not there.
    expect(lost.some(({ fault }) => fault.line === 1 && fault.kind === "nothing returned")).toBe(false);
});
