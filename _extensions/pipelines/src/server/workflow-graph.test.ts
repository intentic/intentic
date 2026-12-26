import type { PipelineStatus } from "@intentic/sandbox-contract/schemas/ci";
import { type ReportedJob, resolveRun } from "./workflow-graph.js";

// The graph of a run, resolved from its workflow file: `needs` names job ids, the jobs API reports display names, and
// matrices and called workflows pull the two further apart. Then every declared job is drawn as GitHub draws it.

const ran = (names: readonly string[], status: PipelineStatus = "success"): ReportedJob[] => names.map((name) => ({ name, status }));

// Each job of the graph as `name <- what it waits on`, in the order drawn; a job nothing declares waits on nobody known.
const wired = (yaml: string, reported: readonly ReportedJob[], called: Readonly<Record<string, string>> = {}): string[] =>
    (resolveRun(yaml, reported, new Map(Object.entries(called))) ?? []).map((job) => `${job.name} <- ${job.needs?.join(", ") ?? "?"}`);

const RELEASE = ".github/workflows/release.yml";
const release = `
on:
  workflow_call:
jobs:
  plan: {}
  build:
    needs: plan
  arm:
    needs: plan
  publish:
    needs: [plan, build, arm]
`;

describe("matching what the run reported to what its file declares", () => {
    it.each<[string, string, string[], Record<string, string>, string[]]>([
        [
            "needs in both spellings, drawn in declared order, with a name nothing declares last and unwired",
            `jobs:\n  changes: {}\n  base:\n    needs: changes\n  images:\n    needs: [base, changes]\n`,
            ["mystery", "images", "changes", "base"],
            {},
            ["changes <- ", "base <- changes", "images <- base, changes", "mystery <- ?"],
        ],
        [
            // A plain startsWith would let `verify` swallow `verify-core`'s jobs as its own.
            "a call whose file was not fetched: several jobs of one declaration, claimed by the longest label",
            `jobs:\n  verify: {}\n  verify-core:\n    needs: verify\n    uses: ./.github/workflows/verify.yml\n  ship:\n    needs: verify-core\n`,
            ["verify", "verify-core / verify", "verify-core / e2e", "ship"],
            {},
            ["verify <- ", "verify-core / verify <- verify", "verify-core / e2e <- verify", "ship <- verify-core / verify, verify-core / e2e"],
        ],
        [
            // Waiting for a call means waiting for the job that finishes it.
            "a called file, drawn as the chain it declares, its root where the caller hung",
            `jobs:\n  preflight: {}\n  release:\n    needs: preflight\n    uses: ./${RELEASE}\n  announce:\n    needs: release\n`,
            ["preflight", "release / plan", "release / build", "release / arm", "release / publish", "announce"],
            { [RELEASE]: release },
            [
                "preflight <- ",
                "release / plan <- preflight",
                "release / build <- release / plan",
                "release / arm <- release / plan",
                "release / publish <- release / plan, release / build, release / arm",
                "announce <- release / publish",
            ],
        ],
        [
            "another repository's file, whose own `./` call stays in that repository",
            `jobs:\n  review:\n    uses: org/shared/.github/workflows/review.yml@abc\n  ship:\n    needs: review\n`,
            ["review / prepare", "review / report / post", "ship"],
            {
                "org/shared/.github/workflows/review.yml@abc": `jobs:\n  prepare: {}\n  report:\n    needs: prepare\n    uses: ./.github/workflows/report.yml\n`,
                "org/shared/.github/workflows/report.yml@abc": `jobs:\n  post: {}\n`,
            },
            ["review / prepare <- ", "review / report / post <- review / prepare", "ship <- review / report / post"],
        ],
        [
            "the newer `$/` spelling of a call",
            `jobs:\n  plan:\n    uses: $/.github/workflows/plan.yml\n`,
            ["plan / plan"],
            { ".github/workflows/plan.yml": `jobs:\n  plan: {}\n` },
            ["plan / plan <- "],
        ],
        [
            "a ring of calls, stopped at the repeat",
            `jobs:\n  loop:\n    uses: ./b.yml\n`,
            ["loop / back / loop"],
            { "b.yml": `jobs:\n  back:\n    uses: ./a.yml\n`, "a.yml": `jobs:\n  loop:\n    uses: ./b.yml\n` },
            ["loop / back / loop <- "],
        ],
        [
            // A matrix skipped before it expanded is reported by the expression itself.
            "names written as expressions, by what they evaluated to",
            `jobs:\n  build:\n    name: "Build: \${{ matrix.os }}"\n  test:\n    name: "Test (\${{ matrix.suite }}): \${{ matrix.os }}"\n    needs: build\n  lint:\n    name: Lint everything\n    needs: test\n`,
            ["Build: ubuntu", "Build: windows", "Test (${{ matrix.suite }}): ${{ matrix.os }}", "Lint everything"],
            {},
            [
                "Build: ubuntu <- ",
                "Build: windows <- ",
                "Test (${{ matrix.suite }}): ${{ matrix.os }} <- Build: ubuntu, Build: windows",
                "Lint everything <- Test (${{ matrix.suite }}): ${{ matrix.os }}",
            ],
        ],
        [
            "a called job named only by an expression, pinned by its caller's name",
            `jobs:\n  changes: {}\n  linux:\n    name: Build pnpr\n    needs: changes\n    uses: ./build.yml\n`,
            ["changes", "Build pnpr / ubuntu-2404"],
            { "build.yml": `jobs:\n  build:\n    name: \${{ inputs.os }}\n` },
            ["changes <- ", "Build pnpr / ubuntu-2404 <- changes"],
        ],
        [
            "nothing guessed for an unreported job named by nothing but an expression",
            `jobs:\n  build: {}\n  legs:\n    name: \${{ matrix.os }}\n    needs: build\n  ship:\n    needs: [build, legs]\n`,
            ["build", "ship"],
            {},
            ["build <- ", "ship <- build"],
        ],
    ])("%s", (_, yaml, reported, called, expected) => {
        expect(wired(yaml, ran(reported), called)).toEqual(expected);
    });

    it("marks a matrix on every leg, and keeps a matrix of calls the caller's own", () => {
        const matrix = (id: string, more = "") => `  ${id}:\n    needs: build\n    strategy:\n      matrix:\n        leg: [a, b]\n${more}`;
        const yaml = `jobs:\n  build: {}\n${matrix("e2e")}${matrix("test", "    uses: ./.github/workflows/test.yml\n")}`;
        const called = new Map([[".github/workflows/test.yml", `jobs:\n  unit: {}\n`]]);
        const jobs = resolveRun(yaml, ran(["build", "e2e (a)", "e2e (b)", "test (a) / unit"]), called) ?? [];
        expect(jobs.map((job) => [job.name, job.matrix, job.needs])).toEqual([
            ["build", undefined, []],
            ["e2e (a)", "e2e", ["build"]],
            ["e2e (b)", "e2e", ["build"]],
            ["test (a) / unit", "test", ["build"]],
        ]);
    });
});

