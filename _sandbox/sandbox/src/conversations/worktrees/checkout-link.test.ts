import { assertLinked, UnlinkedCheckoutError } from "./checkout-link.js";

test("a checkout that could not be re-linked stops with the plain reason, naming the repo, and a linked one carries on", async () => {
    const worktrees = { relink: async () => ["tabularium"] };
    await expect(assertLinked(worktrees, "c1", [{ repo: "root" }, { repo: "tabularium" }])).rejects.toThrow(UnlinkedCheckoutError);
    await expect(assertLinked(worktrees, "c1", [{ repo: "tabularium" }])).rejects.toThrow(
        "This agent's copy of tabularium lost its link to your workspace, and it could not be reconnected by itself",
    );
    await expect(assertLinked({ relink: async () => [] }, "c1", [{ repo: "root" }])).resolves.toBeUndefined();
});

