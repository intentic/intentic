// A remainder that refuses only because the last land left the tree lands as the whole branch (patch/whole-branch.ts); work
// taken out on purpose stays out when the new work lands without it, and a real clash still refuses.
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landAgent } from "../land.js";
import { outstandingConflicts } from "../patch/outstanding-conflicts.js";
import { commitFiles, headOf, landConversation, lines, read, sh, write } from "./land-workspace.testing.js";

const BASELINE = lines();
const LATER = lines({ 1: "GLASS" });

// The first turn's land, then the owner discarding it from the main tree: the land's books still say landed.
const landedThenDiscarded = async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "GLASS", 3: "STREAK" }) });
    const first = await landAgent(worktrees, entry);
    expect(first.landed).toBe(true);
    await sh(work, "checkout", "--", "app.ts");
    return { work, worktrees, cwd, discarded: isolatedAgent(first.repos) };
};

test("a later turn re-touching discarded landed work measures ready, and lands the whole branch instead of refusing for good", async () => {
    const { work, worktrees, cwd, discarded } = await landedThenDiscarded();
    // The next turn edits the very lines the discarded land put there: its remainder cannot apply to the baseline.
    await write(cwd, { "app.ts": LATER });

    const measured = await landAgent(worktrees, discarded, "measure");
    expect({ landed: measured.landed, held: measured.held, conflicts: measured.conflicts }).toEqual({ landed: false, held: true, conflicts: undefined });
    expect(await outstandingConflicts(worktrees, discarded)).toEqual([]);

    const result = await landAgent(worktrees, discarded);
    expect({ landed: result.landed, changed: result.changed, conflicts: result.conflicts }).toEqual({ landed: true, changed: true, conflicts: undefined });
    expect(result.wholeBranch).toEqual([{ repo: "root", from: await headOf(work) }]);
    expect(result.repos.map(({ landedTip }) => landedTip)).toEqual([await headOf(cwd)]);
    expect(await read(work, "app.ts")).toBe(LATER);
});

test("discarded landed work stays out when the next turn's work lands without it", async () => {
    const { work, worktrees, cwd, discarded } = await landedThenDiscarded();
    await write(cwd, { "other.ts": "unrelated\n" });
    const result = await landAgent(worktrees, discarded);
    expect({ landed: result.landed, wholeBranch: result.wholeBranch }).toEqual({ landed: true, wholeBranch: undefined });
    expect(await read(work, "other.ts")).toBe("unrelated\n");
    expect(await read(work, "app.ts")).toBe(BASELINE);
});

test("a real clash under discarded landed work still refuses, the whole branch included", async () => {
    const { work, worktrees, cwd, discarded } = await landedThenDiscarded();
    // The main line commits its own edit to the same lines; neither the remainder nor the whole branch can go in.
    const main = lines({ 1: "MAIN" });
    await commitFiles(work, { "app.ts": main });
    await write(cwd, { "app.ts": LATER });
    const result = await landAgent(worktrees, discarded);
    expect(result.landed).toBe(false);
    expect(result.conflicts).toEqual([{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0, mainBranch: "main" }]);
    expect(await read(work, "app.ts")).toBe(main);
    expect(await outstandingConflicts(worktrees, discarded)).toEqual(result.conflicts ?? []);
});
