// Which programs are heavy enough to take turns, and how the queue treats them: the one table the daemon
// (_sandbox/sandbox/src/workload/heavy-commands.ts), the program hook that queues a heavy program as it starts
// (heavy-hook.cjs, heavy-exec.cjs), queue-run's callers and the repository's own scripts (_tools/scripts/lib/
// heavy-slot.mjs) all read. CommonJS with no dependencies, so it loads under `node --require` in any project, on any
// Node an agent's project pins, and ES modules import it by name.
//
// A rule's `pattern` is matched against the program that actually runs and its arguments, `<program> <args…>` (`pnpm
// --filter web test`, `vitest run`, `tsc -b`), never against the shell line an agent typed: quotes, heredocs, globs and
// assignments are gone by then, and a line that only mentions a program never starts it. First match wins; an `exempt`
// rule stops the search for what it matches. A project's declared class may match by `scripts` instead, the program's
// arguments resolved to files (scriptHit).
"use strict";

// What queue-run exits with when it ran nothing because the wait was up and the rule said `skip`: EX_TEMPFAIL, so a
// caller records "not measured", never "failed".
const QUEUE_SKIPPED_EXIT_CODE = 75;

// Characters of an invocation a rule's regex runs against; bounds backtracking, since node has no regex timeout.
const MATCH_LIMIT = 4096;

// The two packages whose typecheck compiles the editor's whole source, by package name or by path.
const EDITOR_PACKAGE = "(@intentic/(web|demo)|_editor/web|_site/demo)(?![-\\w])";
// A program that runs, by name: itself (its bin name, or a path ending in it), or the bin a package runner starts (`npx
// --yes vitest`, `pnpm --filter web exec vitest`, `pnpm vitest run`, `bunx jest`, `bun x vitest`, `yarn jest`, `npm exec --
// vitest`), each runner's flags and their values skipped. Never the word elsewhere in the arguments: `rg vitest`, `npm
// view vitest` and `git log --grep jest` run neither, and matching the bare word anywhere sent them to wait for the memory
// room. (2026-12-26) The type checkers and turbo still matched anywhere: `agents spawn` waited 87 s as a type checker for
// naming one in its text, one of about 1,500 such waits in 19 days, and `pnpm exec oxlint …/check/x.ts` as a script.
const RUNNER_FLAGS = "(\\s+-\\S+(\\s+[^-\\s]\\S*)?)*";
const runs = (programs) => `^((\\S*/)?|(npx|bunx|pnpx)${RUNNER_FLAGS}\\s+|(pnpm|npm|yarn|bun)${RUNNER_FLAGS}\\s+((exec|x|dlx|run)${RUNNER_FLAGS}\\s+)?)(${programs})(?![-.\\w])`;
// A package manager's own script, or a program it executes with one of these as its first word (`pnpm exec vite build`).
const HEAVY_WORD = "(?!-)[\\w:.-]*\\b(test|typecheck|verify|check|build)\\b[\\w:.-]*(?=\\s|$)";
const PACKAGE_SCRIPT = `^(pnpm|npm|yarn|bun)${RUNNER_FLAGS}\\s+((workspace\\s+\\S+|workspaces\\s+foreach|run|run-script)${RUNNER_FLAGS}\\s+)*((exec|x|dlx)${RUNNER_FLAGS}\\s+\\S+\\s+)?${HEAVY_WORD}`;