describe("jobs the run did not report", () => {
    const ci = `jobs:\n  preflight: {}\n  release:\n    needs: preflight\n    uses: ./${RELEASE}\n  images:\n    needs: [release, preflight]\n`;
    const drawn = (yaml: string, reported: ReportedJob[]) =>
        (resolveRun(yaml, reported, new Map([[RELEASE, release]])) ?? []).map((job) => `${job.name}: ${job.status}`);

    it("wait while the run goes, and never ran once it is over", () => {
        const yaml = `jobs:\n  build: {}\n  slow:\n    needs: build\n  ship:\n    needs: slow\n`;
        expect(drawn(yaml, ran(["build"], "running"))).toEqual(["build: running", "ship: queued", "slow: queued"]);
        expect(drawn(yaml, ran(["build", "ship"]))).toEqual(["build: success", "ship: success", "slow: skipped"]);
    });

    // GitHub reports a skipped call as one job under the caller's name, and draws the called file's jobs in its place.
    it("stand in for a skipped call, linked to its page; a call that failed whole stays the job to read", () => {
        const skipped: ReportedJob[] = [...ran(["preflight"], "failed"), ...ran(["release", "images"], "skipped")];
        expect(drawn(ci, skipped)).toEqual([
            "preflight: failed",
            "images: skipped",
            "release / arm: skipped",
            "release / build: skipped",
            "release / plan: skipped",
            "release / publish: skipped",
        ]);
        expect(wired(ci, skipped, { [RELEASE]: release })).toContain("images <- preflight, release / publish");
        expect(resolveRun(ci, skipped, new Map([[RELEASE, release]]))?.find((job) => job.name === "release / plan")).toMatchObject({ standIn: 1 });
        const failed: ReportedJob[] = [...ran(["preflight"]), ...ran(["release"], "failed"), ...ran(["images"], "skipped")];
        expect(wired(ci, failed, { [RELEASE]: release })).toEqual(["preflight <- ", "release <- preflight", "images <- preflight, release"]);
    });
});

// A file being edited is often neither, and the board then draws the run from the forge's own job list.
it.each([
    ["not a workflow", `name: ci\non: push\n`],
    ["not a mapping", `just a string`],
    ["empty", ``],
    ["not YAML", `jobs:\n  build: {\n  ship: [`],
])("a file that is %s draws nothing", (_, yaml) => {
    expect(resolveRun(yaml, ran(["build"]))).toBeUndefined();
});
