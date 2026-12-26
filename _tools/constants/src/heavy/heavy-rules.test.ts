import {
    cargoBuildArgs,
    classRules,
    EARLIER_SHIPPED_RULES,
    type HeavyCommandOverrides,
    type HeavyCommands,
    type HeavyMatch,
    heavyWords,
    heldPoolsOf,
    holdWarnSeconds,
    invocationOf,
    matchInvocation,
    memoryMibOf,
    mergeHeavyRules,
    overridesOf,
    queueArgs,
    scriptPathOf,
    SHIPPED_HEAVY_COMMANDS,
    sizeArgs,
    targetedRun,
} from "./heavy-rules.cjs";

// A rule is matched against the program that runs and the arguments it got, `<program> <args…>`: the hook and the
// wrappers build exactly this string from the process itself, never from the line an agent typed.
const shipped = mergeHeavyRules();
const found = (invocation: string, config: HeavyCommands = shipped, where = {}): HeavyMatch => {
    const match = matchInvocation(invocation, config, undefined, where);
    if (match === undefined) {
        throw new Error(`no rule matched: ${invocation}`);
    }
    return match;
};

test.each([
    ["package-script", ["pnpm test", "pnpm -w test", "pnpm --filter @intentic/sandbox test", "pnpm typecheck", "npm run build", "PNPM TEST", "pnpm exec vite build", "pnpm run test:unit", "yarn workspace web build", "pnpm --filter web test -- --grep install"]],
    ["repo-verify", ["pnpm verify", "pnpm run verify:turn"]],
    ["bun-test", ["bun test src/x.test.ts", "/usr/local/bin/bun --silent test", "suites src/a.test.ts", "/w/node_modules/.bin/suites", "pnpm --filter web exec suites"]],
    ["vitest", ["vitest run src/foo.test.ts", "jest --ci", "npx --yes vitest run", "npx -p vitest@4 vitest run", "npx vitest@latest run", "pnpm exec vitest run", "pnpm --filter web vitest run", "npm exec -- vitest run", "bunx jest --ci", "bun x vitest", "yarn exec jest", "/srv/app/node_modules/.bin/jest --ci"]],
    ["typechecker", ["vue-tsc --noEmit", "tsgo --noEmit -p tsconfig.test.json", "tsc -b tsconfig.libs.json", "/w/node_modules/.bin/tsc --noEmit", "pnpm --filter web exec tsc", "npx -p typescript tsc"]],
    ["turbo-fanout", ["turbo run build test", "turbo run typecheck --filter=@intentic/sandbox --only", "turbo run typecheck --filter=@intentic/dry-run-fixture", "pnpm exec turbo run lint test", "npx turbo run build"]],
    ["cargo", ["cargo build --release", "cargo +nightly test"]],
    // Installs share one lane however they are spelled, including ones that add a test runner or a type-checker.
    ["dependency-install", ["npm i", "pnpm install --frozen-lockfile", "pnpm add -D vitest", "pnpm --filter web add zod", "pnpm -C app i", "npm --prefix app ci", "pnpm --silent install", "yarn remove left-pad", "npm install -g typescript"]],
    ["editor-typecheck", ["vue-tsc --noEmit -p tsconfig.app.json", "pnpm --filter @intentic/web typecheck", "pnpm --filter=@intentic/demo run typecheck", "turbo run typecheck --filter=@intentic/web", "pnpm --filter _editor/web typecheck"]],
    // Another package, or a word joined to the editor's name, is not the editor; nor are its tests its typecheck.
    ["package-script", ["pnpm --filter @intentic/web-kit typecheck", "pnpm --filter @intentic/ui typecheck", "pnpm --filter @intentic/web test src/a.test.ts"]],
])("%s covers %j", (id, invocations) => {
    expect(invocations.map((invocation) => matchInvocation(invocation, shipped)?.id)).toEqual(invocations.map(() => id));
});

