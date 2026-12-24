import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../disk-tree.testing.js";
import { workspaceArrivedEmpty } from "./arrived-empty.js";

// Tells the daemon's own furniture, which it may add to, from somebody's work, which it leaves alone.
test.each([
    [{ [`${STATE_DIR}/config/`]: "", ".claude/": "", "refs/": "" }, true],
    [{ "my-project/": "" }, false],
    [{ "AGENTS.md": "# how I work\n" }, false],
])("a workspace holding %p arrived empty: %p", async (entries, empty) => {
    expect(workspaceArrivedEmpty(await diskTree(entries as Record<string, string>))).toBe(empty);
});

test("a root that cannot be listed is no workspace to fill", async () => {
    expect(workspaceArrivedEmpty(join(await diskTree({}), "absent"))).toBe(false);
});
