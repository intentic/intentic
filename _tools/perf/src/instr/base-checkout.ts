import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

export interface BaseCheckout {
    readonly dir: string;
    readonly commit: string;
}

const run = (command: string, args: readonly string[], cwd?: string): string => {
    const result = spawnSync(command, [...args], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, CI: "1" },
        maxBuffer: 16 * 1024 * 1024,
    });
    if (result.status !== 0) {
        const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
        throw new Error(`${command} ${args.join(" ")} failed${cwd === undefined ? "" : ` in ${cwd}`}\n${output.slice(-6000)}`);
    }
    return result.stdout.trim();
};

/**
 * Builds a revision in a disposable archive, never in the caller's checkout. The base has its own node_modules and dist,
 * so package imports cannot accidentally resolve to the working tree's code. The archive and everything built in it are
 * removed before this returns, including on a failed install, build or measurement.
 */
export const withBaseCheckout = async <T>(repo: string, ref: string, use: (base: BaseCheckout) => Promise<T>): Promise<T> => {
    const commit = run("git", ["-C", repo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    const temporary = mkdtempSync(join(tmpdir(), "intentic-perf-base-"));
    try {
        const dir = join(temporary, "checkout");
        const archive = join(temporary, "base.tar");
        mkdirSync(dir);
        run("git", ["-C", repo, "archive", "--format=tar", `--output=${archive}`, commit]);
        run("tar", ["-xf", archive, "-C", dir]);
        process.stderr.write(`preparing base ${commit.slice(0, 12)} in a temporary checkout\n`);
        run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"], dir);
        const perf = join(dir, "_tools/perf");
        const filters = installHarness(repo, perf, import.meta.dirname);
        run("pnpm", ["--filter", "@intentic/perf^...", ...filters, "build"], dir);
        return await use({ dir, commit });
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
};

// Always replay the compiled probe, scenarios and fixtures together. A package we started measuring after the
// base revision may be missing from perf's old manifest. Link only to its counterpart inside the archive.
export const installHarness = (repo: string, perf: string, compiled: string): string[] => {
    cpSync(compiled, join(perf, "dist/instr"), { recursive: true });
    const scope = "node_modules/@intentic";
    const current = join(repo, "_tools/perf", scope);
    const filters: string[] = [];
    for (const name of readdirSync(current)) {
        const link = join(perf, scope, name);
        if (existsSync(link)) {
            continue;
        }
        const path = relative(repo, realpathSync(join(current, name)));
        const source = join(perf, "../..", path);
        if (!path.startsWith("_") || !existsSync(join(source, "package.json"))) {
            continue;
        }
        mkdirSync(join(perf, scope), { recursive: true });
        symlinkSync(source, link, "dir");
        filters.push("--filter", `@intentic/${name}...`);
    }
    return filters;
};
