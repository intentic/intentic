import { WORKSPACE_ROOT } from "@intentic/constants";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Pairing } from "../config.js";
import { bridgeClones, realBridgeExec, retirableClone } from "../bridge/git-bridge.js";
import { IGNORES, sshAlias } from "../ssh.js";
import { healConflictOf } from "../mutagen.js";
import { carryState } from "../mutagen-move.js";
import {
    absentInSandbox,
    absentProbeArgv,
    clearConflictResidue,
    findDerivedHusks,
    type HealConflict,
    ignoreMatcher,
    isDerivedHusk,
    isSafeRelativePath,
    isShellSafePath,
    sweepableHusks,
} from "../ignores/residue.js";

// The invariant every test here defends: nothing is removed that the session would have carried. The cases are the
// ones measured on a dogfooding machine — six package directories moved in the sandbox, each left standing on this
// device by a `node_modules` and a `.turbo` nobody wrote.

const ignored = ignoreMatcher(IGNORES);

describe("ignoreMatcher", () => {
    it("matches a bare pattern at every depth, the way Mutagen does", () => {
        expect(ignored(`node_modules`)).toBe(true);
        expect(ignored(`intentic/_extensions/acceptance/node_modules`)).toBe(true);
        expect(ignored(`a/b/c/.turbo`)).toBe(true);
    });

    it("keeps an anchored pattern at the root, where two directories share one name", () => {
        // The WORKSPACE's state dir is excluded wholesale; a repository's own committed `.intentic/` is content.
        expect(ignored(`.intentic`)).toBe(true);
        expect(ignored(`intentic/.intentic`)).toBe(false);
        expect(ignored(`intentic/.intentic/checks.json`)).toBe(false);
    });

    // The session ignores env files and credentials because they are private, and nothing rebuilds them: a folder whose
    // only content is one must never read as residue, or the heal would delete a secret along with its folder.
    it("never counts a secret as ignored content, whatever the session's list says", () => {
        for (const secret of [`.env`, `.env.local`, `.env.development.local`, `web/.secrets.json`, `claude.json`]) {
            expect(ignored(secret)).toBe(false);
        }
        expect(ignoreMatcher([`/.env`, `.env.local`])(`.env.local`)).toBe(false);
    });

    it("matches nothing for a pattern spelling it was never taught", () => {
        // The failure that matters is the one that widens deletion; an unreadable pattern must only narrow it.
        const exotic = ignoreMatcher([`**/build`, `!keep`, `src/*.log`]);
        expect(exotic(`build`)).toBe(false);
        expect(exotic(`src/a.log`)).toBe(false);
        expect(exotic(`keep`)).toBe(false);
    });

    it("leaves a real source path alone", () => {
        expect(ignored(`intentic/_extensions/acceptance/src/index.ts`)).toBe(false);
        expect(ignored(`package.json`)).toBe(false);
    });
});

describe("path guards", () => {
    it("refuses anything that could leave the synced folder", () => {
        for (const path of [``, `/etc/passwd`, `../outside`, `a/../../b`, `a/./b`, `a//b`, `a\\b`, `a\0b`]) {
            expect(isSafeRelativePath(path)).toBe(false);
        }
        expect(isSafeRelativePath(`intentic/_extensions/acceptance`)).toBe(true);
    });

    it("holds a path with a space out of the REMOTE probe rather than mangling it", () => {
        // ssh joins its argv into one string the far side re-parses: a space would become two paths.
        expect(isSafeRelativePath(`my folder/pkg`)).toBe(true);
        expect(isShellSafePath(`my folder/pkg`)).toBe(false);
        expect(isShellSafePath(`intentic/_extensions/acceptance`)).toBe(true);
        expect(isShellSafePath(`pkg;rm -rf /`)).toBe(false);
        expect(isShellSafePath(`pkg$(whoami)`)).toBe(false);
        expect(isShellSafePath(`-rf`)).toBe(false);
    });
});

let scratch: string | undefined;

const tree = async (layout: Record<string, string | null>): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), `residue-`));
    scratch = root;
    for (const [path, content] of Object.entries(layout)) {
        const full = join(root, path);
        if (content === null) {
            await mkdir(full, { recursive: true });
            continue;
        }
        await mkdir(join(full, `..`), { recursive: true });
        await writeFile(full, content);
    }
    return root;
};

