#!/usr/bin/env node
import { availableParallelism, cpus } from "node:os";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { conclude, publish, recordingRefusal, rerecordOf, type Reading } from "../baseline.js";
import { INSTR_BUDGETS } from "./instr-budgets.js";
import { countInstructions, NODE_FLAGS, valgrindVersion } from "./cachegrind.js";

const USAGE = `perf:instr [--update] [--only a,b] [--runs N] [--jobs N] [--base <ref>]

  Counts the instructions each scenario's work executes, under Valgrind with node --predictable. Fails only on a budget
  (src/instr/instr-budgets.ts); the diff against baselines/instr.json is a report, compared only on the CPU it was
  recorded on. --update re-records it, in the record workflow only; --runs N measures each scenario N times and reports
  the spread. --base builds <ref> in a temporary checkout, verifies identical scenario results, and compares both sides
  on this machine. It cannot be combined with --update or --runs.
`;

const here = import.meta.dirname;
const packageDir = join(here, "..", "..");
const baselinePath = join(packageDir, "baselines", "instr.json");
const probe = join(here, "counted-process.js");

// Where the report stops calling a move "within": about 500 times the run-to-run spread (single-digit parts per
// million). A CPU with other features moves a count by up to about 1%, so `cpu` is binding: on another CPU the diff is
// shown and not compared.
const TOLERANCE = 0.005;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
};
if (args.includes("--help")) {
    process.stdout.write(USAGE);
    process.exit(0);
}
const refusal = args.includes("--update") ? recordingRefusal(process.env, rerecordOf("instr")) : undefined;
if (refusal !== undefined) {
    process.stderr.write(refusal);
    process.exit(2);
}

const version = valgrindVersion();
if (version === undefined) {
    process.stderr.write(
        "perf:instr needs Valgrind on PATH (Linux: apt-get install valgrind). It counts guest instructions, so there is no fallback.\n",
    );
    process.exit(2);
}

const available = readdirSync(join(here, "scenarios"))
    .filter((file) => file.endsWith(".js"))
    .map((file) => file.slice(0, -".js".length))
    .toSorted();
const only = flag("--only")?.split(",");
const unknown = only?.filter((name) => !available.includes(name)) ?? [];
if (unknown.length > 0) {
    process.stderr.write(`unknown scenario ${unknown.join(", ")}; have ${available.join(", ")}\n`);
    process.exit(2);
}
const names = only ?? available;
const runs = Number(flag("--runs") ?? "1");
const jobs = Number(flag("--jobs") ?? Math.max(1, Math.floor(availableParallelism() / 2)));
const host = {
    node: process.version,
    flags: NODE_FLAGS.join(" "),
    valgrind: version,
    arch: process.arch,
    cpu: cpus()[0]?.model.trim() ?? "unknown",
};

