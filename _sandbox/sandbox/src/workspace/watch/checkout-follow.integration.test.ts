import { rm } from "node:fs/promises";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { diskTree } from "../disk-tree.testing.js";
import { createCheckoutFollow } from "./checkout-follow.js";

// The platform's own watch under the follow registry, on real directories.
test("a write into a followed folder is told, one beneath it is not, and a folder removed lets its watch go", async () => {
    const root = await diskTree({ "docs/deep/": "", "gone/": "" });
    const follow = createCheckoutFollow({ debounceMs: 20 });
    const told: string[] = [];
    follow.subscribe((agent, paths) => told.push(...paths.map((path) => `${agent}:${path}`)));
    try {
        follow.follow("c-1", root, ["docs", "gone"]);
        await diskTree({ "docs/deep/hidden.md": "nested", "docs/report.md": "# draft" }, root);
        await waitFor(() => expect(told).toContain("c-1:docs/report.md"), { timeout: 10_000 });
        expect(told).not.toContain("c-1:docs/deep/hidden.md");
        expect(follow.watched()).toBe(2);
        await rm(join(root, "gone"), { recursive: true });
        await waitFor(() => expect(follow.watched()).toBe(1), { timeout: 10_000 });
    } finally {
        follow.close();
    }
});
