import { readFileSync } from "node:fs";
import { INTEGRATION_MARKERS, MANUAL_MARKERS } from "./_tools/constants/src/test-suites.mjs";

// Mutation testing: what the suite would notice if the code broke, not just whether it ran. Opt-in marker for the
// `test-strength` chore (the maintenance extension's book, src/chores/probes.ts there), which refuses to run without
// it. Mutates the daemon's steering/rule-resolution code, the part expensive to get wrong; a real dependency, since
// `pnpm dlx` can't resolve its own plugins. The contract's chore book left for that extension on 2026-11-26 (its copy
// here is frozen), so it is no longer mutated here.

// The unit suites of the package under mutation; `suites` is not used since its integration run would spend the
// machine per mutant.
const UNIT_RUN = `bun test --conditions=@intentic/src ${[...INTEGRATION_MARKERS, ...MANUAL_MARKERS].map((marker) => `--path-ignore-patterns '**/*.${marker}.test.*'`).join(" ")}`;

// The root .gitignore's patterns, which Stryker reads as its own (the same syntax): build output, caches and secrets
// stay out of the copy below without a second list to keep in step.
const GITIGNORED = readFileSync(new URL(".gitignore", import.meta.url), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
    packageManager: "pnpm",
    // Stryker has no bun runner: the command runner spawns the suites per mutant, so per-test coverage is unavailable
    // and every mutant costs one full run of the package.
    testRunner: "command",
    plugins: [],
    commandRunner: {
        command: `cd _sandbox/sandbox && ${UNIT_RUN}`,
    },
    // On a copy under tempDirName, never in place. In place, Stryker writes each mutated file over the owner's own and
    // puts it back only when it exits normally: runs killed partway left instrumented code in the owner's tree (12,956
    // files on 2026-12-02; 15 on 2026-12-03, backed up already instrumented and instrumented again), and even a
    // healthy run kept those files changed for its whole length, where a commit could pick them up. The copy needs no
    // install of its own: Stryker links every node_modules it finds in the repository into the copy at the same path
    // (`symlinkNodeModules`), and pnpm's links inside them are relative, so packages and workspace siblings resolve in
    // the original tree, while the suites import the mutated files relatively, from the copy.
    inPlace: false,
    // What the copy holds: what git would, so none of a build's output. Not less: the daemon's unit suites read files
    // across the repository by path (extension manifests, the contract's goldens, the site's connect scripts, the bun
    // preload in _tools), and a copy that left out the site failed one of them. Stryker leaves out node_modules and
    // .git by itself.
    ignorePatterns: GITIGNORED,
    // Off: bun strips types without checking them, so a mutant's type error can't fail a run. Left at its default, it
    // rewrites every .ts/.vue/.mjs under any src/ it copies (`// @ts-nocheck` on top, `@ts-expect-error` stripped)
    // for nothing; when runs were in place, that rewrite is what a run killed before its restore left in the owner's
    // tree on 2026-12-02.
    disableTypeChecks: false,
    reporters: ["json"],
    coverageAnalysis: "off",
    mutate: [
        "_sandbox/sandbox/src/agent/verification/agent-diagnostics.ts",
        "_sandbox/sandbox/src/agent/tools/agent-shell-edits.ts",
        "_sandbox/sandbox/src/agent/verification/agent-verification.ts",
        "_sandbox/sandbox/src/agent/verification/agent-viewing.ts",
        "_sandbox/sandbox/src/agent/verification/turn-checks.ts",
        "_sandbox/sandbox/src/rules/*.ts",
        "!**/*.test.ts",
        "!**/*.integration.test.ts",
        "!**/testing.ts",
        "!**/*.testing.ts",
    ],
    // For Stryker's own exit code and report colour, not the chore: its real floor lives in the maintenance book's
    // chores.ts. `break: null` keeps a low score from failing this command: the probe judges a run by its report,
    // not its exit code.
    thresholds: { high: 80, low: 60, break: null },
    // Outside the repo tree, so the copy and a run's files never drag into a search or a file listing.
    tempDirName: "/tmp/intentic-stryker",
    // The copy goes when a run fails too, not only when it passes (the default): each one holds the whole source tree,
    // and the chore retries a failing run. A run killed by a signal still leaves its copy there.
    cleanTempDir: "always",
    incrementalFile: "/tmp/intentic-stryker/incremental.json",
};