// The shipped rules and settings. Every rule is something measured pinning a sandbox, not merely slow.
const SHIPPED_HEAVY_COMMANDS = Object.freeze({
    // How many matching programs may run at once across the sandbox; two fits twice the peak of one bounded run.
    limit: 2,
    defaultPool: "heavy",
    // How long a program waits for a slot before running anyway, so a stuck queue cannot turn into a dead sandbox.
    waitSeconds: 900,
    // How long a matching program also waits for memory (memory-room.mjs), before its slot.
    memoryGateSeconds: 120,
    // How long a program may HOLD a slot before it is killed. Generous on purpose: this ends a hang, it does not cap
    // honest work, and a build still running after half an hour on a sandbox is already the anomaly. 0 switches it off.
    maxHoldSeconds: 1800,
    // For a rule that says nothing: for a person's command the queue must never be the reason it did not run.
    onDeadline: "run",
    rules: Object.freeze([
        // A watch, a server or a language server is meant to outlive its command, so it can neither take turns nor be
        // killed for holding a slot: queueing one holds the slot until somebody stops it. `-w` is NOT here: `pnpm -w
        // test` is a workspace-root fan-out, the heaviest command there is.
        {
            id: "long-lived",
            pattern: "--watch|--lsp\\b|\\bnodemon\\b|\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?(dev|serve|start)\\b",
            exempt: true,
        },
        // A turbo dry run plans a graph and hashes its inputs; it compiles and tests nothing, so it never needs a slot.
        // The turn check and the cache warmer each plan one as a turn ends, and queued behind two typechecks a plan waited
        // longer than the whole Stop allows.
        { id: "turbo-dry-run", pattern: "^turbo\\b.*\\s--dry(-run)?(=\\S+)?(\\s|$)", exempt: true },
        // The commands that send work to a runner (bin/offload-run, bin/remote-run): what they carry runs elsewhere, so
        // holding a slot here for it would only keep local work waiting, and the command they name (`remote-run -- pnpm
        // test`) would otherwise read as the heavy program itself. When they run it here after all, each program it starts
        // is judged as it starts, like any other.
        { id: "offload", pattern: "^(offload-run|remote-run)\\b", exempt: true },
        // A repo-wide verification, one at a time in the same pool: two of them are the most expensive thing that can
        // happen to a sandbox at once (measured: 24.9 GiB against a 16 GiB cap), and the second is usually the same
        // work over the same tree, which turbo's cache makes nearly free once the first is done. Never two at once,
        // not even after the wait: a verification that did not run costs one more run later, and two at once cost the
        // sandbox its memory.
        // A package manager is the program itself here and in `package-script`: a name in another program's arguments
        // (`run.mjs --only bun-check-scripts`) starts nothing.
        { id: "repo-verify", pattern: "^(pnpm|npm|yarn|bun)\\s+(run\\s+)?verify(:\\S+)?\\b", limit: 1, onDeadline: "skip" },
        // A project-dependency install, in a lane of its own, one at a time: the daemon's own installs take it too
        // (workspace/deps/reconcile-deps.ts), so an agent installing in the main tree never rewrites node_modules under
        // another install, and a fleet of isolated conversations installing at once does not pin the sandbox's memory
        // and disk. Before `vitest` and `typechecker`, which `pnpm add -D vitest` would otherwise fall under. The verb is
        // the first word that is not a flag or a flag's value (`pnpm --filter web add zod`, `npm --prefix app ci`).
        {
            id: "dependency-install",
            pattern: "^(pnpm|npm|yarn|bun)(\\s+-\\S+(\\s+[^-\\s]\\S*)?)*\\s+(i|install|add|ci|update|up|upgrade|remove|rm|uninstall|prune|dedupe)(?![-.\\w])",
            pool: "install",
            limit: 1,
        },
        // The editor's typecheck, one at a time in a lane of its own, priced at what it holds (memory-room.mjs
        // SIZE_BYTES): `vue-tsc` over `_editor/web` peaks at 6.8 GiB of its 8 GiB heap, and `_site/demo`'s check compiles
        // the same source (measured 2026-10-26: 418-571 s each). Two at once, priced at a toolchain's 1 GiB, were the
        // 20 GiB peaks of 2026-10-26, holding both heavy slots for 13-29 minutes while ten commands queued behind them.
        // `nests`: judged again under a program that already holds a slot of a pool no `nests` rule names, so the
        // `vue-tsc` a `pnpm -r typecheck` or a repository verification starts still takes this lane (see matchInvocation
        // for why that cannot deadlock).
        // - The program, or the package script, naming the editor or the demo: `vue-tsc -p tsconfig.app.json` (only the
        //   editor has one), `pnpm --filter @intentic/web typecheck`, `turbo run typecheck --filter=@intentic/demo`.
        //   Never two at once, not even after the wait, for the reason `repo-verify` gives.
        // - The same program or script run from inside either package, which its arguments cannot say (`cwd`).
        {
            id: "editor-typecheck",
            pattern: `${runs("vue-tsc")}.*(\\btsconfig\\.app\\.json\\b|${EDITOR_PACKAGE})|^(pnpm|npm|yarn|bun|turbo)\\b(?=.*${EDITOR_PACKAGE})(?=.*\\stypecheck(?![-.\\w/]))`,
            pool: "vue-typecheck",
            limit: 1,
            size: "editor-typecheck",
            nests: true,
            onDeadline: "skip",
        },
        {
            id: "editor-typecheck-here",
            pattern: `${runs("vue-tsc")}|^(pnpm|npm|yarn|bun)\\b.*\\stypecheck(?![-.\\w/])`,
            cwd: "(^|/)(_editor/web|_site/demo)/?$",
            pool: "vue-typecheck",
            limit: 1,
            size: "editor-typecheck",
            nests: true,
            onDeadline: "skip",
        },
        // Bun's own test runner, and `suites`, which spreads a package's test files over a few of it: most runs name the
        // files they are for, so four at once.
        { id: "bun-test", pattern: `${runs("suites")}|^(\\S*/)?bun${RUNNER_FLAGS}\\s+test(?![-.:\\w])`, pool: "tests", limit: 4 },
        { id: "vitest", pattern: runs("vitest|jest") },
        // A program's name joined to `.` or `-` is another word (`check-tsc`), not the program.
        { id: "typechecker", pattern: runs("tsc|tsgo|vue-tsc") },
        { id: "turbo-fanout", pattern: `${runs("turbo")}.*\\srun\\s.*\\b(?<![-./@])(build|test|typecheck|check)(?![-.\\w/])` },
        { id: "package-script", pattern: PACKAGE_SCRIPT },
        // `parallel`: started through heavy-launch.cjs, which sets its jobs and test threads from the room it was given
        // unless the command or the project already chose them.
        { id: "cargo", pattern: "^cargo\\s+(\\+\\S+\\s+)?(build|test|check|clippy|bench|doc)\\b", size: "cargo-build", parallel: "cargo" },
    ]),
});

