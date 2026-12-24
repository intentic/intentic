import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { waitFor } from "@intentic/testing/bun";
import { diskTree } from "../disk-tree.testing.js";
import { createWorkspaceWatch } from "./workspace-watch.js";

// The rules as the native watcher applies them, over a real tree; batching is workspace-watch.test.ts's.

test("the watcher tells of a write under every folder but those its rules skip, each only where the rule says", async () => {
    const visible = ["a.txt", "app/.claude/settings.json", "myrepo/refs/notes.md", `${STATE_DIR}/config/capabilities.json`];
    const skipped = [
        "app/node_modules/dep/index.js",
        "app/.claude/worktrees/fix/main.ts",
        "refs/vendored/clone.js",
        `${STATE_DIR}/records/sessions/claude/session.jsonl`,
        `${STATE_DIR}/local/browser/reddit/Cookies`,
    ];
    const written = Object.fromEntries([...skipped, ...visible].map((path) => [path, "x"]));
    const volume = await diskTree(Object.fromEntries(Object.keys(written).filter((path) => path.includes("/")).map((path) => [`${path.slice(0, path.lastIndexOf("/"))}/`, ""])));
    // As on Fly: /work is a symlink onto the mounted volume, and the native watcher refuses a symlink as its root.
    const root = join(await diskTree({}), "work");
    await symlink(volume, root, "dir");
    const watch = createWorkspaceWatch(root);
    const told: string[] = [];
    watch.subscribe((paths) => told.push(...paths));
    try {
        await watch.ready;
        await diskTree(written, root);
        await waitFor(() => expect(told).toEqual(expect.arrayContaining(visible)), { timeout: 10_000 });
        expect(told.filter((path) => skipped.some((skip) => skip === path))).toEqual([]);
    } finally {
        await watch.close();
    }
});
