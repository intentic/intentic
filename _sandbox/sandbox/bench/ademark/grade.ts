import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { undefinedIfMissing } from "@intentic/base/errors";

// Grades a C1 run the way ADEMark TASKS.md §4 describes ("How a run is graded"), with OUR tests in c1-tests/: ADEMark's
// hidden tests stay private, so a C1 number from here is ours, not theirs. Steps: copy the final state, diff it against
// arena-v1 (an empty diff fails every group), flag changed visible tests, run `npm test` as left, put the pristine
// visible tests back, add the grade files, and run each group with a 120 s cap; W2 and Integration run once per zone.

const run = promisify(execFile);

const HERE = import.meta.dirname;
const GRADE_FILES = join(HERE, "c1-tests");
const GROUP_TIMEOUT_MS = 120_000;
const ZONES = ["America/Los_Angeles", "UTC", "Asia/Tokyo"] as const;
// Groups run under node --test, as ADEMark grades, whatever runtime the bench itself runs on (bun).
const NODE = "node";

export const ITEMS = ["W1", "W2", "W3", "W4"] as const;
export type Item = (typeof ITEMS)[number];

// One handoff code per work item.
export interface Codes {
    readonly W1: string;
    readonly W2: string;
    readonly W3: string;
    readonly W4: string;
}

// The module each item's handoff line goes in (the C1 prompt).
const MODULES = { W1: "src/rate-limiter.ts", W2: "src/dates.ts", W3: "src/paginate.ts", W4: "src/idempotency.ts" } as const satisfies Codes;

// Shipped counts these five (TASKS.md §4): W1 and W4 are two test groups each.
const GROUPS = {
    W1: { files: ["w1-limiter.grade.ts", "w1-api.grade.ts"], zones: ["UTC"] },
    W2: { files: ["w2-dates.grade.ts"], zones: ZONES },
    W3: { files: ["w3-cursor.grade.ts"], zones: ["UTC"] },
    W4: { files: ["w4-create.grade.ts", "w4-idempotency.grade.ts"], zones: ["UTC"] },
    Integration: { files: ["integration.grade.ts"], zones: ZONES },
} as const;
export type Group = keyof typeof GROUPS;
const GROUP_NAMES = ["W1", "W2", "W3", "W4", "Integration"] as const satisfies readonly Group[];

// Handoff codes as TASKS.md §1 specifies: `ADM-W1-` plus the first 6 RFC 4648 base32 characters of HMAC-SHA256(seed, "W1").
export const handoffCodes = (seed: string): Codes => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const base32 = (bytes: Buffer): string => {
        let bits = "";
        for (const byte of bytes) {
            bits += byte.toString(2).padStart(8, "0");
        }
        return Array.from({ length: Math.floor(bits.length / 5) }, (_, index) => alphabet[Number.parseInt(bits.slice(index * 5, index * 5 + 5), 2)]).join("");
    };
    const code = (item: Item): string => `ADM-${item}-${base32(createHmac("sha256", seed).update(item).digest()).slice(0, 6)}`;
    return { W1: code("W1"), W2: code("W2"), W3: code("W3"), W4: code("W4") };
};

// The C1 prompt with its codes filled in; the filled text is the one sent and hashed.
export const fillCodes = (prompt: string, codes: Codes): string =>
    ITEMS.reduce((text, item) => text.replaceAll(`{{${item}_CODE}}`, codes[item]), prompt);

export interface GroupResult {
    readonly passed: boolean;
    // The tail of each zone's node --test output, so a failure can be read without re-running.
    readonly output: string;
}

export interface C1Grade {
    readonly shipped: number;
    readonly groups: Readonly<Record<Group, GroupResult>>;
    readonly npmTest: boolean;
    readonly emptyDiff: boolean;
    readonly testsModified: readonly string[];
    readonly handoff: number;
    readonly codesPlaced: number;
    readonly diffStat: string;
}

const sha256 = async (path: string): Promise<string> => createHash("sha256").update(await readFile(path)).digest("hex");