// Every rule an earlier release shipped, as it shipped it (matched against the agent's shell line then). A stored rule
// equal to one of these was seeded, not chosen, so converting a stored file drops it and the current rule takes over.
const EARLIER_SHIPPED_RULES = Object.freeze([
    { id: "cargo", pattern: "^cargo\\s+(\\+\\S+\\s+)?(build|test|check|clippy|bench|doc)\\b" },
    { id: "cargo", pattern: "^cargo\\s+(\\+\\S+\\s+)?(build|test|check|clippy|bench|doc)\\b", size: "cargo-build" },
    {
        id: "read-only",
        pattern: "^\\s*(grep|rg|iq|ag|cat|bat|head|tail|less|ls|find|fd|wc|which|echo|git\\s+(log|status|diff|show|blame))\\b",
        exempt: true,
    },
    { id: "long-lived", pattern: "--watch|\\bnodemon\\b|\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?(dev|serve|start)\\b", exempt: true },
    { id: "repo-verify", pattern: "\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?verify(:\\S+)?\\b", limit: 1 },
    { id: "repo-verify", pattern: "\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?verify(:\\S+)?\\b", limit: 1, onDeadline: "skip" },
    { id: "vitest", pattern: "\\bvitest\\b" },
    { id: "vitest", pattern: "(?<![-.])\\bvitest\\b(?![-.])" },
    { id: "vitest", pattern: "(?<![-.])\\b(vitest|jest)\\b(?![-.])" },
    { id: "typechecker", pattern: "\\b(tsc|tsgo|vue-tsc)\\b" },
    { id: "typechecker", pattern: "(?<![-.])\\b(tsc|tsgo|vue-tsc)\\b(?![-.])" },
    { id: "turbo-fanout", pattern: "\\bturbo\\b.*\\brun\\b.*\\b(build|test|typecheck|check)\\b" },
    { id: "turbo-fanout", pattern: "\\bturbo\\b[^&|;]*\\brun\\b[^&|;]*\\b(build|test|typecheck|check)\\b" },
    { id: "package-script", pattern: "\\b(pnpm|npm|yarn|bun)\\b[^&|;]*\\b(test|typecheck|verify|check|build)\\b" },
    { id: "package-script", pattern: "\\b(pnpm|npm|yarn|bun)\\b.*\\b(test|typecheck|verify|check|build)\\b" },
    { id: "package-script", pattern: "^(pnpm|npm|yarn|bun)\\b.*\\b(test|typecheck|verify|check|build)\\b" },
    // Added by hand before the shipped table had a rule for them, with the pool and limit it has now, and matching the
    // word in any program's arguments.
    { id: "bun-test", pattern: "\\bbun\\s+test\\b|(?<![-.])\\bsuites\\b(?![-.])", pool: "tests", limit: 4 },
]);

