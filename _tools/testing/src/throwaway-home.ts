import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

// The one directory of the real home a throwaway home shares, through a link: the caches suites keep warm across runs
// (bun-vue.ts's compiled components among them).
const SHARED = ".cache";

// A throwaway home per run: Bun fixes os.homedir() at startup, so a suite's own `process.env.HOME = …` cannot redirect it,
// and a test writing under ~ would otherwise write the real one (~/.ssh, ~/.git-credentials). Only ~/.cache is shared.
//
// The link is a JUNCTION on Windows, where a symbolic link needs an administrator or Developer Mode: CI's Windows runner
// has neither, and from 2026-12-08 every run of ci.yml's devices-windows lane died on EPERM here before a test started.
// Any user may make a junction to a local directory; the type is ignored everywhere else. A link that still cannot be
// made costs the run its warm caches, not its tests: it is said on `note` and the run goes on without it.
// `parent` holds it: the run's own temp directory for `suites`, so a run stopped by a signal takes its home with it.
export const makeThrowawayHome = (realHome: string = homedir(), note: (line: string) => void = () => {}, parent: string = tmpdir()): string => {
    const home = mkdtempSync(join(parent, "suites-home-"));
    const shared = join(realHome, SHARED);
    if (existsSync(shared)) {
        try {
            symlinkSync(shared, join(home, SHARED), "junction");
        } catch (error) {
            note(`${shared} is not shared with this run, so its caches start cold (${error instanceof Error ? error.message : String(error)})`);
        }
    }
    return home;
};

/**
 * Where bun keeps the sources it has transpiled, by a hash of each: the caller's own, as a bare `bun test` finds it under
 * the real home. With the throwaway one bun met an empty cache on every run and transpiled each large dependency again,
 * half to three quarters of a CPU second a test process (web and sandbox suites, December 2026).
 */
export const transpilerCache = (env: NodeJS.ProcessEnv = process.env, realHome: string = homedir()): string =>
    env["BUN_RUNTIME_TRANSPILER_CACHE_PATH"] ?? join(env["BUN_INSTALL"] ?? join(realHome, ".bun"), "install", "cache", "@t@");

// The link goes first, on its own: removing a link (a junction included) removes the link and never what it points at,
// and the recursive removal after it then finds no way into the real ~/.cache, whatever it would do on meeting a link.
export const removeThrowawayHome = (home: string): void => {
    const link = join(home, SHARED);
    try {
        if (lstatSync(link).isSymbolicLink()) {
            unlinkSync(link);
        }
    } catch {
        // no link was made (no real ~/.cache), or a test removed it; nothing reaches out of the home
    }
    rmSync(home, { recursive: true, force: true });
};
