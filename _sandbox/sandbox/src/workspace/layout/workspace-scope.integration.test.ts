import { join } from "node:path";
import { ORPCError } from "@orpc/server";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { diskTree } from "../disk-tree.testing.js";
import { scopedTarget, type WorkspaceScopeDeps, workspaceRootFor } from "./workspace-scope.js";

// Whose copy of the workspace a read means, and the failures that resolution can produce. On disk, not mocked: whether
// the checkout exists is the question being answered.

const setup = async (shared: Parameters<typeof diskTree>[0] = {}, own: Parameters<typeof diskTree>[0] = {}) => {
    const base = await diskTree({ "worktrees/isolated/": "" });
    const main = await diskTree(shared, join(base, "work"));
    const checkout = await diskTree(own, join(base, "worktrees", "isolated"));
    const entries = new Map<string, PersistedAgent>([
        ["isolated", isolatedAgent([], { id: "isolated" })],
        ["shared-mode", conversationEntry({ id: "shared-mode" })],
        ["archived", isolatedAgent([], { id: "archived" })],
    ]);
    const deps: WorkspaceScopeDeps = {
        main,
        entry: (id) => entries.get(id),
        worktreeDir: (id) => join(base, "worktrees", id),
        // No branch is read in these: a branch view is branch-scope.integration.test.ts's, on a real repository.
        branches: { refresh: () => Promise.reject(new Error("no branch is read here")), viewRoot: () => "", checkoutDir: () => "" },
    };
    return { main, checkout, deps };
};

const codeOf = async (run: Promise<unknown>): Promise<string> =>
    run.then(
        () => "did-not-throw",
        (error: unknown) => (error instanceof ORPCError ? String(error.code) : "not-an-orpc-error"),
    );

test("a read means the conversation's own checkout, or the shared tree when it names none or works in it", async () => {
    const { main, checkout, deps } = await setup({ "README.md": "x" });
    expect([await workspaceRootFor(deps, {}), await workspaceRootFor(deps, { agent: "shared-mode" }), await workspaceRootFor(deps, { agent: "isolated" })]).toEqual([main, main, checkout]);
    // Archiving drops the checkout but keeps the branch; a stale link must read as "cleaned up", not "no such file".
    expect(await codeOf(workspaceRootFor(deps, { agent: "archived" }))).toBe("PRECONDITION_FAILED");
    expect(await codeOf(workspaceRootFor(deps, { agent: "nobody" }))).toBe("NOT_FOUND");
    expect(await codeOf(workspaceRootFor(deps, { agent: "../../etc" }))).toBe("BAD_REQUEST");
});

test("a conversation's path is its own version, else the shared tree's, saying which, and may not exist yet", async () => {
    const { main, checkout, deps } = await setup({ "README.md": "shared", "only-here.md": "shared only" }, { "README.md": "edited by the agent" });
    expect(await scopedTarget(deps, { agent: "isolated" }, "README.md")).toMatchObject({ target: join(checkout, "README.md"), shared: false });
    expect(await scopedTarget(deps, { agent: "isolated" }, "only-here.md")).toMatchObject({ target: join(main, "only-here.md"), shared: true });
    expect((await scopedTarget(deps, {}, "new/nested/file.ts")).target).toBe(join(main, "new/nested/file.ts"));
});

// A symlink escapes with no `../` in the path; lexically the target looks contained though its bytes are elsewhere.
test("nothing outside the workspace or inside its control plane is reachable, through a checkout or a link", async () => {
    const elsewhere = await diskTree({ "token.json": "secret" });
    const { main, deps } = await setup({
        escape: { link: elsewhere },
        "direct.json": { link: join(elsewhere, "token.json") },
        "real/a.ts": "x",
        linked: { link: "real" },
    });
    expect(await codeOf(scopedTarget(deps, { agent: "isolated" }, "../../etc/passwd"))).toBe("BAD_REQUEST");
    expect(await codeOf(scopedTarget(deps, { agent: "isolated" }, ".intentic/identity/owner.json"))).toBe("NOT_FOUND");
    expect(await codeOf(scopedTarget(deps, {}, "escape/token.json"))).toBe("BAD_REQUEST");
    expect(await codeOf(scopedTarget(deps, {}, "direct.json"))).toBe("BAD_REQUEST");
    // A link that stays inside is served.
    expect((await scopedTarget(deps, {}, "linked/a.ts")).target).toBe(join(main, "linked/a.ts"));
});