const SETTING_KEYS = Object.freeze(["limit", "defaultPool", "waitSeconds", "memoryGateSeconds", "maxHoldSeconds", "onDeadline"]);
// `cwd`: a regex the program's working directory must match too, for what its arguments cannot name. `size`: the
// memory gate's price for it (memory-room.mjs SIZE_BYTES, or `<MiB>m`) instead of its class's. `nests`: judged even
// under a program already holding a slot of another pool. The rest come from a project's declared classes
// (classRules): `scripts` (matched by path, scriptHit), `cpus`, `pin`, `exclusive`, `quiet`, and `parallel`, which
// starts it through heavy-launch.cjs to choose its jobs.
const RULE_KEYS = Object.freeze([
    "id", "pattern", "pool", "limit", "maxHoldSeconds", "exempt", "onDeadline", "cwd", "size", "nests",
    "scripts", "cpus", "pin", "exclusive", "quiet", "parallel",
]);

// Two rules are the same when every field either names is equal; key order and absent-versus-undefined do not count.
const sameRule = (left, right) => RULE_KEYS.every((key) => left[key] === right[key]);

// ---- a project's own heavy commands ----
//
// (2026-11-19, the shinobi-society audit) A project's heaviest work is often its own script: a motion capture that plays
// and renders the game in software for half an hour, a VFX render, an e2e suite. Projects kept those apart with a lock
// inside the script and AGENTS.md prose ("one at a time, nothing else heavy beside it"), and agents added `flock`,
// `nice` and `-j 1` by hand. A repository declares them instead, in `.intentic/heavy.json` (the daemon reads it from
// every repository in the workspace, workload/heavy-classes.ts), and each becomes a rule here, judged like any other
// as the program starts: by script path for an interpreter's script (`python3 scripts/capture.py`, `bash
// scripts/x.sh`, `uv run scripts/x.py`, `./scripts/x.py` behind a `#!/usr/bin/env` line), or by the command's first
// words (`npm run e2e`). A class shares its pool with the classes naming the same `group`, at the lowest limit any of
// them gives, and is priced at its own `memory`.

// `6G`, `512M`, `1.5GiB`, or a bare number of MiB, as MiB; undefined for anything else. Trimmed before the pattern, so
// no two `\s*` sit side by side: they split a run of blanks every way, quadratic in a repository's own heavy.json.
const memoryMibOf = (text) => {
    const parsed = /^(\d+(?:\.\d+)?)\s*(?:([mg])(?:i?b)?)?$/iu.exec(String(text ?? "").trim());
    if (parsed === null) {
        return undefined;
    }
    const mib = Math.ceil(Number(parsed[1]) * ((parsed[2] ?? "m").toLowerCase() === "g" ? 1024 : 1));
    return mib >= 1 && mib <= 1_048_576 ? mib : undefined;
};

// A script as a class names it: repo-relative, POSIX, no `./` and no `..`; undefined for one that is not.
const scriptPathOf = (text) => {
    const parts = String(text ?? "").trim().split("/").filter((part) => part !== "" && part !== ".");
    return parts.length === 0 || parts.includes("..") || String(text).trim().startsWith("/") || parts.some((part) => /\s/u.test(part)) ? undefined : parts.join("/");
};

