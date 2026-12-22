import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import { lockfileBehind, reconcileLockfile } from "../lockfile-reconcile.js";

// A fake checkout: the paths its delta changed between the two commits it is asked about, and whether a lockfile exists
// on disk. Anything but that one diff is refused: the check reads no working tree.
const dirs: string[] = [];
const tree = async (options: { readonly lockfile: boolean; readonly changed?: readonly string[] }) => {
    const dir = await mkdtemp(join(tmpdir(), "lockfile-reconcile-"));
    dirs.push(dir);
    if (options.lockfile) {
        await writeFile(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    }
    const git: GitRunner = async (_dir, args) => {
        if (args[0] === "diff" && args.slice(-2).join(" ") === "from tip") {
            return { stdout: (options.changed ?? []).map((path) => `${path}\0`).join(""), stderr: "" };
        }
        throw new Error(`unexpected git ${args.join(" ")}`);
    };
    return { dir, git };
};
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("the lockfile leaves the worktree with the manifest it records", () => {
    test.each(["_tools/x/package.json", "pnpm-workspace.yaml"])("a delta that changes %s with the lockfile untouched is behind", async (manifest) => {
        const { dir, git } = await tree({ lockfile: true, changed: ["src/a.ts", manifest] });
        expect(await lockfileBehind(dir, "from", "tip", git)).toBe(true);
    });

    test("a delta that carries the lockfile too is current: the agent ran the install itself", async () => {
        const { dir, git } = await tree({ lockfile: true, changed: ["package.json", "pnpm-lock.yaml"] });
        expect(await lockfileBehind(dir, "from", "tip", git)).toBe(false);
    });

    test("a delta with no manifest in it, and a tree with no pnpm lockfile, have nothing to reconcile", async () => {
        const source = await tree({ lockfile: true, changed: ["src/a.ts"] });
        expect(await lockfileBehind(source.dir, "from", "tip", source.git)).toBe(false);
        const npm = await tree({ lockfile: false, changed: ["package.json"] });
        expect(await lockfileBehind(npm.dir, "from", "tip", npm.git)).toBe(false);
    });

    test("a checkout that stands on the commit it is measured from is asked nothing", async () => {
        const asked = jest.fn<GitRunner>();
        const { dir } = await tree({ lockfile: true });
        expect(await lockfileBehind(dir, "tip", "tip", asked)).toBe(false);
        expect(asked).not.toHaveBeenCalled();
    });

    test("reconcile runs the resolution in the worktree exactly when it is behind, and a failed one leaves the tree alone", async () => {
        const behind = await tree({ lockfile: true, changed: ["package.json"] });
        const install = jest.fn(async () => undefined);
        expect(await reconcileLockfile(behind.dir, "from", "tip", behind.git, install)).toEqual({ outcome: "regenerated" });
        expect(install).toHaveBeenCalledWith(behind.dir);

        const current = await tree({ lockfile: true, changed: ["src/a.ts"] });
        const untouched = jest.fn(async () => undefined);
        expect(await reconcileLockfile(current.dir, "from", "tip", current.git, untouched)).toEqual({ outcome: "current" });
        expect(untouched).toHaveBeenCalledTimes(0);

        const failing = jest.fn(async () => {
            throw new Error("ERR_PNPM_NO_MATCHING_VERSION");
        });
        expect(await reconcileLockfile(behind.dir, "from", "tip", behind.git, failing)).toEqual({
            outcome: "failed",
            reason: "ERR_PNPM_NO_MATCHING_VERSION",
        });
    });
});