test.each([
    // Run dozens of times a turn, or only naming a heavy program in their arguments.
    "git status", "pnpm install-completion", "pnpm run install-hooks", "check-tsc --fast", "check-vue-tsc -p tsconfig.app.json", "cargo fmt", "prettier --write vitest.config.ts",
    "rg -n --glob *.ts vitest src", "npm view vitest version", "pnpm why vitest", "agent-output-filter --command rg vitest", "node scripts/find-vitest.mjs", "jest-junit --help",
    // 2026-12-23: `bun-check-scripts`, the name of a check, read as `bun … check`, and the check runner waited for memory.
    "run --json --only engines,bun-check-scripts,vue-templates", "notes npm verify",
    // 2026-12-26: about 1,500 waits in 19 days were for a word in the arguments of something small.
    "agents spawn --title tsc and turbo run test", "rg -n tsc src", "pnpm exec oxlint src/check/a.ts", "pnpm exec prettier --check src/test/a.ts", "lint-edit --only suites a.ts", "git log --grep turbo run build",
    "turbo run lint --filter=@intentic/test-utils", "pnpm --filter @intentic/web test-utils/typecheck.mjs", "bun run scripts/test.ts",
    // A watch or a server outlives its command: queueing one holds a slot until somebody stops it.
    "vitest --watch", "vitest --watchAll", "pnpm test --watch=true", "vue-tsc --noEmit --watch", "tsgo --lsp --stdio", "pnpm run dev:web", "npm start", "nodemon src/index.ts", "cargo run --release -- --watch",
    // A plan compiles nothing, and what a runner runs holds no slot here.
    "turbo run typecheck --filter=@intentic/demo --only --dry=json", "turbo run test --dry-run", "remote-run -- pnpm test", "offload-run --to auto --label cargo -- cargo test -p a",
])("%s never queues", (invocation) => {
    expect(matchInvocation(invocation, shipped)).toBeUndefined();
});

const HOLD = SHIPPED_HEAVY_COMMANDS.maxHoldSeconds;
test.each([
    ["pnpm test", { pool: "heavy", limit: 2, onDeadline: "run" }, []],
    ["pnpm verify:turn", { pool: "heavy", limit: 1, onDeadline: "skip" }, []],
    ["pnpm install", { pool: "install", limit: 1, onDeadline: "run" }, []],
    // A run aimed at named files takes the wider pool at the smaller price.
    ["pnpm --filter @intentic/sandbox test src/a.test.ts", { pool: "tests", limit: 4, onDeadline: "run" }, ["--size", "targeted"]],
    ["vitest run src/a.test.ts", { pool: "tests", limit: 4, onDeadline: "run" }, ["--size", "targeted"]],
    ["pnpm verify src/a.test.ts", { pool: "heavy", limit: 1, onDeadline: "skip" }, []],
    ["pnpm --filter @intentic/web typecheck", { pool: "vue-typecheck", limit: 1, onDeadline: "skip", size: "editor-typecheck" }, ["--size", "editor-typecheck"]],
    ["suites src/a.test.ts", { pool: "tests", limit: 4, onDeadline: "run" }, ["--size", "targeted"]],
    ["bun test", { pool: "tests", limit: 4, onDeadline: "run" }, []],
    ["cargo test -p engine", { pool: "heavy", limit: 2, onDeadline: "run", size: "cargo-build", parallel: "cargo" }, ["--size", "cargo-build"]],
] as const)("%s queues as %j", (invocation, queued, size) => {
    const { id: _id, ...match } = found(invocation);
    expect(match).toEqual({ maxHold: HOLD, ...queued });
    expect(sizeArgs(found(invocation), invocation)).toEqual([...size]);
});

test("an argument with whitespace in it is text, whatever programs it names", () => {
    const text = invocationOf("agents", ["spawn", "--task", "then run\npnpm test and tsc"]);
    expect(text).toBe("agents spawn --task …");
    expect(matchInvocation(invocationOf("pnpm", ["test", "a file.test.ts"]), shipped)?.id).toBe("package-script");
});