afterEach(async () => {
    if (scratch !== undefined) {
        await rm(scratch, { recursive: true, force: true });
        scratch = undefined;
    }
});

describe("isDerivedHusk", () => {
    it("is true for the shape that wedged the dogfooding machine: only build output left", async () => {
        const root = await tree({
            "pkg/node_modules/left-pad/index.js": `module.exports = 1;`,
            "pkg/.turbo": null,
            "pkg/.cache": null,
        });
        expect(await isDerivedHusk(root, `pkg`, ignored)).toBe(true);
    });

    it("is false the moment one file sync would have carried is in there", async () => {
        const root = await tree({ "pkg/node_modules/x.js": `1`, "pkg/README.md": `#` });
        expect(await isDerivedHusk(root, `pkg`, ignored)).toBe(false);
    });

    it("is false for a real file buried under directories that are themselves empty", async () => {
        const root = await tree({ "pkg/node_modules/x.js": `1`, "pkg/src/deep/keep.ts": `export {};` });
        expect(await isDerivedHusk(root, `pkg`, ignored)).toBe(false);
    });

    it("is true for a directory holding nothing but another husk", async () => {
        const root = await tree({ "group/pkg/dist/main.js": `1`, "group/pkg/.turbo": null });
        expect(await isDerivedHusk(root, `group`, ignored)).toBe(true);
    });

    it("is true for an empty directory: there is nothing in it to lose", async () => {
        const root = await tree({ empty: null });
        expect(await isDerivedHusk(root, `empty`, ignored)).toBe(true);
    });

    // A secret is not build output: the heal removing this folder would delete a key nothing can rebuild.
    it("is false for a directory whose only content besides build output is an env file", async () => {
        const root = await tree({ "web/node_modules/x.js": `1`, "web/.env.local": `API_KEY=secret` });
        expect(await isDerivedHusk(root, `web`, ignored)).toBe(false);
    });

    // The second defence, so a report that classified a repository as residue still removes nothing: `.git` is under
    // the same ignore patterns as `node_modules`, and reading those alone calls this directory empty.
    it("is false for a directory whose only content is a git repository", async () => {
        const root = await tree({ "pkg/.git/HEAD": `ref: refs/heads/main`, "pkg/node_modules/x.js": `1` });
        expect(await isDerivedHusk(root, `pkg`, ignored)).toBe(false);
    });

    it("is false for a path that cannot be read at all, rather than assuming", async () => {
        const root = await tree({ "pkg/README.md": `#` });
        expect(await isDerivedHusk(root, `nothing-here`, ignored)).toBe(false);
    });
});

describe("findDerivedHusks", () => {
    it("returns the outermost residue and nothing inside it", async () => {
        const root = await tree({
            "keep/src/index.ts": `export {};`,
            "keep/node_modules/x.js": `1`,
            "gone/node_modules/x.js": `1`,
            "gone/.turbo": null,
            "group/inner/dist/main.js": `1`,
            "group/other/package.json": `{}`,
        });
        const husks = await findDerivedHusks(root, ignored);
        // `gone` and `group/inner` are residue; `keep` holds real source and `group` holds a real package.
        expect([...husks].sort()).toEqual([`gone`, `group/inner`]);
    });

    // The sweep runs unprompted whenever a session is made from nothing, so this is the pass that would have taken
    // the four extension clones without anybody pressing anything.
    it("leaves a directory holding a git repository alone", async () => {
        const root = await tree({ "clone/.git/HEAD": `ref: refs/heads/main`, "clone/node_modules/x.js": `1`, "gone/dist/main.js": `1` });
        expect(await findDerivedHusks(root, ignored)).toEqual([`gone`]);
    });

    it("never returns the sync root, even when the whole folder reads as residue", async () => {
        const root = await tree({ "a/node_modules/x.js": `1`, "b/dist/y.js": `1` });
        // Every child is a husk, so the root is one too — and emptying the folder is not what this sweeps for.
        expect(await findDerivedHusks(root, ignored)).toEqual([]);
    });
});

