import { rm } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner, observeGitCommands } from "@intentic/base/git";
import { STATE_DIR } from "@intentic/constants";
import { discardPaths } from "../../../git/changes/changes-index.js";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { landAgent } from "../land.js";
import { createLandedPresences } from "../landed-presence.js";
import { commitAll, type Files, landConversation, lines, logger, read, sh, write } from "./land-workspace.testing.js";

// Discard case, end to end, against real git: discarding a land's uncommitted delta moves no sha, so a stub would prove
// nothing here.

const EDITED = lines({ 1: "EDITED" });

// A tracked edit and a new file, landed: discard reverts the first and deletes the second, and both must count as gone.
const landedWork = async (files: Files = { "app.ts": EDITED, "added.ts": "new file\n" }) => {
    const landing = await landConversation();
    await write(landing.cwd, files);
    const landed = await landAgent(landing.worktrees, landing.entry);
    expect(landed.landed).toBe(true);
    const presencesOver = (git?: GitRunner) => createLandedPresences(landing.worktrees, logger, createExpiryTracker(), git);
    return { ...landing, entry: isolatedAgent(landed.repos), presencesOver, presences: presencesOver() };
};

test("landed work reads as present while it sits in the tree, and as the part that survived once some is discarded", async () => {
    const { work, entry, presences } = await landedWork();
    expect([await presences.refresh([entry]), presences.of("c1")]).toEqual([false, undefined]);
    await discardPaths(work, ["app.ts"]);
    expect([await presences.refresh([entry]), presences.of("c1")]).toEqual([true, { landed: 2, present: 1 }]);
    await discardPaths(work, undefined);
    expect([await presences.refresh([entry]), presences.of("c1")]).toEqual([true, { landed: 2, present: 0 }]);
});

// The root repo ignores most of `.intentic/`; a land writes such a path anyway, and Changes, never listing it, offers no
// way to discard it. It is in the workspace, so the card must not say it was taken out and offer Land again.
test("a landed path the main checkout ignores reads as present while it is on disk, and as gone once deleted", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    const notes = `${STATE_DIR}/notes.json`;
    await write(cwd, { [notes]: "{}\n", "app.ts": EDITED });
    // Forced onto the branch, as an agent's `git add -f` does: the branch's snapshot leaves ignored paths out otherwise.
    await sh(cwd, "add", "-f", notes);
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    expect([await read(work, notes), await sh(work, "status", "--porcelain", "--", STATE_DIR)]).toEqual(["{}\n", ""]);
    const presences = createLandedPresences(worktrees, logger, createExpiryTracker());
    expect(await presences.refresh([landed])).toBe(false);
    await rm(join(work, notes));
    expect([await presences.refresh([landed]), presences.of("c1")]).toEqual([true, { landed: 2, present: 1 }]);
});

// Every roster read re-reads every unabsorbed landing against the main tree.
test("a reading over a main checkout whose count stood still spawns no git and answers as the last did", async () => {
    const { work, entry, presences } = await landedWork();
    let generation = 1;
    useCheckoutFeed({ generation: async (dir) => (dir === work ? generation : undefined) });
    const runs: string[] = [];
    observeGitCommands(({ dir, args }) => void (dir === work && runs.push(args.join(" "))));
    await presences.refresh([entry]);
    expect(runs.length).toBeGreaterThan(0);
    runs.length = 0;
    expect([await presences.refresh([entry]), runs]).toEqual([false, []]);

    await discardPaths(work, ["app.ts"]);
    generation = 2;
    expect([await presences.refresh([entry]), presences.of("c1")]).toEqual([true, { landed: 2, present: 1 }]);
});

// Counted, a derived file read as taken out until the repository's writers had run, and the card offered Land again for a
// land nobody had touched.
test("a derived file the land leaves to the repository's writers is not counted as taken out", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), ".gitattributes": "/derived.txt merge=derived\n", "derived.txt": "before\n" });
    await write(cwd, { "app.ts": EDITED, "derived.txt": "after\n" });
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    expect(await read(work, "derived.txt")).toBe("before\n");
    const presences = createLandedPresences(worktrees, logger, createExpiryTracker());
    expect(await presences.refresh([landed])).toBe(false);
    await discardPaths(work, ["app.ts"]);
    await presences.refresh([landed]);
    expect(presences.of("c1")).toEqual({ landed: 1, present: 0 });
});

// The version commit of a hands-off land falls while the card is being read. Whichever read it follows, the work it took is
// in history or still uncommitted, never neither.
test.each([
    { after: "the uncommitted files", follows: (args: readonly string[]) => args[0] === "diff" && args.includes("HEAD") },
    { after: "HEAD", follows: (args: readonly string[]) => args[0] === "rev-parse" },
])("a commit falling right after a reading took $after never reads as work taken out", async ({ follows }) => {
    const { work, entry, presencesOver } = await landedWork();
    let committed = false;
    const presences = presencesOver(async (dir, args, env) => {
        const answer = await defaultGit(dir, args, env);
        if (!committed && dir === work && follows(args)) {
            committed = true;
            await commitAll(work, "version");
        }
        return answer;
    });
    await presences.refresh([entry]);
    expect([committed, presences.of("c1")]).toEqual([true, undefined]);
});