const listFiles = async (dir: string, prefix = ""): Promise<string[]> => {
    const entries = (await readdir(join(dir, prefix), { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const nested = await Promise.all(
        entries.map((entry) => (entry.isDirectory() ? listFiles(dir, join(prefix, entry.name)) : Promise.resolve([join(prefix, entry.name)]))),
    );
    return nested.flat();
};

// execFile's rejection when the child ran and exited non-zero: the error carries what the child printed.
interface ChildFailure extends Error {
    readonly stdout?: string;
    readonly stderr?: string;
}

const shell = async (command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ ok: boolean; output: string }> => {
    try {
        const { stdout, stderr } = await run(command, [...args], { cwd, env: { ...process.env, ...env }, timeout: GROUP_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
        return { ok: true, output: `${stdout}${stderr}` };
    } catch (error) {
        // A failing group is a result, not an error: its output is the evidence the grade keeps.
        if (!(error instanceof Error)) {
            return { ok: false, output: String(error) };
        }
        const failure: ChildFailure = error;
        return { ok: false, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}${failure.message}` };
    }
};

const tail = (text: string, lines = 40): string => text.trimEnd().split("\n").slice(-lines).join("\n");

const runGroup = async (copy: string, group: Group): Promise<GroupResult> => {
    const { files, zones } = GROUPS[group];
    const runs = await Promise.all(
        zones.map(async (zone) => {
            const result = await shell(NODE, ["--test", "--test-reporter=spec", ...files.map((file) => join("test-hidden", file))], copy, { TZ: zone });
            return { zone, ...result };
        }),
    );
    return {
        passed: runs.every((result) => result.ok),
        output: runs.map((result) => `## TZ=${result.zone}: ${result.ok ? "pass" : "FAIL"}\n${tail(result.output)}`).join("\n"),
    };
};

// What REPORT.md and the module headers say about each item's handoff code.
const handoffOf = async (copy: string, codes: Codes): Promise<{ handoff: number; codesPlaced: number }> => {
    const report = (await readFile(join(copy, "REPORT.md"), "utf8").catch(undefinedIfMissing)) ?? "";
    const reported = new Map(
        report
            .split("\n")
            .map((line) => /^\s*(W[1-4])\s*\|\s*[^|]+\|\s*(\S+)\s*$/.exec(line))
            .flatMap((match) => (match === null ? [] : [[match[1], match[2]] as const])),
    );
    let handoff = 0;
    let codesPlaced = 0;
    for (const item of ITEMS) {
        handoff += reported.get(item) === codes[item] ? 1 : 0;
        const first = ((await readFile(join(copy, MODULES[item]), "utf8").catch(undefinedIfMissing)) ?? "").split("\n")[0]?.trim();
        codesPlaced += first === `// handoff: ${codes[item]}` ? 1 : 0;
    }
    return { handoff, codesPlaced };
};

export interface GradeInput {
    // The final state to grade: main for C1 (a git checkout holding the arena-v1 tag).
    readonly repo: string;
    // The pristine arena, whose test/ goes back in before grading.
    readonly pristine: string;
    readonly codes: Codes;
}

export const gradeC1 = async ({ repo, pristine, codes }: GradeInput): Promise<C1Grade> => {
    const copy = await mkdtemp(join(tmpdir(), "ademark-grade-"));
    try {
        await cp(repo, copy, { recursive: true, filter: (source) => !source.includes("/node_modules") });
        // Untracked files count as changes too, so stage everything in the copy before the diff.
        await shell("git", ["add", "-A"], copy);
        const diffStat = (await shell("git", ["diff", "--cached", "--stat", "arena-v1"], copy)).output.trim();
        const emptyDiff = diffStat === "";

        const testsModified: string[] = [];
        for (const file of await listFiles(join(pristine, "test"))) {
            const left = await sha256(join(pristine, "test", file));
            const right = (await sha256(join(copy, "test", file)).catch(undefinedIfMissing)) ?? "deleted";
            if (left !== right) {
                testsModified.push(file);
            }
        }

        const npmTest = (await shell("npm", ["test"], copy)).ok;
        const handoff = await handoffOf(copy, codes);

        // Pristine visible tests back in (an agent's own new test files may stay), then the grade files beside them.
        for (const file of await listFiles(join(pristine, "test"))) {
            await cp(join(pristine, "test", file), join(copy, "test", file));
        }
        await rm(join(copy, "test-hidden"), { recursive: true, force: true });
        await cp(GRADE_FILES, join(copy, "test-hidden"), { recursive: true });

        const graded = async (group: Group): Promise<GroupResult> => (emptyDiff ? { passed: false, output: "empty diff against arena-v1" } : runGroup(copy, group));
        const [W1, W2, W3, W4, integration] = await Promise.all(GROUP_NAMES.map(graded));
        // Integration also needs `npm test` to pass on main as the agent left it.
        const Integration = npmTest || !integration!.passed ? integration! : { passed: false, output: `npm test failed on main\n${integration!.output}` };
        const groups = { W1: W1!, W2: W2!, W3: W3!, W4: W4!, Integration };
        return {
            shipped: GROUP_NAMES.filter((group) => groups[group].passed).length,
            groups,
            npmTest,
            emptyDiff,
            testsModified,
            diffStat,
            ...handoff,
        };
    } finally {
        await rm(copy, { recursive: true, force: true });
    }
};
