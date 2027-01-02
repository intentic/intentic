// A package test checks the result, then emits one reading. The same test can run over a package from before
// the optimization. Its budget applies to today's code only.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

const rustTest = /^tests\/([\w-]+)\.rs$/u;
const androidTest = /^([\w-]+)\/src\/test\/kotlin\/(.+)Test\.kt$/u;
const folder = "_tools/perf/operations";
const validPath = (path) => /^_[\w-]+\/[\w-]+\/(?:[\w.-]+\/)*[\w.-]+$/u.test(path) && !path.split("/").some((part) => part === "." || part === "..");

export const operations = (root) => {
    const dir = join(root, folder);
    if (!existsSync(dir)) {
        return [];
    }
    // The bare checkout can still read existing claims and run the lexer tests before pnpm install.
    const { z } = createRequire(import.meta.url)("zod");
    const filePath = z.string().refine(validPath);
    const schema = z.strictObject({
        what: z.string().trim().min(1),
        metric: z.string().trim().min(1),
        max: z.int().nonnegative(),
        test: filePath,
        covers: z.array(z.string()).min(1),
        fixtures: z.array(filePath).default([]),
    });
    return readdirSync(dir)
        .filter((file) => file.endsWith(".json"))
        .toSorted()
        .map((file) => {
            const name = file.slice(0, -5);
            const path = `${folder}/${file}`;
            const parsed = schema.safeParse(JSON.parse(readFileSync(join(root, path), "utf8")));
            if (!parsed.success) {
                throw new Error(`${path}: invalid operation or budget: ${parsed.error.message}`);
            }
            const { what, metric, max, covers, test, fixtures } = parsed.data;
            const relativeTest = test.split("/").slice(2).join("/");
            if (
                !/^[a-z][a-z0-9-]*$/u.test(name) ||
                !(relativeTest.endsWith(".test.ts") || androidTest.test(relativeTest) || rustTest.test(relativeTest))
            ) {
                throw new Error(`${path}: expected a named operation, metric, nonnegative integer budget and package test`);
            }
            const pkg = test.split("/").slice(0, 2).join("/");
            if (
                !covers.every((unit) => {
                    const [source, id, extra] = unit.split("#");
                    return validPath(source) && source.startsWith(`${pkg}/`) && id && extra === undefined && existsSync(join(root, source));
                })
            ) {
                throw new Error(`${path}: expected production units in ${pkg} and fixture paths`);
            }
            for (const input of [test, ...fixtures]) {
                if (!existsSync(join(root, input))) {
                    throw new Error(`${path}: missing ${input}`);
                }
            }
            return { name, path, what, metric, max, covers, pkg, test, fixtures };
        });
};

const run = (cwd, command, args, probe) => {
    const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: probe ? { ...process.env, INTENTIC_PERF_PROBE: probe } : process.env,
    });
    if (result.error) {
        throw result.error;
    }
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(" ")} failed\n${output.slice(-3500)}`);
    }
    return output;
};

export const reading = (name, output) => {
    const prefix = `PERF ${name} `;
    const lines = output
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.startsWith(prefix));
    const match = /^(\d+) (.+)$/u.exec(lines[0]?.slice(prefix.length) ?? "");
    if (lines.length !== 1 || !match || !Number.isSafeInteger(Number(match[1]))) {
        throw new Error(`${name}: expected one PERF reading with a count and checked result`);
    }
    return { count: Number(match[1]), result: match[2] };
};

const measure = (root, { name, test, pkg }, side) => {
    const cwd = join(root, pkg);
    const file = test.slice(pkg.length + 1);
    const android = androidTest.exec(file);
    const rust = rustTest.exec(file);
    let output;
    if (android) {
        output = run(
            cwd,
            "bash",
            [
                "scripts/gradle.sh",
                "--info",
                "--console=plain",
                "--max-workers=3",
                `:${android[1]}:testDebugUnitTest`,
                "--rerun",
                "--tests",
                `${android[2].replaceAll("/", ".")}Test`,
            ],
            side,
        );
    } else if (rust) {
        output = run(cwd, "cargo", ["test", "--locked", "--release", "--test", rust[1], "--", "--nocapture"], side);
    } else {
        output = run(cwd, "bun", ["test", `./${file}`], side);
    }
    return reading(name, output);
};

const previous = (root, op, ref) => {
    const { pkg, test } = op;
    const commit = run(root, "git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
    const dir = mkdtempSync(join(tmpdir(), "perf-ops-"));
    try {
        const tar = join(dir, "base.tar");
        run(root, "git", ["archive", "--format=tar", `--output=${tar}`, commit, "--", pkg]);
        run(dir, "tar", ["-xf", tar]);
        mkdirSync(dirname(join(dir, test)), { recursive: true });
        copyFileSync(join(root, test), join(dir, test));
        // Only this package varies. Bun resolves external libraries and the test preload against the same install.
        if (test.endsWith(".ts")) {
            symlinkSync(join(root, pkg, "node_modules"), join(dir, pkg, "node_modules"), "dir");
            if (pkg !== "_tools/testing") {
                mkdirSync(join(dir, "_tools"), { recursive: true });
                symlinkSync(join(root, "_tools/testing"), join(dir, "_tools/testing"), "dir");
            }
        }
        return measure(dir, op, "base");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

export const checkOperation = (root, op, base) => {
    const before = base ? previous(root, op, base) : undefined;
    const current = measure(root, op, "current");
    return compareOperation(op, current, before);
};

export const compareOperation = (op, current, before) => {
    if (before && before.result !== current.result) {
        throw new Error(`${op.name}: results differ (${before.result} vs ${current.result})`);
    }
    const report = `${op.name}: ${before ? `${before.count} -> ` : ""}${current.count} ${op.metric} (max ${op.max}), result ${current.result}`;
    if (current.count > op.max) {
        throw new Error(`over budget: ${report}`);
    }
    return report;
};

if (import.meta.main) {
    const {
        values: { only, base },
    } = parseArgs({ options: { only: { type: "string" }, base: { type: "string" } } });
    const root = join(import.meta.dirname, "../..");
    const available = operations(root);
    const names = only?.split(",") ?? available.map((op) => op.name);
    for (const name of names) {
        const op = available.find((item) => item.name === name);
        if (!op) {
            throw new Error(`unknown operation ${name}`);
        }
        process.stdout.write(`${checkOperation(root, op, base)}\n`);
    }
}