test("committed landed work is present, whatever is edited over it and discarded, and an absorbed landing costs no git", async () => {
    const { work, entry, presences, presencesOver } = await landedWork();
    await commitAll(work, "keep it");
    await presences.refresh([entry]);
    expect(presences.of("c1")).toBeUndefined();
    await write(work, { "app.ts": lines({ 9: "MINE" }) });
    await discardPaths(work, ["app.ts"]);
    await presences.refresh([entry]);
    expect(presences.of("c1")).toBeUndefined();

    const absorbed = isolatedAgent(entry.placement.repos.map((composed) => ({ ...composed, absorbed: 3 })));
    const calls: unknown[] = [];
    const counted = presencesOver((dir, args, env) => {
        calls.push(args);
        return defaultGit(dir, args, env);
    });
    expect([await counted.refresh([absorbed]), counted.of("c1"), calls]).toEqual([false, undefined, []]);
});

test("a cumulative land puts back only what was discarded, leaving committed work alone; the default span cannot", async () => {
    const { work, worktrees, entry, presences } = await landedWork();
    await sh(work, "add", "added.ts");
    await sh(work, "commit", "-q", "-m", "keep added.ts", "added.ts");
    await discardPaths(work, ["app.ts"]);

    // Every sha says this work landed, so the default span carries nothing and reports changed:false, not a failure.
    expect((await landAgent(worktrees, entry)).changed).toBe(false);
    expect(await read(work, "app.ts")).toBe(lines());

    const again = await landAgent(worktrees, entry, "check", "cumulative");
    expect({ landed: again.landed, conflicts: again.conflicts }).toEqual({ landed: true, conflicts: undefined });
    expect([await read(work, "app.ts"), await sh(work, "status", "--porcelain")]).toEqual([EDITED, "M app.ts"]);
    await presences.refresh([isolatedAgent(again.repos)]);
    expect(presences.of("c1")).toBeUndefined();
});

// Who took it out: read off who acted on the tree between two readings, named only when that is one party.
describe("who took landed work out", () => {
    const ORCHESTRATOR = { kind: "agent", id: "orchestrator" } as const;
    const ME = { kind: "person", email: "me@example.com", name: "Me" } as const;

    // A land read once while whole, so the reading after it is a removal this process watched happen.
    const landedAndRead = async () => {
        const landed = await landedWork();
        await landed.presences.refresh([landed.entry]);
        return landed;
    };

    test("an agent at work in the tree while it went is named, and stays named while nothing more goes or git cannot answer", async () => {
        const { work, entry, presences } = await landedAndRead();
        await discardPaths(work, ["app.ts"]);
        expect(await presences.refresh([entry], [ORCHESTRATOR])).toBe(true);
        const named = { landed: 2, present: 1, removedBy: ORCHESTRATOR };
        expect(presences.of("c1")).toEqual(named);
        expect([await presences.refresh([entry], [ME]), presences.of("c1")]).toEqual([false, named]);
        // Counted as 0/0, an unreadable repo read as "nothing missing" and wiped the name for good.
        const unreadable = isolatedAgent(entry.placement.repos.map((repo) => ({ ...repo, landedTip: "f".repeat(40) })));
        expect([await presences.refresh([unreadable], [ME]), presences.of("c1")]).toEqual([false, named]);
    });

    test("a person noted throwing changes away is named, for that window alone; two candidates name nobody", async () => {
        const { work, entry, presences } = await landedAndRead();
        presences.note(ME);
        await discardPaths(work, ["app.ts"]);
        await presences.refresh([entry]);
        expect(presences.of("c1")).toEqual({ landed: 2, present: 1, removedBy: ME });
        await discardPaths(work, ["added.ts"]);
        await presences.refresh([entry]);
        expect(presences.of("c1")).toEqual({ landed: 2, present: 0 });

        const both = await landedAndRead();
        both.presences.note(ME);
        await discardPaths(both.work, ["app.ts"]);
        await both.presences.refresh([both.entry], [ORCHESTRATOR]);
        expect(both.presences.of("c1")).toEqual({ landed: 2, present: 1 });
    });

    test("a first reading in a fresh process takes the record's name, never the window's", async () => {
        const { work, entry, presencesOver } = await landedAndRead();
        await discardPaths(work, undefined);
        const restarted = presencesOver();
        expect(restarted.measured("c1")).toBe(false);
        await restarted.refresh([{ ...entry, landing: { ...entry.landing, removedBy: ORCHESTRATOR } }], [ME]);
        expect([restarted.measured("c1"), restarted.of("c1")?.removedBy]).toEqual([true, ORCHESTRATOR]);
    });
});