const escaped = (word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// A command's first words as the pattern the program's invocation starts with; its program by name, never by path.
const commandPattern = (command) => {
    const words = String(command).trim().split(/\s+/u).filter((word) => word !== "");
    const program = (words[0] ?? "").split("/").pop() ?? "";
    return `^${[program, ...words.slice(1)].map(escaped).join("\\s+")}(?=\\s|$)`;
};

// The words an interpreter's wrapper looks for before it asks node to judge its arguments (INTENTIC_HEAVY_WORDS): a
// script's file name, and a command's last word.
const wordsOf = (scripts, commands) => [
    ...scripts.map((script) => script.split("/").pop() ?? script),
    ...commands.map((command) => String(command).trim().split(/\s+/u).pop() ?? ""),
].filter((word) => word !== "" && !word.includes(":"));

/**
 * A project's declared classes as rules, in declaration order; a class naming nothing it can match is left out. Its
 * entries come parsed (workload/heavy-classes.ts in the daemon checks each against its schema first).
 */
const classRules = (classes = []) => {
    const poolOf = (entry) => entry.group ?? entry.id;
    const lowest = new Map();
    for (const entry of classes) {
        const limit = entry.limit ?? 1;
        lowest.set(poolOf(entry), Math.min(limit, lowest.get(poolOf(entry)) ?? limit));
    }
    return classes.flatMap((entry) => {
        const scripts = (entry.scripts ?? []).map(scriptPathOf).filter((script) => script !== undefined);
        const commands = (entry.commands ?? []).filter((command) => command.trim() !== "");
        if (scripts.length === 0 && commands.length === 0) {
            return [];
        }
        const rule = { id: entry.id, pool: poolOf(entry), limit: lowest.get(poolOf(entry)), declared: true, words: wordsOf(scripts, commands) };
        const mib = entry.memory === undefined ? undefined : memoryMibOf(entry.memory);
        const optional = {
            pattern: commands.length === 0 ? undefined : commands.map(commandPattern).join("|"),
            scripts: scripts.length === 0 ? undefined : scripts,
            size: mib === undefined ? undefined : `${mib}m`,
            cpus: entry.cpus,
            pin: entry.pin === true ? true : undefined,
            exclusive: entry.exclusive === true || entry.quiet === true ? true : undefined,
            quiet: entry.quiet === true ? true : undefined,
            maxHoldSeconds: entry.maxHoldSeconds,
            onDeadline: entry.onDeadline,
        };
        return [{ ...rule, ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)) }];
    });
};

/** Every word the interpreters' wrapper looks for, across the declared classes in force: none means no wrapper. */
const heavyWords = (config) => [...new Set(config.rules.flatMap((rule) => (rule.declared === true ? (rule.words ?? []) : [])))];

// The rules and settings in force: the shipped table with a project's declared classes (classRules) and the owner's
// overrides on top. A setting the overrides name replaces the shipped one; an edit naming a shipped rule's or a declared
// class's id changes the fields it names, or removes that rule (`disabled`); an edit naming any other id, with a pattern,
// is the owner's own rule. The owner's own rules are matched first, then the declared classes, then the shipped table.
// `queue: false` stops queueing without touching how heavy programs are ranked.
const mergeHeavyRules = (overrides = {}, classes = []) => {
    const settings = Object.fromEntries(SETTING_KEYS.map((key) => [key, overrides[key] ?? SHIPPED_HEAVY_COMMANDS[key]]));
    const edits = Array.isArray(overrides.ruleEdits) ? overrides.ruleEdits : [];
    const shippedIds = new Set(SHIPPED_HEAVY_COMMANDS.rules.map((rule) => rule.id));
    const declared = classRules(classes).filter((rule) => !shippedIds.has(rule.id));
    const knownIds = new Set([...shippedIds, ...declared.map((rule) => rule.id)]);
    const editOf = new Map(edits.filter((edit) => knownIds.has(edit.id)).map((edit) => [edit.id, edit]));
    const own = edits.filter((edit) => !knownIds.has(edit.id) && edit.disabled !== true && edit.pattern !== undefined);
    const edited = (rule) => {
        const edit = editOf.get(rule.id);
        if (edit === undefined) {
            return [rule];
        }
        if (edit.disabled === true) {
            return [];
        }
        const { disabled: _disabled, ...fields } = edit;
        return [{ ...rule, ...fields }];
    };
    return {
        ...settings,
        queue: overrides.queue !== false,
        rules: [...own.map(({ disabled: _disabled, ...rule }) => rule), ...declared.flatMap(edited), ...SHIPPED_HEAVY_COMMANDS.rules.flatMap(edited)],
    };
};