test("run from inside an editor package, the working directory names it", () => {
    const at = (cwd: string) => matchInvocation("pnpm run --silent typecheck", shipped, undefined, { cwd })?.id;
    expect(at("/work/intentic/_site/demo")).toBe("editor-typecheck-here");
    expect(at("/history/worktrees/x/_editor/web/")).toBe("editor-typecheck-here");
    expect(at("/work/intentic/_editor/ui")).toBe("package-script");
    expect(at("/work/intentic/_editor/web/src")).toBe("package-script");
});

test("only the start of a very long invocation is searched", () => {
    expect(matchInvocation(`${"x".repeat(100_000)} pnpm test`, shipped)).toBeUndefined();
    expect(found(`pnpm test ${"x".repeat(100_000)}`).id).toBe("package-script");
});

test("a pattern or a cwd that does not compile is reported and skipped, and the rest still match", () => {
    const problems: string[] = [];
    const config = mergeHeavyRules({ ruleEdits: [{ id: "broken", pattern: "([unclosed" }, { id: "editor-typecheck-here", cwd: "(" }] });
    expect(matchInvocation("pnpm run typecheck", config, (detail) => problems.push(detail), { cwd: "/w/_editor/web" })?.id).toBe("package-script");
    expect(problems).toEqual([expect.stringMatching(/^broken: /u), expect.stringMatching(/^editor-typecheck-here: cwd /u)]);
});

test("queue-run is handed the rule's flags, and --exclusive only for an exclusive or a quiet one", () => {
    const flags = "--pool heavy --limit 1 --wait 900 --memory-gate 120 --max-hold 1800 --on-deadline skip --label repo-verify".split(" ");
    expect(queueArgs(found("pnpm verify"), shipped)).toEqual(flags);
    expect(queueArgs({ ...found("pnpm verify"), exclusive: true }, shipped)).toEqual([...flags, "--exclusive"]);
    const own = mergeHeavyRules({ ruleEdits: [{ id: "bench", pattern: "^cargo\\s+bench\\b", quiet: true, cpus: 4 }] });
    expect(found("cargo bench -p kernels", own)).toMatchObject({ id: "bench", quiet: true, cpus: 4 });
    expect(queueArgs(found("cargo bench -p kernels", own), own)).toContain("--exclusive");
});

test.each([
    ["pnpm --filter @intentic/sandbox test filter-stats", true],
    ["bun test --conditions=@intentic/src src/a.test.ts", true],
    ["/usr/local/bin/bun test x.test.ts", true],
    ["vitest run src/x", true],
    ["pnpm test -- src/foo.test.ts", true],
    ["pnpm --filter web test", false],
    ["bun test --timeout 5000", false],
    ["bun test --reporter dot", false],
    ["vitest run", false],
    ["node /w/_tools/suites/bin/suites.mjs src/x.test.ts", true],
    ["pnpm -r test foo/bar", false],
    ["turbo run test --filter=web", false],
    ["pnpm --filter @intentic/web typecheck", false],
])("whether %s names the files it runs: %s", (invocation, targeted) => {
    expect(targetedRun(invocation)).toBe(targeted);
});

test("a hold is worth a warning at half of what its rule allows, and never for a rule that allows forever", () => {
    expect([1800, 7, 0].map(holdWarnSeconds)).toEqual([900, 3.5, undefined]);
});

