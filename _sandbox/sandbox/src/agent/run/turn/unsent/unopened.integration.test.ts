import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isolatedAgent } from "../../../../conversations/registry/agents-store.testing.js";
import { gitOut, realCheckout } from "../../../../harness/route-fakes.testing.js";
import { untouchedCheckout } from "./unopened.js";

// A checkout goes with a called-back first turn only when nobody has put anything in it. Integration suite: real git.

const roots: string[] = [];
afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const composed = async (id: string) => {
    const { root, work, worktree, worktrees: agentWorktrees } = await realCheckout(id);
    roots.push(root);
    const entry = { ...isolatedAgent([{ repo: "root", base: await gitOut(work, "rev-parse", "HEAD") }]), id };
    return { worktree, agentWorktrees, entry };
};

test("a checkout as composing left it is untouched; a file, a commit or no checkout to read says otherwise", async () => {
    const { worktree, agentWorktrees, entry } = await composed("conv-clean");
    expect(await untouchedCheckout({ agentWorktrees }, entry)).toBe(true);

    await writeFile(join(worktree, "notes.md"), "mine\n");
    expect(await untouchedCheckout({ agentWorktrees }, entry)).toBe(false);

    await gitOut(worktree, "add", "-A");
    await gitOut(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "mine");
    expect(await untouchedCheckout({ agentWorktrees }, entry)).toBe(false);

    await rm(worktree, { recursive: true, force: true });
    expect(await untouchedCheckout({ agentWorktrees }, entry)).toBe(false);
});

test("a conversation that never composed one has nothing in it", async () => {
    const { agentWorktrees } = await composed("conv-none");
    expect(await untouchedCheckout({ agentWorktrees }, { ...isolatedAgent([]), id: "conv-none" })).toBe(true);
});
