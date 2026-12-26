import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { requires } from "../requires.js";

// What a failed run says of the commit its work started from, against a real repository: which failures are the change's,
// found by running the failing file with the base's own files at its own path, and never by hiding one or passing the run.

const SUITES = join(import.meta.dir, "../../bin/suites.mjs");
const namespace = requires(
    spawnSync("unshare", ["--mount", "--propagation", "private", "sh", "-c", 'mount -t tmpfs none "$0"', tmpdir()], { timeout: 10_000 }).status === 0,
    "CAP_SYS_ADMIN (unshare --mount)",
    // CI's verify-machine job runs it, in a privileged container (checks.yml).
    { lane: "machine" },
);

let root = "";
let top = "";
let pkg = "";
let logs = "";

const git = (...args: string[]): string => {
    const ran = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd: top, encoding: "utf8" });
    expect({ args, status: ran.status, stderr: ran.status === 0 ? "" : ran.stderr }).toEqual({ args, status: 0, stderr: "" });
    return ran.stdout.trim();
};
const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), text);
};

const TEST_OF = `import { double, triple } from "./maths.ts";
test("doubles", () => expect(double(2)).toBe(4));
test("triples", () => expect(triple(2)).toBe(6));
test("was never right", () => expect(double(2)).toBe(5));
`;

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "base-verdict-")));
    top = join(root, "repo");
    pkg = join(top, "_tools", "maths");
    logs = join(root, "logs", "terminals");
    mkdirSync(top);
    git("init", "-q", "-b", "main");
    write("_tools/maths/package.json", JSON.stringify({ name: "@example/maths" }));
    write("_tools/maths/src/maths.ts", `import { two } from "./numbers/two.ts";\nexport const double = (n: number) => n * two;\nexport const triple = (n: number) => n * 3;\n`);
    write("_tools/maths/src/numbers/two.ts", "export const two = 2;\n");
    write("_tools/maths/src/maths.test.ts", TEST_OF);
    git("add", ".");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "work");
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const suites = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, TEST_WORKERS: "1", INTENTIC_TERMINAL_LOGS_DIR: logs, INTENTIC_TURN_OWNER: "conv-1" };
    // Off CI, which is where the lines are said: under GitHub Actions bun names a file as `::group::`, not as a heading.
    delete env["CI"];
    delete env["GITHUB_ACTIONS"];
    delete env["SUITES_BASE"];
    const ran = spawnSync("node", [SUITES, ...args], { cwd: pkg, encoding: "utf8", env });
    const lines = ran.stderr.split("\n");
    const from = lines.findIndex((line) => line.startsWith("suites: at main@") || line.startsWith("suites: this checkout is "));
    return { status: ran.status, said: from === -1 ? [] : lines.slice(from).filter((line) => line !== "" && !line.startsWith("suites: the largest")) };
};
// The time a look took is no two runs' the same.
const steady = (said: readonly string[]): string[] => said.map((line) => line.replace(/run there now, [\d.]+ s/u, "run there now"));

// The change: `two` is replaced by a wrong constant beside it, the test gains a claim, and the base's files are gone or
// different on disk.
const change = (): void => {
    rmSync(join(pkg, "src/numbers/two.ts"));
    write("_tools/maths/src/numbers/pair.ts", "export const pair = 3;\n");
    write("_tools/maths/src/maths.ts", `import { pair } from "./numbers/pair.ts";\nexport const double = (n: number) => n * pair;\nexport const triple = (n: number) => n * 3;\n`);
    write("_tools/maths/src/maths.test.ts", `${TEST_OF}test("halves", () => expect(double(1)).toBe(0.5));\n`);
    git("add", ".");
    git("commit", "-qm", "work");
};

test.skipIf(!namespace.runs)(namespace.title("each failure is said to pass, fail or be absent at the base, once by running it there and then from the record"), () => {
    change();
    const at = `main@${git("rev-parse", "main").slice(0, 9)}, where this work started`;
    const first = suites("maths");
    expect({ ...first, said: steady(first.said) }).toEqual({
        status: 1,
        said: [
            `suites: at ${at} (run there now):`,
            "  passes there: src/maths.test.ts > doubles",
            "  not there, a new test: src/maths.test.ts > halves",
            "  also fails there: src/maths.test.ts > was never right",
        ],
    });
    // What it laid over the tree was its own process's alone.
    expect({ pair: existsSync(join(pkg, "src/numbers/pair.ts")), two: existsSync(join(pkg, "src/numbers/two.ts")), status: git("status", "--porcelain") }).toEqual({
        pair: true,
        two: false,
        status: "",
    });
    expect(readdirSync(join(root, "logs", "test-outcomes"))).toHaveLength(1);
    const second = suites("maths");
    expect(second.status).toBe(1);
    expect(second.said).toEqual([
        `suites: at ${at}:`,
        "  passes there (seen 0m ago): src/maths.test.ts > doubles",
        "  not there, a new test: src/maths.test.ts > halves",
        "  also fails there (seen 0m ago): src/maths.test.ts > was never right",
    ]);
});

test.skipIf(!namespace.runs)(namespace.title("a file that does not load is told from one that never did"), () => {
    write("_tools/maths/src/broken.test.ts", `import "./never-was.ts";\ntest("runs", () => {});\n`);
    git("add", ".");
    git("commit", "-qm", "a file main cannot load either");
    git("branch", "-f", "main");
    rmSync(join(pkg, "src/numbers/two.ts"));
    const { status, said } = suites("src/");
    expect({ status, said: steady(said).slice(1) }).toEqual({
        status: 1,
        said: ["  passes there: src/maths.test.ts > threw outside any test", "  also fails there: src/broken.test.ts > threw outside any test"],
    });
});

test("a checkout that changed nothing says its failures are the commit's own, and a passing run says nothing", () => {
    const { status, said } = suites("maths");
    expect({ status, said }).toEqual({ status: 1, said: [`suites: this checkout is main@${git("rev-parse", "main").slice(0, 9)} unchanged, so these fail there`] });
    expect(suites("maths", "-t", "triples")).toEqual({ status: 0, said: [] });
});