describe("sweepableHusks", () => {
    // A sandbox mid-rebuild answers "absent" to everything; a present PARENT is what says a directory was really
    // removed from somewhere that still exists.
    it("keeps only residue whose parent the sandbox still has", () => {
        const absent = new Set([`intentic/_extensions/acceptance`, `orphan/pkg`, `orphan`]);
        expect(sweepableHusks([`intentic/_extensions/acceptance`, `orphan/pkg`], absent)).toEqual([`intentic/_extensions/acceptance`]);
    });

    it("sweeps nothing at all when the sandbox never answered", () => {
        expect(sweepableHusks([`pkg`], undefined)).toEqual([]);
    });

    it("treats a root-level directory's parent as present, since the sync root always is", () => {
        expect(sweepableHusks([`pkg`], new Set([`pkg`]))).toEqual([`pkg`]);
    });
});

describe("absentInSandbox", () => {
    it("asks in one call, about shell-safe paths only, and reads back what is missing", async () => {
        const seen: string[][] = [];
        const absent = await absentInSandbox(
            {
                run: async (_command, args) => {
                    seen.push([...args]);
                    return `pkg-a\n`;
                },
            },
            { kind: `ssh`, alias: `intentic-sync-box` },
            WORKSPACE_ROOT,
            [`pkg-a`, `pkg-b`, `awkward name`],
        );
        expect(absent).toEqual(new Set([`pkg-a`]));
        expect(seen).toHaveLength(1);
        expect(seen[0]).toContain(`pkg-a`);
        expect(seen[0]).toContain(`/work`);
        // The unaskable spelling never reaches the wire.
        expect(seen[0]).not.toContain(`awkward name`);
    });

    // `docker exec` gets the script as one argument with no ssh-style quoting around it: a quoted script would reach the
    // container's shell as a single word and probe nothing.
    it("asks a docker pairing's container the same question through docker exec", async () => {
        const seen: { command: string; args: string[] }[] = [];
        const absent = await absentInSandbox(
            {
                run: async (command, args) => {
                    seen.push({ command, args: [...args] });
                    return `pkg-b\n`;
                },
            },
            { kind: `docker`, container: `intentic-sandbox-sandbox-box` },
            WORKSPACE_ROOT,
            [`pkg-a`, `pkg-b`],
        );
        expect(absent).toEqual(new Set([`pkg-b`]));
        expect(seen).toEqual([
            {
                command: `docker`,
                args: [`exec`, `intentic-sandbox-sandbox-box`, `sh`, `-c`, expect.not.stringMatching(/^'/), `_`, WORKSPACE_ROOT, `pkg-a`, `pkg-b`],
            },
        ]);
        expect(absentProbeArgv({ kind: `ssh`, alias: `intentic-sync-box` }, WORKSPACE_ROOT, [`pkg-a`]).args[5]).toMatch(/^'.*'$/);
    });

    it("answers undefined when ssh failed, which must never read as 'the sandbox does not have it'", async () => {
        expect(await absentInSandbox({ run: async () => undefined }, { kind: `ssh`, alias: `alias` }, `/work`, [`pkg`])).toBeUndefined();
    });
});

describe("clearConflictResidue", () => {
    const quiet = (): void => {};
    const deletion = (path: string, paths: readonly string[]): HealConflict =>
        healConflictOf(
            {
                root: path,
                alphaChanges: paths.map((blocker) => ({ path: blocker, new: { kind: "untracked" } })),
                betaChanges: [{ path, old: { kind: "directory" } }],
            },
            ignored,
        );

    it("clears the device's build output and leaves a real disagreement standing", async () => {
        const root = await tree({
            "gone/node_modules/x.js": `1`,
            "gone/.turbo": null,
            "disputed/README.md": `mine`,
        });
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: quiet,
            conflicts: [
                deletion("gone", ["gone/node_modules", "gone/.turbo"]),
                { path: `disputed/README.md`, local: `modified`, sandbox: `modified`, nature: `both-edited` },
            ],
        });
        expect(outcome.removed).toEqual(["gone/node_modules", "gone/.turbo"]);
        expect(outcome.standing).toBe(1);
        expect(await isDerivedHusk(root, `disputed`, ignored)).toBe(false);
    });

    it("clears reported blockers while synced files are still waiting for Mutagen's deletion", async () => {
        const path = "intentic/_sandbox/claude-plugin";
        const paths = ["dist", ".turbo", "node_modules", ".cache"].map((name) => `${path}/${name}`);
        const root = await tree({
            ...Object.fromEntries(paths.map((blocker) => [`${blocker}/output`, "built"])),
            [`${path}/generated/skills/fileq`]: "synced",
            [`${path}/notes.md`]: "written since the scan",
        });
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: quiet,
            conflicts: [deletion(path, paths)],
        });
        expect(outcome).toEqual({ removed: paths, standing: 0 });
        expect((await readdir(join(root, path))).sort()).toEqual(["generated", "notes.md"]);
        expect(await readFile(join(root, path, "notes.md"), "utf8")).toBe("written since the scan");
    });

    it("preserves build files when a reported parent directory has been replaced by a link", async () => {
        const root = await tree({ gone: null, "other/nested/dist/output": "keep" });
        await symlink(join(root, "other", "nested"), join(root, "gone", "nested"), "junction");
        const outcome = await clearConflictResidue({ root, ignores: IGNORES, log: quiet, conflicts: [deletion("gone", ["gone/nested/dist"])] });
        expect(outcome).toEqual({ removed: [], standing: 1 });
        expect(await readFile(join(root, "other", "nested", "dist", "output"), "utf8")).toBe("keep");
    });

    it("leaves alone a conflict an older agent reported without a nature", async () => {
        const root = await tree({ "gone/node_modules/x.js": `1` });
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: quiet,
            conflicts: [{ path: `gone`, local: `created`, sandbox: `deleted` }],
        });
        expect(outcome.removed).toEqual([]);
        expect(outcome.standing).toBe(1);
    });

    it("refuses a path that would leave the synced folder", async () => {
        const root = await tree({ "pkg/node_modules/x.js": `1` });
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: quiet,
            conflicts: [
                { path: `../elsewhere`, local: `untracked`, sandbox: `deleted`, nature: `derived-leftover`, untracked: [`../elsewhere/dist`] },
            ],
        });
        expect(outcome.removed).toEqual([]);
        expect(outcome.standing).toBe(1);
    });
});