const baseRef = flag("--base");
if (args.includes("--base") && baseRef === undefined) {
    process.stderr.write("--base needs a git revision\n");
    process.exit(2);
}
if (baseRef !== undefined && (args.includes("--update") || args.includes("--runs"))) {
    process.stderr.write("--base compares one run per side and cannot be combined with --update or --runs\n");
    process.exit(2);
}
if (baseRef !== undefined) {
    const { withBaseCheckout } = await import("./base-checkout.js");
    const { decide } = await import("../baseline.js");
    const { scenarioResult } = await import("./scenario-result.js");
    const outcome = await withBaseCheckout(join(packageDir, "..", ".."), baseRef, async (base) => {
        const basePackage = join(base.dir, "_tools", "perf");
        const baseHere = join(basePackage, "dist", "instr");
        const baseProbe = join(baseHere, "counted-process.js");
        const missing = names.filter((name) => !readdirSync(join(baseHere, "scenarios")).includes(`${name}.js`));
        if (missing.length > 0) {
            throw new Error(`${baseRef} has no ${missing.join(", ")} scenario; add the scenario before the change being compared`);
        }

        // A lower count is evidence only when both revisions still compute the same thing. Do this cheap check before
        // either Valgrind run; the result runner is the new checkout's, so an older base needs no support for it.
        for (const name of names) {
            const [before, after] = await Promise.all([
                scenarioResult(join(baseHere, "scenarios", `${name}.js`), basePackage),
                scenarioResult(join(here, "scenarios", `${name}.js`), packageDir),
            ]);
            if (before !== after) {
                throw new Error(`${name}: results differ between ${baseRef} and the working tree\nbase: ${before}\nnew:  ${after}`);
            }
            process.stderr.write(`  ${name}: identical result\n`);
        }

        const measureSide = async (side: string, targetProbe: string, cwd: string): Promise<Record<string, Reading>> => {
            const queue = [...names];
            const measured: Record<string, Reading> = {};
            const workers = Array.from({ length: Math.max(1, Math.ceil(jobs / 2)) }, async () => {
                for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
                    const [setup, full] = await Promise.all([
                        countInstructions(targetProbe, [name, "setup"], cwd),
                        countInstructions(targetProbe, [name, "full"], cwd),
                    ]);
                    measured[name] = { instructions: full - setup };
                    process.stderr.write(`  ${side} ${name}: ${(full - setup).toLocaleString("en-US")}\n`);
                }
            });
            await Promise.all(workers);
            return measured;
        };
        const before = await measureSide("base", baseProbe, basePackage);
        const after = await measureSide("new", probe, packageDir);
        return decide(
            { host, scenarios: before },
            {
                path: `base ${base.commit.slice(0, 12)}`,
                measured: after,
                host,
                tolerance: () => TOLERANCE,
                budgets: INSTR_BUDGETS,
                update: false,
                complete: false,
                binding: [],
                rerecord: rerecordOf("instr"),
            },
        );
    });
    process.stdout.write(`${outcome.text}\n`);
    publish(`perf:instr --base ${baseRef}`, outcome);
    process.exit(outcome.ok ? 0 : 1);
}

// Each measurement is two processes, setup alone and setup + work; the work is their difference.
const measure = async (name: string): Promise<number> => {
    const [setup, full] = await Promise.all([
        countInstructions(probe, [name, "setup"], packageDir),
        countInstructions(probe, [name, "full"], packageDir),
    ]);
    return full - setup;
};

const queue = names.flatMap((name) => Array.from({ length: runs }, () => name));
const counts = new Map<string, number[]>();
const started = Date.now();
// Two processes per measurement, so half the jobs' worth of measurements run at once.
const workers = Array.from({ length: Math.max(1, Math.ceil(jobs / 2)) }, async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
        const instructions = await measure(name);
        counts.set(name, [...(counts.get(name) ?? []), instructions]);
        process.stderr.write(`  ${name}: ${instructions.toLocaleString("en-US")}\n`);
    }
});
await Promise.all(workers);
process.stderr.write(`measured ${names.length} scenarios × ${runs} in ${((Date.now() - started) / 1000).toFixed(0)}s\n\n`);

if (runs > 1) {
    for (const name of names) {
        const taken = counts.get(name)!;
        const [min, max] = [Math.min(...taken), Math.max(...taken)];
        process.stdout.write(
            `${name}: ${min.toLocaleString("en-US")} … ${max.toLocaleString("en-US")} (spread ${(min === 0 ? 0 : ((max - min) / min) * 1e6).toFixed(1)} ppm)\n`,
        );
    }
    process.stdout.write("\n");
}

// The first run of each is the reading: `--runs` is a check on the instrument, not a sample to average.
const measured: Record<string, Reading> = Object.fromEntries(names.map((name) => [name, { instructions: counts.get(name)![0]! }]));
const outcome = conclude({
    path: baselinePath,
    measured,
    host,
    tolerance: () => TOLERANCE,
    budgets: INSTR_BUDGETS,
    update: args.includes("--update"),
    complete: only === undefined,
    binding: ["node", "flags", "arch", "cpu"],
    rerecord: rerecordOf("instr"),
});
process.stdout.write(`${outcome.text}\n`);
publish("perf:instr", outcome);
process.exit(outcome.ok ? 0 : 1);
