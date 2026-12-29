// DO THE PATCHES STILL FIT? Ours on CEF's branch, and then everything CEF's patch list does to Chromium, ours in it, on
// the very Chromium target.ts names. A few minutes instead of a build: of Chromium, and of the repositories its DEPS pins,
// it fetches the files the patches name and nothing else. CEF's own two scripts then patch those as they do in a build
// (CEF's automate-git.py), so what fits here fits there.
//
//   node scripts/check/patches.ts
//
// The version is target.ts's, or the one CHROMIUM, CEF_BRANCH and CEF_COMMIT name in the environment, as for build.sh.
// Needs git, patch and python3, since CEF's list and DEPS are Python. Exits 1 when a patch does not fit, and says which one,
// whose it is and in which file.
import { execFile, spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { findTarget } from "../target.ts";

const PACKAGE = join(import.meta.dirname, "../..");
// Chromium's mirror on GitHub, whose commits are the same ones. Chromium's own server takes minutes to look up this many
// files.
const CHROMIUM_GIT = "https://github.com/chromium/chromium.git";
const GIT_TRIES = 3;

export interface Misfit {
    readonly patch: string;
    readonly file: string;
    readonly why: string;
}

const run = promisify(execFile);
const git = async (folder: string, ...words: string[]): Promise<void> => {
    await run("git", ["-C", folder, "-c", "user.name=intentic", "-c", "user.email=agent@intentic.dev", ...words]);
};

// What does not fit, from what CEF's scripts say: patch_updater.py, which runs `patch`, and patcher.py, which runs
// `git apply`. Neither names the patch and the file in one line.
export const misfits = (said: string): Misfit[] => {
    const found: Misfit[] = [];
    let patch = "";
    let file = "";
    let line = "";
    for (const text of said.split("\n")) {
        const begun = /^(?:--> Reading patch file .*\/|Apply )([^/]+)\.patch(?: in .*)?$/.exec(text)?.[1];
        if (begun !== undefined) {
            patch = begun;
        }
        file = /^(?:patching file |\|diff --git )(\S+)/.exec(text)?.[1] ?? file;
        line = /^Hunk #\d+ FAILED at (\d+)/.exec(text)?.[1] ?? line;
        const hunks = /^(\d+ out of \d+) hunks? FAILED/.exec(text)?.[1];
        const refused = /^\s*error: patch failed: (.+):(\d+)$/.exec(text);
        const missing = /^\s*error: (.+): No such file or directory$/.exec(text)?.[1] ?? (text.startsWith("No file to patch.") ? file : undefined);
        if (hunks !== undefined) {
            found.push({ patch, file, why: `${hunks} places are not as it knows them, the last at line ${line}` });
        } else if (refused !== null) {
            found.push({ patch, file: refused[1] ?? "", why: `the place at line ${refused[2]} is not as it knows it` });
        } else if (missing !== undefined) {
            found.push({ patch, file: missing, why: "there is no such file" });
        }
    }
    return found;
};

// The repositories CEF's list patches, by the folder each has in a build, with the files its patches name.
const readList = async (cef: string): Promise<Map<string, Set<string>>> => {
    const print = 'import json, sys; scope = {}; exec(open(sys.argv[1]).read(), scope); print(json.dumps(scope["patches"]))';
    const { stdout } = await run("python3", ["-c", print, join(cef, "patch/patch.cfg")]);
    // SAFETY: CEF's own list, whose scripts read these two of each entry.
    const patches = JSON.parse(stdout) as { name: string; path?: string }[];
    const list = new Map([["src", new Set(["DEPS"])]]);
    for (const { name, path } of patches) {
        const folder = path === undefined ? "src" : `src/${path}`;
        const files = list.get(folder) ?? new Set();
        const patch = await readFile(join(cef, "patch/patches", `${name}.patch`), "utf8");
        for (const [, before, after] of patch.matchAll(/^diff --git (\S+) (\S+)$/gm)) {
            files.add(before!).add(after!);
        }
        list.set(folder, files);
    }
    return list;
};

// Where DEPS has the other repositories from, and at which commit, which it says by way of its own variables.
const readPins = async (deps: string): Promise<Record<string, string>> => {
    const print = `import json, sys
scope = {"Str": str}
scope["Var"] = lambda name: scope["vars"][name]
exec(open(sys.argv[1]).read(), scope)
print(json.dumps({folder: pin if isinstance(pin, str) else pin.get("url") for folder, pin in scope["deps"].items()}))`;
    const { stdout } = await run("python3", ["-c", print, deps], { maxBuffer: 16 * 1024 * 1024 });
    // SAFETY: made by the line above, which writes each folder's pin as text.
    return JSON.parse(stdout) as Record<string, string>;
};

// Those files, in a repository of their own: CEF's scripts ask git about each one, which takes a while among Chromium's
// half a million. A file that is not there is one a patch makes, or one Chromium no longer has: patching tells them apart.
const fetchFiles = async (folder: string, url: string, commit: string, files: ReadonlySet<string>): Promise<void> => {
    for (let tries = 1; ; tries += 1) {
        await rm(folder, { recursive: true, force: true });
        await run("git", ["init", "--quiet", folder]);
        await git(folder, "config", "remote.origin.url", url);
        await git(folder, "config", "remote.origin.promisor", "true");
        await git(folder, "sparse-checkout", "set", "--no-cone", ...[...files].map((file) => `/${file}`));
        try {
            await git(folder, "fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", commit);
            await git(folder, "checkout", "--quiet", "FETCH_HEAD");
            break;
        } catch (error) {
            if (tries === GIT_TRIES) {
                throw error;
            }
        }
    }
    await rm(join(folder, ".git"), { recursive: true });
    await run("git", ["init", "--quiet", folder]);
    await git(folder, "add", "--all", "--force");
    await git(folder, "commit", "--quiet", "--message", commit);
};

// On another Chromium than CEF last tested, a build first has CEF fit its patches again, which forgives a line or two that
// moved, and writes them down as they fit now. Then it applies them, which forgives nothing.
const patchAll = async (src: string, chromium: string): Promise<{ fits: boolean; said: string }> => {
    const tested = await readFile(join(src, "cef/CHROMIUM_BUILD_COMPATIBILITY.txt"), "utf8");
    const scripts = tested.includes(`'refs/tags/${chromium}'`) ? ["patcher.py"] : ["patch_updater.py", "patcher.py"];
    let said = "";
    for (const script of scripts) {
        const { status, stdout, stderr } = spawnSync("python3", [join(src, "cef/tools", script)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        said += stdout + stderr;
        if (status !== 0) {
            return { fits: false, said };
        }
    }
    return { fits: true, said };
};

// Our patch that brings this one of CEF's list or changes it, if one does.
const oursWith = async (name: string): Promise<string | undefined> => {
    for (const file of await readdir(join(PACKAGE, "patches"))) {
        if ((await readFile(join(PACKAGE, "patches", file), "utf8")).includes(`\n+++ b/patch/patches/${name}.patch\n`)) {
            return file;
        }
    }
    return undefined;
};

const main = async (): Promise<void> => {
    const { CHROMIUM, CEF_BRANCH, CEF_COMMIT } = process.env;
    const named = CHROMIUM !== undefined && CEF_BRANCH !== undefined && CEF_COMMIT !== undefined;
    const target = named ? { chromium: CHROMIUM, cefBranch: CEF_BRANCH, cefCommit: CEF_COMMIT } : await findTarget();
    const work = await mkdtemp(join(tmpdir(), "patches-fit-"));
    try {
        // Says for itself which of ours no longer fits CEF.
        const { status } = spawnSync(join(PACKAGE, "scripts/build.sh"), ["patches"], {
            stdio: "inherit",
            env: { ...process.env, ENGINE_WORK: work, CEF_BRANCH: target.cefBranch, CEF_COMMIT: target.cefCommit },
        });
        if (status !== 0) {
            process.exitCode = 1;
            return;
        }
        const cef = join(work, "cef-ours");
        const src = join(work, "src");
        const { src: ofChromium, ...others } = Object.fromEntries(await readList(cef));
        await fetchFiles(src, CHROMIUM_GIT, `refs/tags/${target.chromium}`, ofChromium!);
        const pins = await readPins(join(src, "DEPS"));
        await Promise.all(
            Object.entries(others).map(async ([folder, files]) => {
                const [, url, commit] = /^(.+)@([0-9a-f]+)$/.exec(pins[folder] ?? "") ?? [];
                if (url === undefined || commit === undefined) {
                    throw new Error(`CEF patches ${folder}, and Chromium ${target.chromium}'s DEPS names no commit of it`);
                }
                await fetchFiles(join(work, folder), url, commit, files);
            }),
        );
        await cp(cef, join(src, "cef"), { recursive: true });

        const { fits, said } = await patchAll(src, target.chromium);
        if (fits) {
            console.log(`Every patch fits Chromium ${target.chromium}: ours, and CEF's own at ${target.cefCommit}.`);
            return;
        }
        console.log(said);
        for (const { patch, file, why } of misfits(said)) {
            const ours = await oursWith(patch);
            const whose = ours === undefined ? "CEF's own" : `ours, from ${ours}`;
            const where = ours === undefined ? "" : ` file=${join("_editor/browser-engine/patches", basename(ours))}`;
            console.error(`::error${where}::${patch}.patch (${whose}) does not fit ${file} of Chromium ${target.chromium}: ${why}`);
        }
        process.exitCode = 1;
    } finally {
        await rm(work, { recursive: true, force: true });
    }
};

if (import.meta.main) {
    await main();
}
