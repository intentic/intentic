import { observeGitCommands } from "@intentic/base/git";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { agentRepoReview, presentInMain } from "../agent-changes.js";
import { landAgent } from "../land.js";
import { commitsCarrying, historySpanStart } from "../landed-history.js";
import { commitAll, commitFiles, type Files, headOf, landConversation, lines, sh, write } from "./land-workspace.testing.js";

// Against real git: every fact this module reads lives in a commit graph, not a stub that would only agree with itself.

const EDITED = lines({ 1: "EDITED" });

// One conversation whose edits are landed in the main tree, nothing committed there yet.
const landed = async (edits: Files): Promise<{ work: string; worktrees: AgentWorktrees; entry: IsolatedAgent }> => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), "other.ts": lines() });
    await write(cwd, edits);
    return { work, worktrees, entry: isolatedAgent((await landAgent(worktrees, entry)).repos) };
};

// Same reading agentRepoReview -> presentInMain, not hand-picked paths: 'absorbed' is exactly the input this module's
// soundness rests on.
const placed = async ({ work, worktrees, entry }: Awaited<ReturnType<typeof landed>>): Promise<{ subject: string; paths: string[] }[]> => {
    const composed = entry.placement.repos[0]!;
    const paths = (await agentRepoReview(worktrees, entry, composed)).changes.map((change) => change.path);
    const { absorbed } = await presentInMain(worktrees, entry, composed, paths);
    const head = await headOf(work);
    const from = await historySpanStart(work, composed.landedHead!, head);
    const carried = await commitsCarrying(work, from!, head, paths.filter((path) => absorbed.has(path)));
    return carried.map(({ subject, paths: held }) => ({ subject, paths: [...held].sort() }));
};

test("work committed in two sittings comes back as two commits, each holding only its own files, a new one included", async () => {
    const landing = await landed({ "app.ts": EDITED, "other.ts": lines({ 2: "EDITED" }), "added.ts": "new file\n" });
    await sh(landing.work, "add", "--", "app.ts", "added.ts");
    await sh(landing.work, "commit", "-q", "-m", "first: app");
    await commitAll(landing.work, "second: other");

    expect(await placed(landing)).toEqual([
        { subject: "second: other", paths: ["other.ts"] },
        { subject: "first: app", paths: ["added.ts", "app.ts"] },
    ]);
});

test("a file history touched again is attributed to the newest commit that left the agent's content", async () => {
    const landing = await landed({ "app.ts": EDITED });
    await commitAll(landing.work, "take it");
    // Away and back: three commits name this file, but only the last leaves content worth reading.
    await commitFiles(landing.work, { "app.ts": `${EDITED}scratch\n` }, "an unrelated edit on top");
    await commitFiles(landing.work, { "app.ts": EDITED }, "put it back");

    expect(await placed(landing)).toEqual([{ subject: "put it back", paths: ["app.ts"] }]);
});

test("asked again as main moves on, only what main gained is walked, and a file it touched again changes carrier", async () => {
    const landing = await landed({ "app.ts": EDITED, "other.ts": lines({ 2: "EDITED" }) });
    const taken = await commitAll(landing.work, "take both");
    expect(await placed(landing)).toEqual([{ subject: "take both", paths: ["app.ts", "other.ts"] }]);

    await commitFiles(landing.work, { "app.ts": `${EDITED}scratch\n` }, "an unrelated edit on top");
    const back = await commitFiles(landing.work, { "app.ts": EDITED }, "put it back");
    const spans: string[] = [];
    observeGitCommands(({ args }) => void (args.includes("log") && spans.push(args.find((arg) => arg.includes("..")) ?? "")));
    const moved = [
        { subject: "put it back", paths: ["app.ts"] },
        { subject: "take both", paths: ["other.ts"] },
    ];
    expect(await placed(landing)).toEqual(moved);
    expect(await placed(landing)).toEqual(moved);
    expect(spans).toEqual([`${taken}..${back}`]);

    // Main reset behind the last walk: what it found is of a line that is gone.
    await sh(landing.work, "reset", "-q", "--hard", taken);
    expect(await placed(landing)).toEqual([{ subject: "take both", paths: ["app.ts", "other.ts"] }]);
});

test("a landing absorbed through a merge is found at the merge, not lost with it", async () => {
    const landing = await landed({ "app.ts": EDITED });
    // `git log` shows no diff for a merge by default; without --diff-merges=first-parent this lands unattributable.
    const main = await sh(landing.work, "rev-parse", "--abbrev-ref", "HEAD");
    await sh(landing.work, "checkout", "-q", "-b", "user-side");
    await commitAll(landing.work, "user takes it on a side branch");
    await sh(landing.work, "checkout", "-q", main);
    await sh(landing.work, "merge", "-q", "--no-ff", "user-side", "-m", "merge the side branch");

    expect((await placed(landing))[0]).toEqual({ subject: "merge the side branch", paths: ["app.ts"] });
});

test("a main line rewritten under the landing falls back to the newest commit both still agree on", async () => {
    const { work } = await landed({});
    const shared = await headOf(work);
    const landedHead = await commitFiles(work, { "notes.md": "the user's own\n" });
    const taken = await commitFiles(work, { "app.ts": EDITED });
    expect(await historySpanStart(work, landedHead, taken)).toBe(landedHead);

    // An amend/rebase/reset makes the recorded head unreachable; the merge-base is the tightest span still ours.
    await sh(work, "reset", "-q", "--hard", shared);
    expect(await historySpanStart(work, landedHead, await commitFiles(work, { "unrelated.ts": "rewritten\n" }))).toBe(shared);
});