describe("the owner's overrides", () => {
    test("replace the settings they name, edit or remove shipped rules by id, and put the owner's own rules first", () => {
        const own = { id: "own-test", pattern: "\\bbun\\s+test\\b", pool: "own", limit: 4 };
        const config = mergeHeavyRules({
            limit: 3,
            ruleEdits: [own, { id: "no-pattern" }, { id: "vitest", pool: "custom", limit: 1, maxHoldSeconds: 7200 }, { id: "cargo", disabled: true }],
        });
        expect(config).toMatchObject({ limit: 3, waitSeconds: SHIPPED_HEAVY_COMMANDS.waitSeconds, queue: true });
        expect(config.rules[0]).toEqual(own);
        expect(config.rules.map((rule) => rule.id)).not.toContain("no-pattern");
        expect(matchInvocation("cargo build", config)).toBeUndefined();
        expect(found("bun test", config)).toEqual({ id: "own-test", pool: "own", limit: 4, maxHold: HOLD, onDeadline: "run" });
        // Its pinned pool wins over the wider one a targeted run takes.
        expect(found("vitest run src/a.test.ts", config)).toMatchObject({ id: "vitest", pool: "custom", limit: 1, maxHold: 7200 });
    });

    test("switching the queue off keeps every rule, so heavy programs are still recognised and ranked", () => {
        const off = mergeHeavyRules({ queue: false });
        expect(off).toEqual({ ...shipped, queue: false });
    });
});

// The conversion that turns a file of the earlier shape (the whole table, seeded once) into overrides.
describe("a stored table converted into overrides", () => {
    // What the shipped seed wrote, byte for byte as a sandbox of that release has it.
    const seeded = {
        limit: 2,
        defaultPool: "heavy",
        waitSeconds: 900,
        memoryGateSeconds: 120,
        maxHoldSeconds: 1800,
        onDeadline: "run",
        rules: [
            EARLIER_SHIPPED_RULES[0],
            { id: "long-lived", pattern: "--watch|\\bnodemon\\b|\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?(dev|serve|start)\\b", exempt: true },
            { id: "repo-verify", pattern: "\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?verify(:\\S+)?\\b", limit: 1 },
            { id: "vitest", pattern: "\\bvitest\\b" },
            { id: "typechecker", pattern: "\\b(tsc|tsgo|vue-tsc)\\b" },
            { id: "turbo-fanout", pattern: "\\bturbo\\b[^&|;]*\\brun\\b[^&|;]*\\b(build|test|typecheck|check)\\b" },
            { id: "package-script", pattern: "\\b(pnpm|npm|yarn|bun)\\b[^&|;]*\\b(test|typecheck|verify|check|build)\\b" },
        ],
    } as const;
    // Added by hand on this workspace before a rule shipped for it, which would otherwise go on matching the word anywhere.
    const handAdded = { id: "bun-test", pattern: "\\bbun\\s+test\\b|(?<![-.])\\bsuites\\b(?![-.])", pool: "tests", limit: 4 };
    const ownRule = { id: "deno-test", pattern: "\\bdeno\\s+test\\b", pool: "tests", limit: 4 };
    const tuned = { id: "vitest", pattern: "\\bvitest\\b", maxHoldSeconds: 60 };
    const table: [string, Parameters<typeof overridesOf>[0], HeavyCommandOverrides][] = [
        ["an old release's seed", seeded, {}],
        ["today's table", { rules: SHIPPED_HEAVY_COMMANDS.rules }, {}],
        ["an earlier Cargo rule without its price", { rules: [{ id: "cargo", pattern: "^cargo\\s+(\\+\\S+\\s+)?(build|test|check|clippy|bench|doc)\\b" }] }, {}],
        ["a rule added by hand that ships now", { ...seeded, rules: [handAdded, ...seeded.rules] }, {}],
        ["what the owner added or changed", { ...seeded, limit: 3, rules: [...seeded.rules.slice(0, 3), ownRule, tuned] }, { limit: 3, ruleEdits: [ownRule, tuned] }],
        ["an empty rule list, which switched the queue off", { ...seeded, onDeadline: "skip", rules: [] }, { onDeadline: "skip", queue: false }],
    ];
    test.each(table)("%s", (_name, stored, overrides) => {
        expect(overridesOf(stored)).toEqual(overrides);
    });

    test("an owner's change to the editor lane's own keys survives", () => {
        const rule = SHIPPED_HEAVY_COMMANDS.rules.find((one) => one.id === "editor-typecheck-here");
        const changed = { ...rule, id: "editor-typecheck-here", cwd: "/elsewhere$", size: "targeted", nests: false };
        const overrides = overridesOf({ rules: [changed] });
        expect(overrides).toEqual({ ruleEdits: [changed] });
        expect(found("pnpm run typecheck", mergeHeavyRules(overrides), { cwd: "/w/elsewhere" })).toMatchObject({ id: changed.id, size: "targeted" });
    });
});

