import {
    cargoBuildArgs,
    classRules,
    EARLIER_SHIPPED_RULES,
    type HeavyCommandOverrides,
    heavyWords,
    heldPoolsOf,
    holdWarnSeconds,
    MATCH_LIMIT,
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
const matched = (invocation: string, overrides: HeavyCommandOverrides = {}): string | undefined => matchInvocation(invocation, mergeHeavyRules(overrides))?.id;

const HOLD = SHIPPED_HEAVY_COMMANDS.maxHoldSeconds;

// What each fan-out an incident was made of looks like as the program that ran it.
test.each([
    ["pnpm test", "package-script"],
    ["pnpm -w test", "package-script"],
    ["pnpm --filter @intentic/sandbox test", "package-script"],
    ["pnpm typecheck", "package-script"],
    ["pnpm verify", "repo-verify"],
    ["pnpm run verify:turn", "repo-verify"],
    ["npm run build", "package-script"],
    ["yarn test", "package-script"],
    ["bun test src/x.test.ts", "package-script"],
    ["npx vitest run", "vitest"],
    ["vitest run src/foo.test.ts", "vitest"],
    ["jest --ci", "vitest"],
    ["vue-tsc --noEmit", "typechecker"],
    ["tsgo --noEmit -p tsconfig.test.json", "typechecker"],
    ["tsc -b tsconfig.libs.json", "typechecker"],
    ["turbo run build test", "turbo-fanout"],
    ["cargo build --release", "cargo"],
    ["cargo +nightly test", "cargo"],
])("the program %s is heavy under %s", (invocation, id) => {
    expect(matched(invocation)).toBe(id);
});

// Programs that must stay free: several run dozens of times per turn.
test.each([
    "git status",
    "pnpm install-completion",
    "pnpm run install-hooks",
    "node -e console.log(1)",
    "check-tsc --fast",
    "cargo fmt",
    "prettier --write vitest.config.ts",
])("the program %s is left alone", (invocation) => {
    expect(matched(invocation)).toBeUndefined();
});

// vitest and jest are heavy as the program that runs, by themselves or as the bin a package runner starts.
test.each([
    "npx --yes vitest run",
    "npx --no-install vitest run src/a.test.ts",
    "npx -p vitest@4 vitest run",
    "npx vitest@latest run",
    "pnpm exec vitest run src/a.test.ts",
    "pnpm --filter web exec vitest run",
    "pnpm --filter web vitest run",
    "pnpm dlx vitest run",
    "npm exec -- vitest run",
    "bunx jest --ci",
    "bun x vitest",
    "yarn vitest run",
    "yarn exec jest",
    "node_modules/.bin/vitest run",
    "/srv/app/node_modules/.bin/jest --ci",
])("%s runs vitest or jest", (invocation) => {
    expect(matched(invocation)).toBe("vitest");
});

// The word in another program's arguments runs neither, so it never waits for a slot or for memory.
test.each([
    "rg vitest",
    "rg -n --glob *.ts vitest src",
    "npm view vitest version",
    "pnpm why vitest",
    "git log --grep jest",
    "echo vitest jest",
    "agent-output-filter --command rg vitest",
    "node scripts/find-vitest.mjs",
    "jest-junit --help",
])("%s runs neither vitest nor jest", (invocation) => {
    expect(matched(invocation)).toBeUndefined();
});

// A watch, a dev server or a language server outlives its command; queueing one holds a slot until somebody stops it.
test.each(["vitest --watch", "vitest --watchAll", "pnpm test --watch=true", "vue-tsc --noEmit --watch", "tsgo --lsp --stdio", "pnpm dev", "pnpm run dev:web", "npm start", "nodemon src/index.ts"])(
    "the long-lived program %s is exempt",
    (invocation) => {
        expect(matched(invocation)).toBeUndefined();
    },
);

// A dry run plans and hashes; it compiles nothing, so a plan never waits behind a typecheck. The run it plans still does.
test.each(["turbo run typecheck --filter=@intentic/demo --only --dry=json", "turbo run build --dry", "turbo run test --dry-run"])("the plan %s is exempt", (invocation) => {
    expect(matched(invocation)).toBeUndefined();
});

// What a runner runs holds no slot here, and the command it carries is not read as the heavy program itself.
test.each(["remote-run -- pnpm test", "offload-run --to auto --label cargo -- cargo test -p a", "remote-run --out target/debug/x -- cargo build"])("the offload command %s is exempt", (invocation) => {
    expect(matchInvocation(invocation, mergeHeavyRules())).toBeUndefined();
});

test(`the run a dry run plans still takes turns`, () => {
    // The demo's own typecheck compiles the editor's source, so it takes the editor's lane rather than the shared pool.
    expect(matched(`turbo run typecheck --filter=@intentic/demo --only`)).toBe(`editor-typecheck`);
    expect(matched(`turbo run typecheck --filter=@intentic/sandbox --only`)).toBe(`turbo-fanout`);
    expect(matched(`turbo run typecheck --filter=@intentic/dry-run-fixture`)).toBe(`turbo-fanout`);
});

// An agent may install inside its turn, and the daemon installs beside it: every install takes one lane, one at a time,
// whichever manager and however it is spelled, including the ones that add a test runner or a type-checker.
test.each([
    "npm install",
    "npm i",
    "pnpm install --frozen-lockfile",
    "pnpm add -D vitest",
    "pnpm add -D vue-tsc",
    "pnpm --filter web add zod",
    "pnpm -C app i",
    "npm --prefix app ci",
    "pnpm --silent install",
    "yarn remove left-pad",
    "bun install",
    "bun add left-pad",
    "npm install -g typescript",
])("the install %s takes the install lane", (invocation) => {
    expect(matchInvocation(invocation, mergeHeavyRules())).toEqual({ id: "dependency-install", pool: "install", limit: 1, maxHold: HOLD, onDeadline: "run" });
});

// 2026-12-23: `bun-check-scripts`, the name of a check, read as `bun … check`, and the check runner waited for memory as a
// package's script would until whoever asked it had given up.
test.each(["run --json --only engines,bun-check-scripts,vue-templates", "release --with pnpm --then verify", "notes npm verify"])(
    "%s is a program of its own, whatever package manager its arguments name",
    (invocation) => {
        expect(matched(invocation)).toBeUndefined();
    },
);

test("a test run that merely mentions an install is a test run", () => {
    expect(matched("pnpm --filter web test -- --grep install")).toBe("package-script");
});

test("a repo-wide verification is limited to one, skips at its deadline, and stays in the shared pool", () => {
    expect(matchInvocation("pnpm verify:turn", mergeHeavyRules())).toEqual({ id: "repo-verify", pool: "heavy", limit: 1, maxHold: HOLD, onDeadline: "skip" });
    expect(matchInvocation("pnpm test", mergeHeavyRules())).toEqual({ id: "package-script", pool: "heavy", limit: 2, maxHold: HOLD, onDeadline: "run" });
});

test("matching is case-insensitive, and only the first MATCH_LIMIT characters are searched", () => {
    expect(matched("PNPM TEST")).toBe("package-script");
    expect(matched(`${"x".repeat(MATCH_LIMIT)} pnpm test`)).toBeUndefined();
    expect(matched(`pnpm test ${"x".repeat(MATCH_LIMIT)}`)).toBe("package-script");
});

test("a rule whose pattern does not compile is reported and skipped, and the rest still match", () => {
    const problems: string[] = [];
    const config = mergeHeavyRules({ ruleEdits: [{ id: "broken", pattern: "([unclosed" }] });
    expect(matchInvocation("npx vitest run", config, (detail) => problems.push(detail))?.id).toBe("vitest");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("broken: ");
});

// THE STORED FILE IS OVERRIDES. A fix to a shipped rule reaches every sandbox; only what the owner changed is theirs.
describe("the owner's overrides on top of the shipped table", () => {
    test("no overrides is the shipped table, with the queue on", () => {
        expect(mergeHeavyRules({})).toEqual({ ...SHIPPED_HEAVY_COMMANDS, queue: true, rules: [...SHIPPED_HEAVY_COMMANDS.rules] });
    });

    test("a setting the overrides name replaces the shipped one, and only that one", () => {
        expect(mergeHeavyRules({ limit: 3, waitSeconds: 60 })).toMatchObject({ limit: 3, waitSeconds: 60, memoryGateSeconds: 120, defaultPool: "heavy" });
    });

    test("an edit changes the fields it names on the shipped rule of its id, or removes that rule", () => {
        const edited = mergeHeavyRules({ ruleEdits: [{ id: "vitest", maxHoldSeconds: 7200 }, { id: "cargo", disabled: true }] });
        expect(edited.rules.find((rule) => rule.id === "vitest")).toEqual({ id: "vitest", pattern: SHIPPED_HEAVY_COMMANDS.rules.find((rule) => rule.id === "vitest")?.pattern, maxHoldSeconds: 7200 });
        expect(edited.rules.map((rule) => rule.id)).not.toContain("cargo");
        expect(matchInvocation("vitest run", edited)?.maxHold).toBe(7200);
    });

    test("the owner's own rules are matched before the shipped ones, and need a pattern", () => {
        const own = mergeHeavyRules({ ruleEdits: [{ id: "bun-test", pattern: "\\bbun\\s+test\\b|\\bsuites\\b", pool: "tests", limit: 4 }, { id: "no-pattern" }] });
        expect(own.rules[0]).toEqual({ id: "bun-test", pattern: "\\bbun\\s+test\\b|\\bsuites\\b", pool: "tests", limit: 4 });
        expect(own.rules.map((rule) => rule.id)).not.toContain("no-pattern");
        expect(matchInvocation("bun test", own)).toEqual({ id: "bun-test", pool: "tests", limit: 4, maxHold: HOLD, onDeadline: "run" });
    });

    test("switching the queue off keeps every rule, so heavy programs are still recognised and ranked", () => {
        const off = mergeHeavyRules({ queue: false });
        expect(off.queue).toBe(false);
        expect(matchInvocation("pnpm test", off)?.id).toBe("package-script");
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

    test("a file that is only what some release seeded converts to no overrides at all, so today's rules apply", () => {
        expect(overridesOf(seeded)).toEqual({});
    });

    // This workspace's own file: the seed plus one rule an owner added for the repository's test runner.
    test("what the owner added or changed survives, and nothing else", () => {
        const ownRule = { id: "bun-test", pattern: "\\bbun\\s+test\\b|(?<![-.])\\bsuites\\b(?![-.])", pool: "tests", limit: 4 };
        const tuned = { ...seeded, limit: 3, rules: [...seeded.rules.slice(0, 3), ownRule, { id: "vitest", pattern: "\\bvitest\\b", maxHoldSeconds: 60 }] };
        expect(overridesOf(tuned)).toEqual({ limit: 3, ruleEdits: [ownRule, { id: "vitest", pattern: "\\bvitest\\b", maxHoldSeconds: 60 }] });
    });

    test("an empty rule list, which switched the queue off, becomes the queue switched off", () => {
        expect(overridesOf({ ...seeded, rules: [] })).toEqual({ queue: false });
    });

    test("converting what a conversion wrote changes nothing", () => {
        const once = overridesOf({ ...seeded, onDeadline: "skip", rules: [] });
        expect(mergeHeavyRules(once)).toMatchObject({ onDeadline: "skip", queue: false });
        expect(overridesOf({ ...mergeHeavyRules(once), rules: undefined })).toEqual({ onDeadline: "skip" });
    });
});

test("queue-run is handed the rule's own flags, in the order it parses them", () => {
    const config = mergeHeavyRules();
    const match = matchInvocation("pnpm verify", config);
    expect(match === undefined ? [] : queueArgs(match, config)).toEqual([
        "--pool",
        "heavy",
        "--limit",
        "1",
        "--wait",
        "900",
        "--memory-gate",
        "120",
        "--max-hold",
        "1800",
        "--on-deadline",
        "skip",
        "--label",
        "repo-verify",
    ]);
});

test.each([
    ["pnpm --filter @intentic/sandbox test src/logs/filter-stats.test.ts", true],
    ["pnpm --filter @intentic/sandbox test filter-stats", true],
    ["bun test --conditions=@intentic/src src/a.test.ts", true],
    ["/usr/local/bin/bun test x.test.ts", true],
    ["vitest run src/x", true],
    ["pnpm test -- src/foo.test.ts", true],
    ["pnpm test", false],
    ["pnpm --filter web test", false],
    ["bun test --timeout 5000", false],
    ["bun test --reporter dot", false],
    ["vitest run", false],
    ["pnpm -r test foo/bar", false],
    ["turbo run test --filter=web", false],
    ["pnpm --filter @intentic/web typecheck", false],
] as const)("whether %s names the files it runs: %s", (invocation, targeted) => {
    expect(targetedRun(invocation)).toBe(targeted);
});

test("targeted test runs route to the 4-slot tests pool while full suites stay in the 2-slot heavy pool", () => {
    const config = mergeHeavyRules();
    expect(matchInvocation("pnpm --filter @intentic/sandbox test src/a.test.ts", config)).toMatchObject({ id: "package-script", pool: "tests", limit: 4 });
    expect(matchInvocation("vitest run src/a.test.ts", config)).toMatchObject({ id: "vitest", pool: "tests", limit: 4 });
    expect(matchInvocation("bun test src/x.test.ts", config)).toMatchObject({ id: "package-script", pool: "tests", limit: 4 });
    // Whole-package and workspace test runs keep the 2-slot heavy pool.
    expect(matchInvocation("pnpm --filter @intentic/sandbox test", config)).toMatchObject({ id: "package-script", pool: "heavy", limit: 2 });
    expect(matchInvocation("pnpm test", config)).toMatchObject({ id: "package-script", pool: "heavy", limit: 2 });
    // An owner's explicit pool/limit override on the rule still wins.
    const pinned = mergeHeavyRules({ ruleEdits: [{ id: "vitest", pool: "custom", limit: 1 }] });
    expect(matchInvocation("vitest run src/a.test.ts", pinned)).toMatchObject({ id: "vitest", pool: "custom", limit: 1 });
});

test("only a test rule's targeted run asks the gate for the smaller price", () => {
    const config = mergeHeavyRules();
    const sized = (invocation: string): string[] => {
        const match = matchInvocation(invocation, config);
        return match === undefined ? [] : sizeArgs(match, invocation);
    };
    expect(sized("pnpm --filter @intentic/sandbox test src/a.test.ts")).toEqual(["--size", "targeted"]);
    expect(sized("vitest run src/a.test.ts")).toEqual(["--size", "targeted"]);
    expect(sized("pnpm verify src/a.test.ts")).toEqual([]);
    expect(sized("tsc -p src/a.test.ts")).toEqual([]);
});

test("a hold is worth a warning at half of what its rule allows, and never for a rule that allows forever", () => {
    expect(holdWarnSeconds(1800)).toBe(900);
    expect(holdWarnSeconds(7)).toBe(3.5);
    expect(holdWarnSeconds(0)).toBeUndefined();
});

describe("the editor's typecheck lane", () => {
    const config = mergeHeavyRules();
    const at = (invocation: string, where: { cwd?: string; heldPools?: readonly string[] } = {}) => matchInvocation(invocation, config, undefined, where);

    test.each([
        ["vue-tsc --noEmit -p tsconfig.app.json", "editor-typecheck"],
        ["pnpm --filter @intentic/web typecheck", "editor-typecheck"],
        ["pnpm --filter=@intentic/demo run typecheck", "editor-typecheck"],
        ["turbo run typecheck --filter=@intentic/web", "editor-typecheck"],
        ["pnpm --filter _editor/web typecheck", "editor-typecheck"],
        ["vue-tsc --noEmit -p /w/_editor/web/.cache/lsp-changed/tsconfig.lsp-changed.4242.json", "vue-typecheck-changed"],
        // Another package, or a word joined to the name, is not the editor.
        ["pnpm --filter @intentic/web-kit typecheck", "package-script"],
        ["pnpm --filter @intentic/ui typecheck", "package-script"],
        ["vue-tsc --noEmit -p tsconfig.json", "typechecker"],
        ["check-vue-tsc -p tsconfig.app.json", undefined],
        // The editor's tests are not its typecheck.
        ["pnpm --filter @intentic/web test src/a.test.ts", "package-script"],
    ] as const)("%s falls under %s", (invocation, id) => {
        expect(at(invocation)?.id).toBe(id);
    });

    test("one at a time, priced at its peak, and skipped at the deadline; the changed-files check two at once in a lane of its own", () => {
        expect(at("pnpm --filter @intentic/web typecheck")).toEqual({
            id: "editor-typecheck",
            pool: "vue-typecheck",
            limit: 1,
            maxHold: HOLD,
            onDeadline: "skip",
            size: "editor-typecheck",
        });
        expect(at("vue-tsc --noEmit -p /tmp/tsconfig.lsp-changed.1.json")).toEqual({
            id: "vue-typecheck-changed",
            pool: "vue-typecheck-changed",
            limit: 2,
            maxHold: HOLD,
            onDeadline: "run",
            size: "scoped-typecheck",
        });
    });

    test("run from inside either package, its words need not name it: the working directory does", () => {
        expect(at("vue-tsc --noEmit -p tsconfig.json", { cwd: "/work/intentic/_site/demo" })?.id).toBe("editor-typecheck-here");
        expect(at("pnpm run --silent typecheck", { cwd: "/history/worktrees/x/_editor/web/" })?.id).toBe("editor-typecheck-here");
        expect(at("pnpm run --silent typecheck", { cwd: "/work/intentic/_editor/ui" })?.id).toBe("package-script");
        expect(at("pnpm run --silent typecheck", { cwd: "/work/intentic/_editor/web/src" })?.id).toBe("package-script");
        // No directory known is no directory matched.
        expect(at("vue-tsc --noEmit -p tsconfig.json")?.id).toBe("typechecker");
    });

    test("the sizes queue-run is handed are the rule's own", () => {
        const sized = (invocation: string): string[] => {
            const match = at(invocation);
            return match === undefined ? [] : sizeArgs(match, invocation);
        };
        expect(sized("pnpm --filter @intentic/web typecheck")).toEqual(["--size", "editor-typecheck"]);
        expect(sized("vue-tsc -p /tmp/tsconfig.lsp-changed.1.json")).toEqual(["--size", "scoped-typecheck"]);
    });
});

describe("a program under one that already holds a slot", () => {
    const config = mergeHeavyRules();
    const under = (invocation: string, heldPools: readonly string[], cwd?: string) => matchInvocation(invocation, config, undefined, { heldPools, cwd })?.id;

    test("takes the editor's lane from under a heavy slot, and nothing else is judged again", () => {
        expect(under("vue-tsc --noEmit -p tsconfig.app.json", ["heavy"])).toBe("editor-typecheck");
        expect(under("vue-tsc --noEmit -p tsconfig.json", ["heavy"], "/w/_site/demo")).toBe("editor-typecheck-here");
        expect(under("vitest run", ["heavy"])).toBeUndefined();
        expect(under("tsc -b", ["install"])).toBeUndefined();
    });

    test("is never judged again under a lane a nesting rule queues into: no wait on a pool from inside one", () => {
        for (const pool of ["vue-typecheck", "vue-typecheck-changed"]) {
            expect(under("vue-tsc --noEmit -p tsconfig.app.json", [pool])).toBeUndefined();
            expect(under("vue-tsc -p /tmp/tsconfig.lsp-changed.1.json", [pool])).toBeUndefined();
            expect(under("vue-tsc -p /tmp/tsconfig.lsp-changed.1.json", ["heavy", pool])).toBeUndefined();
        }
    });

    test("an exempt rule still ends the search under a slot", () => {
        expect(under("vue-tsc --watch -p tsconfig.app.json", ["heavy"])).toBeUndefined();
    });

    test("every wait that holds a slot goes from a pool no nesting rule names into one that one does, so none can cycle", () => {
        const nesting = new Set(config.rules.filter((rule) => rule.nests === true).map((rule) => rule.pool ?? config.defaultPool));
        expect([...nesting].toSorted()).toEqual(["vue-typecheck", "vue-typecheck-changed"]);
        const programs = ["vue-tsc --noEmit -p tsconfig.app.json", "vue-tsc -p /t/tsconfig.lsp-changed.1.json", "pnpm --filter @intentic/web typecheck", "vitest run", "pnpm verify"];
        for (const held of [...nesting, "heavy", "install"]) {
            for (const program of programs) {
                const pool = matchInvocation(program, config, undefined, { heldPools: [held] })?.pool;
                if (pool !== undefined) {
                    expect({ held, nesting: nesting.has(held), pool, into: nesting.has(pool) }).toEqual({ held, nesting: false, pool, into: true });
                }
            }
        }
    });

    test("an owner's nesting rule makes its own pool a nesting one, so its holders are not judged again either", () => {
        const owned = mergeHeavyRules({ ruleEdits: [{ id: "package-script", nests: true }] });
        expect(matchInvocation("vue-tsc --noEmit -p tsconfig.app.json", owned, undefined, { heldPools: ["heavy"] })).toBeUndefined();
    });

    test("the pools held are read off the rule handed down and the slot queue-run took", () => {
        expect(heldPoolsOf({}, config)).toEqual([]);
        expect(heldPoolsOf({ INTENTIC_HEAVY_HELD: "editor-typecheck" }, config)).toEqual(["vue-typecheck"]);
        expect(heldPoolsOf({ INTENTIC_QUEUE_SLOT: "/tmp/intentic-queue/heavy/slot.2" }, config)).toEqual(["heavy"]);
        expect(heldPoolsOf({ INTENTIC_HEAVY_HELD: "package-script", INTENTIC_QUEUE_SLOT: "/tmp/q/vue-typecheck/slot.1" }, config)).toEqual(["heavy", "vue-typecheck"]);
        // A rule the table no longer has is in the default pool.
        expect(heldPoolsOf({ INTENTIC_HEAVY_HELD: "retired" }, config)).toEqual(["heavy"]);
    });
});

describe("the owner's overrides with the lane's keys", () => {
    test("an edit can change a shipped rule's directory, price and nesting", () => {
        const merged = mergeHeavyRules({ ruleEdits: [{ id: "editor-typecheck-here", cwd: "/elsewhere$", size: "targeted", nests: false }] });
        const rule = merged.rules.find((one) => one.id === "editor-typecheck-here");
        expect(rule).toMatchObject({ cwd: "/elsewhere$", size: "targeted", nests: false, pool: "vue-typecheck" });
        expect(matchInvocation("pnpm run typecheck", merged, undefined, { cwd: "/w/elsewhere" })).toMatchObject({ id: "editor-typecheck-here", size: "targeted" });
    });

    test("a stored whole table keeps an owner's change to them, and drops the lane's rules as shipped", () => {
        const shipped = SHIPPED_HEAVY_COMMANDS.rules;
        const changed = shipped.map((rule) => (rule.id === "editor-typecheck" ? { ...rule, size: "scoped-typecheck" } : rule));
        expect(overridesOf({ rules: [...shipped] })).toEqual({});
        expect(overridesOf({ rules: changed }).ruleEdits).toEqual([{ ...shipped.find((rule) => rule.id === "editor-typecheck"), size: "scoped-typecheck" }]);
    });

    test("an owner's cwd that does not compile is reported and matches nothing", () => {
        const problems: string[] = [];
        const merged = mergeHeavyRules({ ruleEdits: [{ id: "editor-typecheck-here", cwd: "(" }] });
        expect(matchInvocation("pnpm run typecheck", merged, (detail) => problems.push(detail), { cwd: "/w/_editor/web" })?.id).toBe("package-script");
        expect(problems).toEqual([expect.stringMatching(/^editor-typecheck-here: cwd /u)]);
    });
});

describe("the build before cargo run", () => {
    test.each([
        [["run"], ["build"]],
        [["+nightly", "run", "--release", "-p", "game", "--bin=server", "--", "--watch", "a b"], ["+nightly", "build", "--release", "-p", "game", "--bin=server"]],
        [["run", "--profile", "dev", "--example", "demo", "--features", "a,b", "--target", "wasm32-unknown-unknown", "--manifest-path", "a b/Cargo.toml", "-j", "2"], ["build", "--profile", "dev", "--example", "demo", "--features", "a,b", "--target", "wasm32-unknown-unknown", "--manifest-path", "a b/Cargo.toml", "-j", "2"]],
        [["run", "-papp", "-Fweb", "-j2", "-vv", "--locked", "--offline", "--no-default-features", "--config", "build.rustflags=['--cfg', 'demo']", "--target-dir=/tmp/out", "--timings"], ["build", "-papp", "-Fweb", "-j2", "-vv", "--locked", "--offline", "--no-default-features", "--config", "build.rustflags=['--cfg', 'demo']", "--target-dir=/tmp/out", "--timings"]],
    ])("translates %j", (args, expected) => {
        expect(cargoBuildArgs(args)).toEqual(expected);
    });
    test.each([
        ["run", "--future-option"], ["run", "--bin"], ["run", "--bin", "--release"], ["run", "--help"],
        ["run", "-h"], ["r"], ["build"], ["--config", "x", "run"], ["run", "argument-without-separator"],
    ])("preserves an invocation it cannot translate: %j", (...args) => {
        expect(cargoBuildArgs(args)).toBeUndefined();
    });
    test("an earlier seeded Cargo rule picks up the current admission price", () => {
        const previous = { id: "cargo", pattern: "^cargo\\s+(\\+\\S+\\s+)?(build|test|check|clippy|bench|doc)\\b" };
        expect(overridesOf({ rules: [previous] })).toEqual({});
        expect(matchInvocation("cargo build", mergeHeavyRules(overridesOf({ rules: [previous] })))?.size).toBe("cargo-build");
    });
    test("only the build takes a slot, priced as a Cargo build", () => {
        const config = mergeHeavyRules();
        const match = matchInvocation("cargo build --release", config);
        expect(match?.id).toBe("cargo");
        expect(match === undefined ? [] : sizeArgs(match, "cargo build --release")).toEqual(["--size", "cargo-build"]);
        expect(matched("cargo run --release -- --watch")).toBeUndefined();
    });
});

// (2026-11-19, the shinobi-society audit) A project's own heavy commands, declared in its `.intentic/heavy.json`, were a
// lock inside the capture script and prose in AGENTS.md. Each class is a rule judged like any other as the program starts.
describe("a project's declared heavy classes", () => {
    const capture = { id: "motion-capture", scripts: ["./scripts/capture.py"], memory: "6G", cpus: 4, exclusive: true, quiet: true, maxHoldSeconds: 3600 };
    const render = { id: "vfx-render", scripts: ["scripts/vfxp/run.sh"], memory: "512M", group: "render", limit: 2 };
    const frames = { id: "frame-export", commands: ["npm run export-frames", "cargo run --release --bin frames"], group: "render" };
    const config = mergeHeavyRules({}, [capture, render, frames]);
    const at = (invocation: string, paths: string[], cwd = "/srv/game") => matchInvocation(invocation, config, undefined, { cwd, paths });

    test("a script is the same file however it was named, from the repository or a worktree, by whatever runs it", () => {
        for (const [invocation, paths] of [
            ["python3 scripts/capture.py --frames 600", ["/srv/game/scripts/capture.py", "/srv/game/600"]],
            ["uv run ./scripts/capture.py", ["/srv/game/run", "/srv/game/scripts/capture.py"]],
            ["python3 capture.py", ["/srv/game/scripts/capture.py"]],
            ["capture /srv/worktrees/ab12/game/scripts/capture.py", ["/srv/worktrees/ab12/game/scripts/capture.py"]],
        ] as const) {
            expect(at(invocation, [...paths])).toEqual({ id: "motion-capture", pool: "motion-capture", limit: 1, maxHold: 3600, onDeadline: "run", size: "6144m", cpus: 4, exclusive: true, quiet: true });
        }
    });

    test("a file that only ends in the same name, or an inline script that mentions it, is not the script", () => {
        expect(at("python3 other_capture.py", ["/srv/game/other_capture.py"])).toBeUndefined();
        expect(at("python3 tools/capture.py", ["/srv/game/tools/capture.py"])).toBeUndefined();
        expect(at("bash -c python3 scripts/capture.py", [])).toBeUndefined();
    });

    test("a command is matched by its first words, its program by name; a class sharing a group shares its pool at its lowest limit", () => {
        expect(at("npm run export-frames -- --all", [])).toMatchObject({ id: "frame-export", pool: "render", limit: 1 });
        expect(at("cargo run --release --bin frames", [])).toMatchObject({ id: "frame-export", pool: "render" });
        expect(at("npm run export-framesx", [])?.id).toBeUndefined();
        expect(at("bash scripts/vfxp/run.sh", ["/srv/game/scripts/vfxp/run.sh"])).toMatchObject({ id: "vfx-render", pool: "render", limit: 1, size: "512m" });
    });

    test("declared classes come after the owner's own rules and before the shipped table, and the owner can tune or drop one", () => {
        expect(config.rules.map((rule) => rule.id).slice(0, 3)).toEqual(["motion-capture", "vfx-render", "frame-export"]);
        const tuned = mergeHeavyRules({ ruleEdits: [{ id: "motion-capture", maxHoldSeconds: 7200 }, { id: "vfx-render", disabled: true }] }, [capture, render]);
        expect(matchInvocation("python3 scripts/capture.py", tuned, undefined, { paths: ["/w/scripts/capture.py"] })?.maxHold).toBe(7200);
        expect(tuned.rules.map((rule) => rule.id)).not.toContain("vfx-render");
        // A class may not take a built-in rule's id: the shipped rule stands.
        expect(mergeHeavyRules({}, [{ id: "cargo", commands: ["cargo build"] }]).rules.filter((rule) => rule.id === "cargo")).toHaveLength(1);
    });

    test("an exclusive class asks queue-run to hold everything else; the rest pass no new flag", () => {
        const match = at("python3 scripts/capture.py", ["/w/scripts/capture.py"]);
        expect(match === undefined ? [] : queueArgs(match, config).slice(-3)).toEqual(["--label", "motion-capture", "--exclusive"]);
        const plain = matchInvocation("pnpm test", config);
        expect(plain === undefined ? [] : queueArgs(plain, config)).not.toContain("--exclusive");
        expect(match === undefined ? [] : sizeArgs(match, "python3 scripts/capture.py")).toEqual(["--size", "6144m"]);
    });

    test("the interpreters' wrapper looks for each script's file name and each command's last word, and for nothing without a class", () => {
        expect(heavyWords(config).toSorted()).toEqual(["capture.py", "export-frames", "frames", "run.sh"]);
        expect(heavyWords(mergeHeavyRules())).toEqual([]);
    });

    test("a class naming nothing it can match is no rule", () => {
        expect(classRules([{ id: "empty" }, { id: "outside", scripts: ["../x.py", "/abs/x.py"] }])).toEqual([]);
    });

    test.each([
        ["6G", 6144],
        ["512M", 512],
        ["1.5GiB", 1536],
        ["2048", 2048],
        ["6 gb", 6144],
        ["huge", undefined],
        ["0", undefined],
        ["  6G\t", 6144],
        ["6 G", 6144],
        ["6G x", undefined],
    ] as const)("memory %s reads as %p MiB", (text, mib) => {
        expect(memoryMibOf(text)).toBe(mib);
    });

    test("a memory of a digit and a long run of blanks answers at once", () => {
        // No clock: the old pattern was quadratic on these, so a return of it runs past the test's own timeout.
        expect(memoryMibOf(`0${"\t".repeat(100_000)}x`)).toBeUndefined();
        expect(memoryMibOf(`1${" ".repeat(100_000)}`)).toBe(1);
    });

    test.each([
        ["./scripts/capture.py", "scripts/capture.py"],
        ["scripts//vfxp/./run.sh", "scripts/vfxp/run.sh"],
        ["../escape.py", undefined],
        ["/abs/x.py", undefined],
        ["has space.py", undefined],
    ] as const)("the script %s is kept as %p", (text, kept) => {
        expect(scriptPathOf(text)).toBe(kept);
    });
});

test("the owner's own rule may be quiet, which is exclusive too, without any repository declaring it", () => {
    const config = mergeHeavyRules({ ruleEdits: [{ id: "bench", pattern: "^cargo\\s+bench\\b", quiet: true, cpus: 4 }] });
    const match = matchInvocation("cargo bench -p kernels", config);
    expect(match).toMatchObject({ id: "bench", quiet: true, cpus: 4 });
    expect(match === undefined ? [] : queueArgs(match, config)).toContain("--exclusive");
});

test("cargo's build, check, clippy and tests start through the launcher that sets their jobs", () => {
    expect(matchInvocation("cargo test -p engine", mergeHeavyRules())).toMatchObject({ id: "cargo", parallel: "cargo" });
});