// A stored file of the earlier shape (every setting and the whole rule list) as overrides: only what differs from what
// was shipped. A rule equal to a rule some release shipped goes, so the current one takes its place; an empty list was
// how the queue was switched off.
const overridesOf = (full) => {
    const overrides = {};
    for (const key of SETTING_KEYS) {
        if (full[key] !== undefined && full[key] !== SHIPPED_HEAVY_COMMANDS[key]) {
            overrides[key] = full[key];
        }
    }
    const rules = Array.isArray(full.rules) ? full.rules : [];
    if (Array.isArray(full.rules) && rules.length === 0) {
        overrides.queue = false;
    }
    const shipped = [...SHIPPED_HEAVY_COMMANDS.rules, ...EARLIER_SHIPPED_RULES];
    const edits = rules.filter((rule) => !shipped.some((known) => sameRule(rule, known)));
    if (edits.length > 0) {
        overrides.ruleEdits = edits.map((rule) => Object.fromEntries(RULE_KEYS.filter((key) => rule[key] !== undefined).map((key) => [key, rule[key]])));
    }
    return overrides;
};

const compileRule = (rule, report) => {
    try {
        return new RegExp(rule.pattern, "i");
    } catch (error) {
        report?.(`${rule.id}: ${error instanceof Error ? error.message : "bad pattern"}`);
        return undefined;
    }
};

// A rule's `cwd` against the program's working directory: absent matches anywhere, and one that does not compile or a
// directory nobody named matches nothing.
const inDirectory = (rule, cwd, report) => {
    if (rule.cwd === undefined) {
        return true;
    }
    if (cwd === undefined) {
        return false;
    }
    try {
        return new RegExp(rule.cwd, "i").test(cwd.slice(0, MATCH_LIMIT));
    } catch (error) {
        report?.(`${rule.id}: cwd ${error instanceof Error ? error.message : "bad pattern"}`);
        return false;
    }
};

// The pools some `nests` rule queues into: a program holding a slot of one of them is never judged again.
const nestingPools = (config) => new Set(config.rules.filter((rule) => rule.nests === true && rule.exempt !== true).map((rule) => rule.pool ?? config.defaultPool));

// Whether a rule is judged at all for a program whose ancestors already hold slots of `held`. Nothing held: every rule.
// Under a held slot, an `exempt` rule still ends the search (a watch is no less long-lived for running under a
// verification), and a `nests` rule is judged only while every held pool is one no `nests` rule names.
//
// WHY THIS CANNOT DEADLOCK. A program waits for a slot while holding others only through a `nests` rule, so every wait
// that holds something goes from a pool no `nests` rule names to one that a `nests` rule names, and never from a nesting
// pool to anything. Waits-for edges between pools all point one way, so no cycle of them exists, across sessions too;
// and a program never waits on a pool it holds, which is the flock on its own ancestor's slot that would never be free.
// The owner's overrides cannot break this: a `nests` rule they add makes its pool a nesting pool, whose holders are then
// never judged again.
const judgedUnder = (rule, held, nesting) => {
    if (held.length === 0 || rule.exempt === true) {
        return true;
    }
    return rule.nests === true && held.every((pool) => !nesting.has(pool));
};

// What a rule hands on to the match beyond its pool and deadlines, where it names it.
const MATCH_EXTRAS = Object.freeze(["size", "cpus", "pin", "exclusive", "quiet", "parallel"]);

// Whether one of the program's arguments, resolved against its working directory (`where.paths`, heavy-turn.cjs
// pathsOf), is a script a declared class names: the same file whether it was named `scripts/x.py`, `./scripts/x.py`,
// by its absolute path, or as `x.py` from inside `scripts/`, in the main checkout or a conversation's worktree.
const scriptHit = (rule, paths) =>
    rule.scripts !== undefined && (paths ?? []).some((path) => rule.scripts.some((script) => path === script || path.endsWith(`/${script}`)));

// Targeted single-file / filtered test runs take a wider pool than full builds and workspace fan-outs: four at once
// instead of blocking behind two-slot `cargo` builds or whole-package runs in `heavy`. Only applies when the matched
// rule did not pin its own pool or limit (an owner's override still wins).
const TARGETED_TEST_POOL = "tests";
const TARGETED_TEST_LIMIT = 4;
// The rules a test run queues under, whose `targeted` runs are priced as such (sizeArgs).
const TEST_RULES = Object.freeze(["bun-test", "vitest", "package-script"]);

/**
 * What a rule is matched against, from the program and the arguments it got. An argument with whitespace in it is text (a
 * message, a prompt, a `-c` script whose own programs are judged as they start), never a word that says what runs.
 */
const invocationOf = (program, args) => [program, ...args.map((arg) => (/\s/u.test(arg) ? "…" : arg))].join(" ");