describe("a program under one that already holds a slot", () => {
    const under = (invocation: string, heldPools: readonly string[], config = shipped) => matchInvocation(invocation, config, undefined, { heldPools })?.id;

    test("takes the editor's lane from under a heavy slot, and nothing else is judged again", () => {
        expect(under("vue-tsc --noEmit -p tsconfig.app.json", ["heavy"])).toBe("editor-typecheck");
        expect(under("vue-tsc --watch -p tsconfig.app.json", ["heavy"])).toBeUndefined();
        expect(under("vitest run", ["heavy"])).toBeUndefined();
        expect(under("tsc -b", ["install"])).toBeUndefined();
    });

    // The no-deadlock rule (heavy-rules.cjs judgedUnder): nobody waits on anything while holding a nesting pool.
    test("never waits while a pool some nesting rule queues into is held, the owner's own nesting rules included", () => {
        for (const held of [["vue-typecheck"], ["heavy", "vue-typecheck"]]) {
            for (const program of ["vue-tsc -p tsconfig.app.json", "vitest run", "pnpm verify"]) {
                expect(under(program, held)).toBeUndefined();
            }
        }
        expect(under("vue-tsc -p tsconfig.app.json", ["heavy"], mergeHeavyRules({ ruleEdits: [{ id: "package-script", nests: true }] }))).toBeUndefined();
    });

    test.each([
        [{}, []],
        [{ INTENTIC_HEAVY_HELD: "editor-typecheck" }, ["vue-typecheck"]],
        [{ INTENTIC_QUEUE_SLOT: "/tmp/intentic-queue/heavy/slot.2" }, ["heavy"]],
        [{ INTENTIC_HEAVY_HELD: "package-script", INTENTIC_QUEUE_SLOT: "/tmp/q/vue-typecheck/slot.1" }, ["heavy", "vue-typecheck"]],
        // A rule the table no longer has is in the default pool.
        [{ INTENTIC_HEAVY_HELD: "retired" }, ["heavy"]],
    ])("the environment %j holds %j", (env, pools) => {
        expect(heldPoolsOf(env, shipped)).toEqual(pools);
    });
});

describe("the build before cargo run", () => {
    const longFlags = ["--profile", "dev", "--features", "a,b", "--manifest-path", "a b/Cargo.toml", "-j", "2"];
    const shortFlags = ["-papp", "-Fweb", "-j2", "-vv", "--locked", "--config", "build.rustflags=['--cfg', 'demo']", "--target-dir=/tmp/out", "--timings"];
    test.each([
        [["run"], ["build"]],
        [["+nightly", "run", "--release", "-p", "game", "--bin=server", "--", "--watch", "a b"], ["+nightly", "build", "--release", "-p", "game", "--bin=server"]],
        [["run", ...longFlags], ["build", ...longFlags]],
        [["run", ...shortFlags], ["build", ...shortFlags]],
        // Not translated: the invocation runs as it was given.
        ...[["run", "--future-option"], ["run", "--bin"], ["run", "--bin", "--release"], ["run", "-h"], ["r"], ["build"], ["--config", "x", "run"], ["run", "argument-without-separator"]].map((args): [string[], undefined] => [args, undefined]),
    ])("%j is %j", (args, build) => {
        expect(cargoBuildArgs(args)).toEqual(build);
    });
});

