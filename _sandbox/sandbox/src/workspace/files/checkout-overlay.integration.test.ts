import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { findFiles } from "@intentic/text-search";
import { ensureRootRepo } from "../../git/remote/root-repo.js";
import { createLogger } from "../../logger.js";
import { createPerfTracker } from "../../system/resources/perf.js";
import { isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { noIsolation } from "../../conversations/worktrees/isolation.testing.js";
import { agentRepoChanges } from "../../conversations/land/agent-changes.js";
import { createAgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import { diskTree } from "../disk-tree.testing.js";
import { workspacePaths } from "../workspace.js";
import { createCheckoutOverlays, NO_OVERLAY, overlaidView, searchIn, overlayOf } from "./checkout-overlay.js";
import { resolveReference } from "./resolve-reference.js";

// A conversation's references against real git and the real file search: the search lists the shared tree alone, so
// only the conversation's own change list can say what its checkout created or renamed. No stub stands in for either.

const git = (cwd: string, ...args: string[]): Promise<unknown> =>
    promisify(execFile)("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

test("a mention resolves to what the conversation's own checkout created, renamed and deleted, then to the artifacts folder", async () => {
    const base = await mkdtemp(join(tmpdir(), "intentic-refs-"));
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await diskTree({ "_hosts/installer/config.toml": "config\n", "src/app.ts": "app\n", "a/lib/util.ts": "a\n", "b/deep/lib/util.ts": "b\n" }, work);
    await ensureRootRepo(workspace, historyRoot);
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "baseline");
    const worktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf: createPerfTracker(logger),
    });
    const { cwd, repos } = await worktrees.ensure("c1", []);
    await git(cwd, "mv", "_hosts/installer/config.toml", "_hosts/installer/bib-config.toml");
    await git(cwd, "rm", "-q", "a/lib/util.ts");
    await git(cwd, "commit", "-q", "-m", "rename and drop");
    await diskTree({ "_hosts/disk/new-layout.sh": "x\n" }, cwd);
    await diskTree({ [`${ARTIFACTS_DIR}plan/ic/windows-real.md`]: "x\n" }, work);

    const overlays = createCheckoutOverlays({ changesOf: (entry, composed) => agentRepoChanges(worktrees, entry, composed, "cumulative"), logger });
    const listed = (folder: string, ignored: boolean) =>
        searchIn(folder, async (root, query) => (await findFiles({ root, query, limit: 10, ignored })).groups.map((group) => group.path));
    const artifacts = join(work, ARTIFACTS_DIR);
    const resolve = async (reference: string) =>
        resolveReference(
            reference,
            work,
            await overlaidView({ checkout: cwd, shared: work, overlay: await overlays.of(isolatedAgent(repos)), matching: listed(work, false) }),
            await overlaidView({ checkout: artifacts, shared: artifacts, overlay: NO_OVERLAY, matching: listed(artifacts, true) }),
        );
    // Created: the shared tree's listing never holds it.
    expect(await resolve("disk/new-layout.sh")).toEqual({ path: "_hosts/disk/new-layout.sh" });
    // Created and renamed in one turn: git never saw the first name, so it is only offered.
    expect(await resolve("disk/layout.sh")).toEqual({ nearby: ["_hosts/disk/new-layout.sh"] });
    // Renamed: not the stale copy the shared tree still holds.
    const moved = { path: "_hosts/installer/bib-config.toml", renamedFrom: "_hosts/installer/config.toml" };
    expect([await resolve("_hosts/installer/config.toml"), await resolve("installer/config.toml")]).toEqual([moved, moved]);
    // Deleted: no candidate for a shorter mention, though the shared tree still has it.
    expect(await resolve("lib/util.ts")).toEqual({ path: "b/deep/lib/util.ts" });
    expect(await resolve("src/app.ts")).toEqual({ path: "src/app.ts" });
    expect(await resolve("plan/ic/")).toEqual({ path: `${ARTIFACTS_DIR}plan/ic`, folder: true });
    expect(await resolve("plan/windows-real.md")).toEqual({ nearby: [`${ARTIFACTS_DIR}plan/ic/windows-real.md`] });
});

describe("overlaidView", () => {
    test("adds and strikes each repo's own rows, and reads existence from the checkout first, the shared tree after it", async () => {
        const checkout = await diskTree({ "app/src/new.ts": "x", "app/src/back.ts": "x" });
        const shared = await diskTree({ "app/src/kept.ts": "x", "app/src/old.ts": "x" });
        const overlay = overlayOf([
            {
                repo: "app",
                changes: [
                    { path: "src/gone.ts", status: "deleted" },
                    { path: "src/new.ts", status: "renamed", from: "src/old.ts" },
                    { path: "src/later.ts", status: "renamed", from: "src/back.ts" },
                ],
            },
            { repo: "root", changes: [{ path: "notes.md", status: "added" }] },
        ]);
        const view = await overlaidView({ checkout, shared, overlay, matching: async () => ["app/src/gone.ts", "app/src/old.ts", "app/src/kept.ts"] });
        expect((await view.inFolder("src", 10)).toSorted()).toEqual(["app/src/kept.ts", "app/src/later.ts", "app/src/new.ts"]);
        expect(await view.endingWith("notes.md", 10)).toContain("notes.md");
        // A rename whose old name the checkout holds again is dropped: that is a file of its own.
        expect([...view.renamed]).toEqual([["app/src/old.ts", "app/src/new.ts"]]);
        expect([await view.holds("app/src/new.ts"), await view.holds("app/src"), await view.holds("app/src/kept.ts")]).toEqual(["file", "folder", "file"]);
    });

    test("searches a literal name, so brackets in a file name are not read as a pattern", async () => {
        const globs: string[] = [];
        const matching = async (glob: string): Promise<string[]> => {
            globs.push(glob);
            return [];
        };
        const view = await overlaidView({ checkout: "/nonexistent", shared: "/nonexistent", overlay: NO_OVERLAY, matching });
        await view.endingWith("pages/[id].vue", 10);
        expect(globs).toEqual(["**/pages/\\[id\\].vue"]);
    });
});
