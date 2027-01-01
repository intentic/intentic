import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
    const commit = run("git", ["-C", repo, "rev-parse", "--verify", `${ref}^{commit}`]);
    const temporary = mkdtempSync(join(tmpdir(), "intentic-perf-base-"));
    try {
        const dir = join(temporary, "checkout");
        const archive = join(temporary, "base.tar");
        mkdirSync(dir);
        run("git", ["-C", repo, "archive", "--format=tar", `--output=${archive}`, commit]);
        run("tar", ["-xf", archive, "-C", dir]);
        process.stderr.write(`preparing base ${commit.slice(0, 12)} in a temporary checkout\n`);
        run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"], dir);
        run("pnpm", ["--filter", "@intentic/perf...", "build"], dir);
        return await use({ dir, commit });
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
};