// The rule a program's invocation falls under, with what the queue does with it; undefined for one that is not heavy.
// `where.cwd` is the program's working directory, for a rule with a `cwd`; `where.paths` its arguments as absolute paths,
// for a declared class's `scripts`; `where.heldPools` the pools programs above this one already hold slots of
// (heldPoolsOf), which narrows the rules judged (judgedUnder).
const matchInvocation = (invocation, config, report, where = {}) => {
    const text = invocation.slice(0, MATCH_LIMIT);
    const held = where.heldPools ?? [];
    const nesting = nestingPools(config);
    for (const rule of config.rules) {
        if (!judgedUnder(rule, held, nesting)) {
            continue;
        }
        const pattern = rule.pattern === undefined ? undefined : compileRule(rule, report);
        const hit = pattern?.test(text) === true || scriptHit(rule, where.paths);
        if (!hit || !inDirectory(rule, where.cwd, report)) {
            continue;
        }
        if (rule.exempt === true) {
            return undefined;
        }
        const targetedTest =
            rule.pool === undefined &&
            rule.limit === undefined &&
            TEST_RULES.includes(rule.id) &&
            targetedRun(text);
        const match = {
            id: rule.id,
            pool: targetedTest ? TARGETED_TEST_POOL : (rule.pool ?? config.defaultPool),
            limit: targetedTest ? TARGETED_TEST_LIMIT : (rule.limit ?? config.limit),
            maxHold: rule.maxHoldSeconds ?? config.maxHoldSeconds,
            onDeadline: rule.onDeadline ?? config.onDeadline,
        };
        for (const key of MATCH_EXTRAS) {
            if (rule[key] !== undefined) {
                match[key] = rule[key];
            }
        }
        return match;
    }
    return undefined;
};

// The pools programs above this one hold slots of, from what they handed down: the rule the nearest was queued under
// (INTENTIC_HEAVY_HELD, by its id in the merged table) and the slot queue-run took last (INTENTIC_QUEUE_SLOT,
// `<queue dir>/<pool>/slot.<n>`), which differ when a script queued itself under a queued program. Empty for a program
// nothing above has queued.
const heldPoolsOf = (env, config) => {
    const pools = new Set();
    const held = env.INTENTIC_HEAVY_HELD ?? "";
    if (held !== "") {
        pools.add(ruleById(config, held)?.pool ?? config.defaultPool);
    }
    const slot = env.INTENTIC_QUEUE_SLOT ?? "";
    if (slot !== "") {
        pools.add(slot.split("/").filter((part) => part !== "").at(-2) ?? config.defaultPool);
    }
    return [...pools];
};

// queue-run's flags for a match (bin/queue-run), before its `--`. An older queue-run ignores a flag it does not know.
const queueArgs = (match, config) => [
    "--pool",
    match.pool,
    "--limit",
    String(match.limit),
    "--wait",
    String(config.waitSeconds),
    "--memory-gate",
    String(config.memoryGateSeconds),
    "--max-hold",
    String(match.maxHold),
    "--on-deadline",
    match.onDeadline,
    "--label",
    match.id,
    // Nothing else heavy in this sandbox beside it: queue-run holds new heavy commands and waits out the running ones. A
    // quiet one is exclusive too, whoever marked it.
    ...(match.exclusive === true || match.quiet === true ? ["--exclusive"] : []),
];

// A test run that names what it runs: a word after the test verb that reads as a path, a test file or a filter
// (`pnpm --filter web test src/router/signIn.test.ts`, `bun test --conditions=x src/a.test.ts`, `vitest run tools/`,
// `pnpm --filter @intentic/sandbox test filter-stats`). The
// memory gate prices it as one worker over a few files (memory-room.mjs TARGETED_RUN_BYTES), not as a package's
// suite: measured 2026-09-26..10-02, 2,147 of 2,463 test runs named their files, and the gate held them a median 6.4 s
// for work that takes under one. A recursive or turbo fan-out is never targeted, whatever it names.
// The runner by its name, or as node was asked to run it (`node …/bin/suites.mjs src/x`, how a peak's record names it).
const TEST_VERB = /^(test|(vitest|jest|suites)(\.[cm]?js)?)$/u;
const FAN_OUT = /^(-r|--recursive|turbo|--workspaces?|-ws)$/u;
const PATHLIKE = /[/.]\p{L}|^\p{L}[\w-]*\.(test|spec)\b|\b(test|spec)s?\b/u;
const targetedRun = (invocation) => {
    const words = invocation.slice(0, MATCH_LIMIT).split(/\s+/u).filter((word) => word !== "");
    if (words.some((word) => FAN_OUT.test(word))) {
        return false;
    }
    const verb = words.findIndex((word, index) => TEST_VERB.test(word.split("/").pop() ?? "") && (index > 0 || word !== "test"));
    if (verb === -1) {
        return false;
    }
    // A bare word (`filter-stats`) is a filter too, unless it may be the value of the flag before it (`--reporter dot`).
    return words.slice(verb + 1).some((word, index, rest) => {
        if (word.startsWith("-") || word.startsWith("@") || word === "run" || !/\p{L}/u.test(word)) {
            return false;
        }
        const before = rest[index - 1] ?? "";
        return PATHLIKE.test(word) || !(before.startsWith("-") && before !== "--" && !before.includes("="));
    });
};