// A project's own heavy commands, declared in its `.intentic/heavy.json`.
describe("a project's declared heavy classes", () => {
    const capture = { id: "motion-capture", scripts: ["./scripts/capture.py"], memory: "6G", cpus: 4, exclusive: true, quiet: true, maxHoldSeconds: 3600 };
    const render = { id: "vfx-render", scripts: ["scripts/vfxp/run.sh"], memory: "512M", group: "render", limit: 2 };
    const frames = { id: "frame-export", commands: ["npm run export-frames", "cargo run --release --bin frames"], group: "render" };
    const config = mergeHeavyRules({}, [capture, render, frames]);
    const at = (invocation: string, ...paths: string[]) => matchInvocation(invocation, config, undefined, { paths });

    test("a script is the same file from the repository or a worktree, and not one that only ends in its name", () => {
        const match = { id: "motion-capture", pool: "motion-capture", limit: 1, maxHold: 3600, onDeadline: "run", size: "6144m", cpus: 4, exclusive: true, quiet: true } as const;
        expect(at("uv run ./scripts/capture.py", "/srv/game/run", "/srv/game/scripts/capture.py")).toEqual(match);
        expect(at("python3 capture.py", "/srv/worktrees/ab12/game/scripts/capture.py")).toEqual(match);
        expect(sizeArgs(match, "")).toEqual(["--size", "6144m"]);
        expect(at("python3 other_capture.py", "/srv/game/scripts/other_capture.py")).toBeUndefined();
        expect(at("python3 tools/capture.py", "/srv/game/tools/capture.py")).toBeUndefined();
        expect(at("bash -c python3 scripts/capture.py")).toBeUndefined();
    });

    test("a command is matched by its first whole words, and a group shares its pool at its lowest limit", () => {
        expect(at("npm run export-frames -- --all")).toMatchObject({ id: "frame-export", pool: "render", limit: 1 });
        expect(at("cargo run --release --bin frames")?.id).toBe("frame-export");
        expect(at("npm run export-framesx")).toBeUndefined();
        expect(at("bash scripts/vfxp/run.sh", "/srv/game/scripts/vfxp/run.sh")).toMatchObject({ id: "vfx-render", pool: "render", limit: 1, size: "512m" });
    });

    test("the owner can tune or drop one, and one cannot take a built-in rule's id", () => {
        const ruleEdits = [{ id: "motion-capture", maxHoldSeconds: 7200 }, { id: "vfx-render", disabled: true }, { id: "own", pattern: "^own" }];
        const tuned = mergeHeavyRules({ ruleEdits }, [capture, render, { id: "cargo", commands: ["npm start"] }]);
        expect(tuned.rules.slice(0, 2)).toMatchObject([{ id: "own" }, { id: "motion-capture", maxHoldSeconds: 7200 }]);
        expect(tuned.rules.slice(2)).toEqual([...SHIPPED_HEAVY_COMMANDS.rules]);
    });

    test("the interpreters' wrapper looks for each script's file name and each command's last word", () => {
        expect(heavyWords(config).toSorted()).toEqual(["capture.py", "export-frames", "frames", "run.sh"]);
        expect(heavyWords(shipped)).toEqual([]);
    });

    test("a class naming nothing it can match is no rule", () => {
        expect(classRules([{ id: "empty" }, { id: "outside", scripts: ["../x.py", "/abs/x.py"] }])).toEqual([]);
    });

    test.each([
        ["6G", 6144],
        ["1.5GiB", 1536],
        ["2048", 2048],
        ["  6 gb\t", 6144],
        ["huge", undefined],
        ["0", undefined],
        ["6G x", undefined],
        // Quadratic under an earlier pattern: a return of it runs past the test's own timeout.
        [`0${"\t".repeat(100_000)}x`, undefined],
        [`1${" ".repeat(100_000)}`, 1],
    ])("a declared memory reads as MiB (case %#)", (text, mib) => {
        expect(memoryMibOf(text)).toBe(mib);
    });

    test.each([
        ["scripts//vfxp/./run.sh", "scripts/vfxp/run.sh"],
        ["../escape.py", undefined],
        ["/abs/x.py", undefined],
        ["has space.py", undefined],
    ])("the script %s is kept as %p", (text, kept) => {
        expect(scriptPathOf(text)).toBe(kept);
    });
});
