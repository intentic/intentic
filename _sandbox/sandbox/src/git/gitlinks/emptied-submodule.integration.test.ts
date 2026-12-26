import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { identity } from "../git.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { restoreEmptiedTree } from "./emptied-submodule.js";

// Pins which branch gets back the files a commit of an emptied checkout took: only one where that commit is the daemon's,
// left nothing but what the line it follows changed meanwhile, and is still what the branch says. The branches are made
// by the git commands that made the real ones.

const OLD = { GIT_COMMITTER_DATE: "2026-12-01T00:00:00Z" };
const STARTED = Date.parse("2026-12-10T00:00:00Z");
const FILES = { "a.ts": "a\n", "b.ts": "b\n", "src/c.ts": "c\n" };

interface Fixture {
    readonly dir: string;
    readonly copy: string;
    // The daemon's commit of whatever the copy holds.
    readonly capture: (subject?: string) => Promise<string>;
    // The files gone from the copy, as the rebuild left it: index whole, folder bare.
    readonly empty: () => Promise<void>;
    readonly heal: (since?: string) => Promise<boolean>;
    readonly names: (rev: string) => Promise<string[]>;
}

// A repository older than the conversation, and the conversation's copy of it on `agent/c1`.
const fixture = async (): Promise<Fixture> => {
    const base = await tempDir();
    const [dir, copy] = [join(base, "repo"), join(base, "copy")];
    await newRepo(dir, FILES);
    await defaultGit(dir, [...identity({ name: "t", email: "t@t" }), "commit", "-q", "--amend", "--no-edit"], OLD);
    await sh(dir, "worktree", "add", "-q", "-b", "agent/c1", copy);
    return {
        dir,
        copy,
        capture: async (subject = "Agent: fix the parser") => {
            await sh(copy, "add", "-A");
            await defaultGit(copy, [...identity(AGENT_GIT_AUTHOR), "commit", "-q", "-m", subject]);
            return sh(copy, "rev-parse", "HEAD");
        },
        empty: async () => write(copy, Object.fromEntries((await sh(copy, "ls-files")).split("\n").map((path) => [path, undefined]))),
        heal: async (since) => {
            const line = await sh(dir, "merge-base", "main", "agent/c1");
            return restoreEmptiedTree(dir, "agent/c1", { since: since ?? line, base: line, startedAt: STARTED });
        },
        names: async (rev) => (await sh(dir, "ls-tree", "-r", "--name-only", rev)).split("\n").filter((path) => path !== ""),
    };
};

test("a branch left empty gets its files and its work back in one commit on top, once", async () => {
    const { dir, copy, capture, empty, heal, names } = await fixture();
    await write(copy, { "work.ts": "work\n" });
    await capture();
    await empty();
    const tip = await capture();
    expect(await names("agent/c1")).toEqual([]);

    expect(await heal()).toBe(true);

    expect(await sh(dir, "rev-parse", "agent/c1^")).toBe(tip);
    expect(await sh(dir, "diff", "--name-status", "main", "agent/c1")).toBe("A\twork.ts");
    expect(await heal()).toBe(false);
});

test("so does one the sync moved forward, which holds only what main changed meanwhile", async () => {
    const { dir, copy, capture, empty, heal, names } = await fixture();
    await empty();
    await commit(dir, { "a.ts": "a, edited\n", "new.ts": "new\n" }, "main moves");
    await sh(copy, "merge", "-q", "--ff-only", "main");
    await capture("Agent: before this turn");
    expect(await names("agent/c1")).toEqual(["a.ts", "new.ts"]);

    expect(await heal()).toBe(true);
    expect(await sh(dir, "diff", "--name-status", "main", "agent/c1")).toBe("");
});

test("so does one whose deletion replayed over a main that only added files, whatever was written after", async () => {
    const { dir, copy, capture, empty, heal, names } = await fixture();
    await write(copy, { "work.ts": "work\n" });
    await capture();
    await empty();
    await capture();
    await commit(dir, { "new.ts": "new\n", "other.ts": "other\n" }, "main adds");
    await sh(copy, "rebase", "-q", "main");
    expect(await names("agent/c1")).toEqual(["new.ts", "other.ts"]);
    await write(copy, { "new.ts": "new, edited\n", "other.ts": undefined, "later.ts": "later\n" });
    await capture();

    expect(await heal()).toBe(true);
    expect(await sh(dir, "diff", "--name-status", "main", "agent/c1")).toBe("A\tlater.ts\nM\tnew.ts\nD\tother.ts\nA\twork.ts");
    expect(await sh(dir, "show", "agent/c1:new.ts")).toBe("new, edited");
});

test("a repository the conversation cleared out itself stays as it left it", async () => {
    // Down to a file older than the conversation, and to files of its own: neither came with main.
    const older = await fixture();
    await write(older.copy, { "a.ts": undefined, "src/c.ts": undefined });
    await older.capture();
    expect(await older.heal()).toBe(false);
    const rewritten = await fixture();
    await write(rewritten.copy, { "rewrite.ts": "new\n" });
    await rewritten.capture();
    await write(rewritten.copy, { "a.ts": undefined, "b.ts": undefined, "src/c.ts": undefined });
    await rewritten.capture();
    expect(await rewritten.heal()).toBe(false);
    // Its own commit, by its own words.
    const own = await fixture();
    await own.empty();
    await own.capture("chore: remove everything");
    expect(await own.heal()).toBe(false);
});

test("one that has begun to bring the files back, one already landed and one that is gone are left alone", async () => {
    const begun = await fixture();
    await begun.empty();
    const emptied = await begun.capture();
    expect(await begun.heal(emptied)).toBe(false);
    await write(begun.copy, { "a.ts": "a\n" });
    const tip = await begun.capture();
    expect(await begun.heal()).toBe(false);
    expect(await sh(begun.dir, "rev-parse", "agent/c1")).toBe(tip);
    expect(await restoreEmptiedTree(begun.dir, "agent/gone", { since: tip, base: tip, startedAt: STARTED })).toBe(false);
});