// What else of Mutagen's sits on this disk: the state files the move off its shared data directory carries rather than
// making a session again (mutagen-move.ts); the rest of the move is checked without a disk in mutagen.test.ts.
describe("carryState", () => {
    it("copies a session's file and its last agreed state, and nothing for a session with no file", async () => {
        const root = await mkdtemp(join(tmpdir(), "mutagen-carry-"));
        try {
            const from = join(root, "old");
            const to = join(root, "new");
            await mkdir(join(from, "sessions"), { recursive: true });
            await mkdir(join(from, "archives"), { recursive: true });
            await writeFile(join(from, "sessions", "sync_a"), "session");
            await writeFile(join(from, "archives", "sync_a"), "ancestor");
            await writeFile(join(from, "sessions", "sync_b"), "never synced");
            expect(await carryState(from, to, "sync_a")).toBe(true);
            expect(await readFile(join(to, "archives", "sync_a"), "utf8")).toBe("ancestor");
            expect(await carryState(from, to, "sync_b")).toBe(true);
            expect(existsSync(join(to, "archives", "sync_b"))).toBe(false);
            expect(await carryState(from, to, "sync_missing")).toBe(false);
            expect(existsSync(join(to, "sessions", "sync_missing"))).toBe(false);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});

// (2026-11-30) A repository deleted in the sandbox kept coming back. The git bridge keeps a clone in every repository
// folder on this device, file sync ignores `.git`, and so Mutagen held the whole deletion back as a conflict: every file
// stayed here, and the next session made from scratch copied them all into /work again. These hold the heal to the one
// way out it is given: the clone goes to the trash only while it is plainly the bridge's and holds nothing the sandbox
// did not have, and the synced files are left for Mutagen. Real git, on throwaway folders.

const SANDBOX = "sandbox-0738cd6b5027-intentic-dev";
const ALIAS = sshAlias(SANDBOX);
const silent = (): void => {};

const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    });

// A synced folder holding `site/` as the bridge leaves it: the repo's files, and a clone whose `sandbox` remote points at
// the sandbox's git dir and whose remote-tracking ref is where the sandbox's history last was.
const bridgedFolder = async (): Promise<{ readonly root: string; readonly site: string }> => {
    const root = await mkdtemp(join(tmpdir(), "deleted-repo-"));
    scratch = root;
    const site = join(root, "site");
    await mkdir(join(site, "_apps", "landing"), { recursive: true });
    await writeFile(join(site, "package.json"), `{"name":"site"}\n`);
    await writeFile(join(site, "_apps", "landing", "index.astro"), `<h1>hi</h1>\n`);
    git(site, "init", "-q", "-b", "main");
    git(site, "remote", "add", "sandbox", `${ALIAS}:/history/gits/site`);
    git(site, "add", "-A");
    git(site, "commit", "-qm", "chore: starter site");
    git(site, "update-ref", "refs/remotes/sandbox/main", "HEAD");
    git(site, "update-ref", "refs/intentic/bridged/main", "HEAD");
    return { root, site };
};

describe("retirableClone", () => {
    it("is true for a clone that holds only what it fetched from the sandbox", async () => {
        const { root } = await bridgedFolder();
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(true);
    });

    it("is false once the clone carries a commit made on this device", async () => {
        const { root, site } = await bridgedFolder();
        await writeFile(join(site, "mine.md"), "mine\n");
        git(site, "add", "mine.md");
        git(site, "commit", "-qm", "mine");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
    });

    it("is false for a stash, a tag on local work, or something staged", async () => {
        const { root, site } = await bridgedFolder();
        await writeFile(join(site, "package.json"), `{"name":"site","edited":true}\n`);
        git(site, "stash", "-q");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
        git(site, "stash", "drop", "-q");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(true);
        await writeFile(join(site, "tagged.md"), "kept by a tag\n");
        git(site, "add", "tagged.md");
        git(site, "commit", "-qm", "tagged");
        git(site, "tag", "mine");
        git(site, "reset", "-q", "--hard", "refs/remotes/sandbox/main");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
        git(site, "tag", "-d", "mine");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(true);
        await writeFile(join(site, "staged.md"), "half a commit\n");
        git(site, "add", "staged.md");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
    });

    it("is false for a clone the owner gave a remote of their own, or one pointing at another sandbox", async () => {
        const { root, site } = await bridgedFolder();
        git(site, "remote", "add", "origin", "https://example.com/site.git");
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
        git(site, "remote", "remove", "origin");
        expect(await retirableClone(realBridgeExec, sshAlias("sandbox-other-intentic-dev"), root, "site")).toBe(false);
    });

    it("is false where `.git` is a pointer into a git dir elsewhere", async () => {
        const { root, site } = await bridgedFolder();
        await rename(join(site, ".git"), join(root, "moved.git"));
        await writeFile(join(site, ".git"), `gitdir: ${join(root, "moved.git")}\n`);
        expect(await retirableClone(realBridgeExec, ALIAS, root, "site")).toBe(false);
    });

    it("refuses a repository id that could leave the folder", async () => {
        const { root } = await bridgedFolder();
        expect(await retirableClone(realBridgeExec, ALIAS, root, "../site")).toBe(false);
    });
});

describe("the heal, for a repository the sandbox deleted", () => {
    const pairing = (localDir: string, extra: Partial<Pairing> = {}): Pairing => ({
        sandboxUrl: "https://sandbox-0738cd6b5027.intentic.dev",
        sandboxId: SANDBOX,
        mode: "sync",
        localDir,
        ...extra,
    });

    // Moves into a trash beside the folder, as the agent's own trash would, and records the name it was given.
    const trashBeside = (root: string) => {
        const names: string[] = [];
        const trash = async (path: string, name: string): Promise<string> => {
            names.push(name);
            const destination = join(root, "..", `${basename(root)}-trash-${name}`);
            await rename(path, destination);
            return destination;
        };
        return { names, trash };
    };

    // The conflict as Mutagen 0.18.1 reported it on the owner's PC: the device holds `site/.git` (untracked), the
    // sandbox deleted `site`. The row calls the repository a creation (mutagen.ts changeKind), so it reads as two copies.
    const siteConflict = (untracked: readonly string[] = ["site/.git"]): HealConflict => ({
        path: "site",
        local: "created",
        sandbox: "deleted",
        nature: "both-edited",
        untracked,
    });

    it("moves the clone and the build output out of the deletion's way, and leaves the synced files to Mutagen", async () => {
        const { root, site } = await bridgedFolder();
        await mkdir(join(site, "_apps", "landing", "node_modules", "astro"), { recursive: true });
        await writeFile(join(site, "_apps", "landing", "node_modules", "astro", "index.js"), "1\n");
        const { names, trash } = trashBeside(root);
        const said: string[] = [];
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: (line) => said.push(line),
            conflicts: [siteConflict(["site/.git", "site/_apps/landing/node_modules"])],
            clones: bridgeClones(pairing(root), { trash }),
        });
        expect(outcome).toEqual({ removed: ["site/.git", "site/_apps/landing/node_modules"], standing: 0 });
        expect(existsSync(join(site, ".git"))).toBe(false);
        expect(existsSync(join(site, "_apps", "landing", "node_modules"))).toBe(false);
        // Mutagen's to delete, only as it still finds them unmodified.
        expect(existsSync(join(site, "package.json"))).toBe(true);
        expect(names).toEqual([`${basename(root)}-site.git`]);
        expect(said.join("\n")).toContain("site: the sandbox deleted it");
    });

    it("moves nothing when the clone holds work of this device's, and leaves the conflict standing", async () => {
        const { root, site } = await bridgedFolder();
        await writeFile(join(site, "mine.md"), "mine\n");
        git(site, "add", "mine.md");
        git(site, "commit", "-qm", "mine");
        await mkdir(join(site, "node_modules"), { recursive: true });
        const { names, trash } = trashBeside(root);
        const outcome = await clearConflictResidue({
            root,
            ignores: IGNORES,
            log: silent,
            conflicts: [siteConflict(["site/.git", "site/node_modules"])],
            clones: bridgeClones(pairing(root), { trash }),
        });
        expect(outcome).toEqual({ removed: [], standing: 1 });
        expect(names).toEqual([]);
        expect(existsSync(join(site, ".git"))).toBe(true);
        expect(existsSync(join(site, "node_modules"))).toBe(true);
    });

    it("leaves it standing when something private or unknown sits beside the clone", async () => {
        const { root, site } = await bridgedFolder();
        await writeFile(join(site, ".env.local"), "API_KEY=secret\n");
        const { names, trash } = trashBeside(root);
        for (const untracked of [
            ["site/.git", "site/.env.local"],
            ["site/.git", "site/.git/hooks"],
            ["elsewhere/.git"],
        ]) {
            const outcome = await clearConflictResidue({ root, ignores: IGNORES, log: silent, conflicts: [siteConflict(untracked)], clones: bridgeClones(pairing(root), { trash }) });
            expect(outcome).toEqual({ removed: [], standing: 1 });
        }
        expect(names).toEqual([]);
        expect(existsSync(join(site, ".git"))).toBe(true);
    });

    it("leaves it standing when the sandbox did not delete the folder, or a real change sits among the device's", async () => {
        const { root } = await bridgedFolder();
        const { names, trash } = trashBeside(root);
        const kept = [
            { ...siteConflict(), sandbox: "modified" as const },
            // `untracked` is absent whenever one of the device's changes is real (mutagen.ts untrackedOf).
            { path: "site", local: "modified" as const, sandbox: "deleted" as const, nature: "both-edited" as const },
        ];
        const outcome = await clearConflictResidue({ root, ignores: IGNORES, log: silent, conflicts: kept, clones: bridgeClones(pairing(root), { trash }) });
        expect(outcome).toEqual({ removed: [], standing: 2 });
        expect(names).toEqual([]);
    });

    it("never touches a project folder's repository, which is the owner's own", async () => {
        const { root } = await bridgedFolder();
        expect(bridgeClones(pairing(root, { project: true }))).toBeUndefined();
        expect(bridgeClones(pairing(root, { mode: "mirror" }))).toBeUndefined();
        const outcome = await clearConflictResidue({ root, ignores: IGNORES, log: silent, conflicts: [siteConflict()], clones: undefined });
        expect(outcome).toEqual({ removed: [], standing: 1 });
        expect(await readdir(join(root, "site"))).toContain(".git");
    });
});
