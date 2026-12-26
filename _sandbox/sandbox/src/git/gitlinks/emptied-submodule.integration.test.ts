import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { EMPTY_TREE } from "../../workspace/layout/git-layout.js";
import { identity } from "../git.js";
import { newRepo, sh, tempDir } from "../git.testing.js";
import { restoreEmptiedTree } from "./emptied-submodule.js";

// Pins which emptied branch gets its files back: only one whose tip is the daemon's own commit of an empty checkout, over
// a commit that held files, and past the last land.

// A repository of one file, and `agent/c1` at an empty commit over it that `signer` made.
const emptied = async (subject: string, signer: { readonly name: string; readonly email: string } = AGENT_GIT_AUTHOR): Promise<{ dir: string; since: string; tip: string }> => {
    const dir = await newRepo(join(await tempDir(), "repo"));
    const since = await sh(dir, "rev-parse", "main");
    const tip = (await defaultGit(dir, [...identity(signer), "commit-tree", EMPTY_TREE, "-p", since, "-m", subject])).stdout.trim();
    await sh(dir, "update-ref", "refs/agent/c1", tip);
    return { dir, since, tip };
};

test("puts the files back in one commit on top, once", async () => {
    const { dir, since, tip } = await emptied("Agent: fix the parser");

    expect(await restoreEmptiedTree(dir, "agent/c1", since)).toBe(true);

    expect(await sh(dir, "rev-parse", "refs/agent/c1^")).toBe(tip);
    expect(await sh(dir, "diff", "--name-only", since, "refs/agent/c1")).toBe("");
    expect(await restoreEmptiedTree(dir, "agent/c1", since)).toBe(false);
});

test("leaves a commit the conversation made itself, one already landed, and a branch that is gone", async () => {
    const own = await emptied("chore: remove everything");
    expect(await restoreEmptiedTree(own.dir, "agent/c1", own.since)).toBe(false);
    const someone = await emptied("Agent: fix the parser", { name: "t", email: "t@t" });
    expect(await restoreEmptiedTree(someone.dir, "agent/c1", someone.since)).toBe(false);
    const landed = await emptied("Agent: fix the parser");
    expect(await restoreEmptiedTree(landed.dir, "agent/c1", landed.tip)).toBe(false);
    expect(await sh(landed.dir, "rev-parse", "refs/agent/c1")).toBe(landed.tip);
    expect(await restoreEmptiedTree(landed.dir, "agent/gone", landed.since)).toBe(false);
});
