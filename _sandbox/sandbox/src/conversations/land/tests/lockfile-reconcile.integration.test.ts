import type { GitRunner } from "@intentic/base/git";
import { type InstallRunner, reconcileLockfile } from "../lockfile-reconcile.js";
import { tempDir, write } from "./land-workspace.testing.js";

// A fake checkout: the paths its delta changed between the two commits it is asked about, and whether a lockfile exists
// on disk. Anything but that one diff is refused: the check reads no working tree.
const reconcile = async (changed: readonly string[], lockfile = true, install: InstallRunner = async () => {}) => {
    const dir = await tempDir();
    if (lockfile) {
        await write(dir, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
    }
    const git: GitRunner = async (_dir, args) => {
        if (args[0] === "diff" && args.slice(-2).join(" ") === "from tip") {
            return { stdout: changed.map((path) => `${path}\0`).join(""), stderr: "" };
        }
        throw new Error(`unexpected git ${args.join(" ")}`);
    };
    return reconcileLockfile(dir, "from", "tip", git, install);
};

test.each([
    { says: "a package manifest without the lockfile", changed: ["src/a.ts", "_tools/x/package.json"], outcome: "regenerated" },
    { says: "the workspace manifest without the lockfile", changed: ["pnpm-workspace.yaml"], outcome: "regenerated" },
    { says: "the lockfile too, the agent having run the install itself", changed: ["package.json", "pnpm-lock.yaml"], outcome: "current" },
    { says: "no manifest", changed: ["src/a.ts"], outcome: "current" },
    { says: "a manifest in a tree with no pnpm lockfile", changed: ["package.json"], lockfile: false, outcome: "current" },
])("a delta that changes $says leaves the lockfile $outcome", async ({ changed, lockfile, outcome }) => {
    expect(await reconcile(changed, lockfile)).toEqual({ outcome });
});

test("a resolution that fails says why instead of failing the land", async () => {
    const install = async (): Promise<void> => {
        throw new Error("ERR_PNPM_NO_MATCHING_VERSION");
    };
    expect(await reconcile(["package.json"], true, install)).toEqual({ outcome: "failed", reason: "ERR_PNPM_NO_MATCHING_VERSION" });
});