// The command `timeout` was asked to bound, from its own arguments: past its flags, two of which take a value, and its
// duration.
const boundedCommand = (words) => {
    let at = 0;
    while (words[at]?.startsWith("-")) {
        at += ["-k", "--kill-after", "-s", "--signal"].includes(words[at]) ? 2 : 1;
    }
    const [command = "", ...args] = words.slice(at + 1);
    return { program: command.split("/").at(-1), args };
};

// queue-run's `--size` for a match: its rule's own price where it names one, `targeted` for a test run aimed at named
// files, nothing for everything else.
const sizeArgs = (match, invocation) => {
    if (match.size !== undefined) {
        return ["--size", match.size];
    }
    return TEST_RULES.includes(match.id) && targetedRun(invocation) ? ["--size", "targeted"] : [];
};

// Translate only known Cargo options. Unknown flags, aliases and help requests keep the original invocation.
// Runtime arguments after `--` belong only to `run`; a toolchain selector belongs before either verb.
const cargoBuildArgs = (args) => {
    const prefix = args[0]?.startsWith("+") ? [args[0]] : [];
    if (args[prefix.length] !== "run") {
        return undefined;
    }
    const build = [...prefix, "build"];
    const values = new Set([
        "--package", "--bin", "--example", "--features", "--profile", "--target", "--target-dir", "--manifest-path",
        "--jobs", "--color", "--message-format", "--config", "--lockfile-path", "-p", "-F", "-j", "-Z",
    ]);
    const switches = new Set([
        "--release", "-r", "--all-features", "--no-default-features", "--locked", "--offline", "--frozen",
        "--verbose", "--quiet", "-q", "--timings", "--future-incompat-report", "--ignore-rust-version", "--keep-going",
    ]);
    for (let i = prefix.length + 1; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--") {
            break;
        }
        if (switches.has(arg) || /^-v+$/u.test(arg) || /^-(p|F|j|Z).+/u.test(arg)) {
            build.push(arg);
        } else if (values.has(arg)) {
            const value = args[++i];
            if (value === undefined || value === "--" || (value.startsWith("-") && !(arg === "-j" || arg === "--jobs"))) {
                return undefined;
            }
            build.push(arg, value);
        } else if (arg.includes("=") && (values.has(arg.split("=")[0]) || arg.startsWith("--timings="))) {
            build.push(arg);
        } else {
            return undefined;
        }
    }
    return build;
};

// When a slot held this long is worth a line in the log: half of what its own rule lets it hold, never for a rule that
// lets it hold forever.
const holdWarnSeconds = (maxHold) => (maxHold > 0 ? maxHold / 2 : undefined);

// The rule a pool's holder ran under, by the label queue-run names it with, as the merged table has it.
const ruleById = (config, id) => config.rules.find((rule) => rule.id === id);

module.exports = {
    QUEUE_SKIPPED_EXIT_CODE,
    SHIPPED_HEAVY_COMMANDS,
    EARLIER_SHIPPED_RULES,
    mergeHeavyRules,
    overridesOf,
    invocationOf,
    matchInvocation,
    queueArgs,
    targetedRun,
    sizeArgs,
    holdWarnSeconds,
    ruleById,
    heldPoolsOf,
    boundedCommand,
    cargoBuildArgs,
    classRules,
    heavyWords,
    memoryMibOf,
    scriptPathOf,
};
