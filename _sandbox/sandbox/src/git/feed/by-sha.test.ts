import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { readBySha } from "./by-sha.js";

// What is kept of the answers commits decide, and what is not. No git runs: `read` stands in for it.

let folder = 0;
const freshDir = (): string => `/by-sha/${String((folder += 1))}`;
const sha = (digit: string): string => digit.repeat(40);

// A read that answers how often it was taken, in the shape the callers' answers have.
const counting = () => {
    let reads = 0;
    return async (): Promise<string[]> => [`read ${String((reads += 1))}`];
};

test("an answer is kept per kind, repository and commits, and every asker gets a copy of its own", async () => {
    const [dir, read] = [freshDir(), counting()];
    const first = await readBySha("paths", dir, [sha("a"), sha("b")], defaultGit, read);
    first.push("changed under the next reader");
    expect(await readBySha("paths", dir, [sha("a"), sha("b")], politeGit, read)).toEqual(["read 1"]);
    expect(await readBySha("paths", dir, [sha("b"), sha("a")], defaultGit, read)).toEqual(["read 2"]);
    expect(await readBySha("commits", dir, [sha("a"), sha("b")], defaultGit, read)).toEqual(["read 3"]);
    expect(await readBySha("paths", freshDir(), [sha("a"), sha("b")], defaultGit, read)).toEqual(["read 4"]);
});

test("a name that moves, a runner of the caller's own, a failure and an answer ten minutes old are asked again", async () => {
    const [dir, read] = [freshDir(), counting()];
    const own: GitRunner = (...args) => defaultGit(...args);
    for (const [revs, git] of [[["HEAD", sha("a")], defaultGit], [[sha("a").slice(1)], defaultGit], [[sha("a")], own]] as const) {
        const before = await readBySha("paths", dir, revs, git, read);
        expect(await readBySha("paths", dir, revs, git, read)).not.toEqual(before);
    }
    await expect(readBySha("paths", dir, [sha("c")], defaultGit, () => Promise.reject(new Error("no such commit")))).rejects.toThrow("no such commit");
    const kept = await readBySha("paths", dir, [sha("c")], defaultGit, read);
    expect(await readBySha("paths", dir, [sha("c")], defaultGit, read)).toEqual(kept);
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    expect(await readBySha("paths", dir, [sha("c")], defaultGit, read)).not.toEqual(kept);
    clock.mockRestore();
});

// A branch a thousand commits behind, asked about at every commit of the main line.
test("what is held is bounded by its rows: a long answer lets the oldest go, a short one nothing", async () => {
    const [dir, read] = [freshDir(), counting()];
    const long = async (): Promise<string[]> => Array.from({ length: 150_000 }, (_, index) => String(index));
    const first = await readBySha("paths", dir, [sha("1")], defaultGit, read);
    await readBySha("differing", dir, [sha("2")], defaultGit, async () => new Set(await long()));
    expect(await readBySha("paths", dir, [sha("1")], defaultGit, read)).toEqual(first);
    await readBySha("delta", dir, [sha("3")], defaultGit, async () => ({ changes: await long(), names: new Map() }));
    expect(await readBySha("paths", dir, [sha("1")], defaultGit, read)).not.toEqual(first);
});

test("nobody interactive waits for a polite run parked behind the bulk cap, and both share its answer once it has one", async () => {
    const dir = freshDir();
    const pending = Promise.withResolvers<string>();
    const parked = readBySha("merge-base", dir, [sha("d")], politeGit, () => pending.promise);
    const beside = readBySha("merge-base", dir, [sha("d")], politeGit, async () => "asked twice");
    expect(await readBySha("merge-base", dir, [sha("d")], defaultGit, async () => "its own")).toBe("its own");
    pending.resolve("the polite one's");
    expect(await Promise.all([parked, beside])).toEqual(["the polite one's", "the polite one's"]);
    expect(await readBySha("merge-base", dir, [sha("d")], defaultGit, async () => "asked twice")).toBe("its own");
});
