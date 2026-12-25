// The other half of heavy-hook.cjs, for programs that are not node scripts (pnpm's own binary, bun, cargo): a thin
// wrapper of that name, first on the agent's PATH (_sandbox/sandbox/bin/heavy-shims), runs
// `node heavy-exec.cjs <wrapper dir> <program> <args…>`. The program is the one its wrapper stands for, its arguments
// are the ones it was given; heavy-turn.cjs judges them, and then this process becomes the real program, found on the
// PATH past the wrappers. `timeout` is the one that is not heavy itself: what it bounds is judged, and takes its turn
// before the limit starts to run.
"use strict";

const { delimiter, join, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");
const { become, exitOf, pendingSpec, runnable, takeTurn } = require("./heavy-turn.cjs");
const { boundedCommand, cargoBuildArgs, matchInvocation, ruleById } = require("./heavy-rules.cjs");

const [shims = "", program = "", ...args] = process.argv.slice(2);

// The real program: the first executable of that name on the PATH that is not a wrapper. The PATH it runs with keeps the
// wrappers, so a program it starts in turn (a package script's `bun test`) is judged the same way.
const real = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => entry !== "" && resolve(entry) !== resolve(shims))
    .map((entry) => join(entry, program))
    .find(runnable);

if (real === undefined) {
    process.stderr.write(`${program}: command not found\n`);
    process.exit(127);
}
// The child holds the slot only while compiling. The original run then starts with its untouched environment,
// so a server inherits neither the build's slot nor its toolchain priority. This build stays local to warm its artifacts.
let build;
let buildEnv = process.env;
let spec;
try {
    spec = pendingSpec();
    const translated = program === "cargo" ? cargoBuildArgs(args) : undefined;
    if (spec !== undefined && translated !== undefined &&
        matchInvocation([program, ...translated].join(" "), spec.rules, undefined, { cwd: process.cwd() })?.id === "cargo") {
        build = translated;
        const offload = { ...spec.offload };
        delete offload.cargo;
        buildEnv = { ...process.env, INTENTIC_HEAVY: JSON.stringify({ ...spec, offload }) };
    }
} catch {
    // allow(silent-catch): an unreadable table preserves the original invocation
}
if (build !== undefined) {
    const compiled = spawnSync(process.execPath, [__filename, shims, program, ...build], { stdio: "inherit", env: buildEnv });
    if (compiled.status !== 0) {
        process.exit(exitOf(compiled.status, compiled.signal));
    }
}
try {
    // After its prebuild, a `cargo run` is judged again only for a class a project declared (`cargo run --bin capture`):
    // any other rule would hold a slot for as long as a server it starts keeps running.
    const declaredOnly = (match) => ruleById(spec?.rules ?? { rules: [] }, match.id)?.declared !== true;
    // A kind that goes to a runner is sent by the command itself, as it starts under the limit.
    const offloaded = (match) => process.env.INTENTIC_OFFLOAD !== "0" && spec?.offload?.[match.id] !== undefined;
    takeTurn({
        ...(program === "timeout" ? { ...boundedCommand(args), unless: offloaded } : { program, args, unless: build === undefined ? undefined : declaredOnly }),
        command: [real, ...args],
    });
} catch {
    // allow(silent-catch): a table that does not parse runs the program as if unjudged
}
// `real` passed the executable check above, so this execve does not fail the way that aborts a process.
become(real, [program, ...args], process.env);
