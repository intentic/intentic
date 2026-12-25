import { defaultGit, observeGitCommands } from "@intentic/base/git";
import { commit, newRepo, sh, tempDir } from "../git.testing.js";
import { commitsBetween, isAncestor, mergeBaseOf, treesOf } from "./ancestry.js";

// What commits say of each other, kept: that a kept answer is git's own however the line and the branches move, and how
// many processes a moving main line costs a board of conversations.

afterEach(() => {
    observeGitCommands(() => undefined);
});

const runs: string[] = [];
const counting = (): void => {
    runs.length = 0;
    observeGitCommands(({ args }) => runs.push(args.filter((arg) => !arg.startsWith("-")).slice(0, 1).join(" ")));
};

const TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// A repository whose commits are made without a checkout, so a graph of any shape costs a process a commit.
const graph = async () => {
    const dir = await newRepo(await tempDir());
    await sh(dir, "hash-object", "-w", "-t", "tree", "/dev/null");
    let made = 0;
    const commitOn = async (...parents: string[]): Promise<string> =>
        sh(dir, "commit-tree", TREE, ...parents.flatMap((parent) => ["-p", parent]), "-m", `c${String((made += 1))}`);
    return { dir, commitOn };
};

// A linear congruential generator, so a graph that fails is made again by its seed.
const dice = (seed: number) => {
    let state = seed;
    return (sides: number): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * sides);
    };
};

test.each([1, 2, 3])("a kept merge base is the one git finds, whatever is committed, merged or rewritten (graph %i)", async (seed) => {
    const { dir, commitOn } = await graph();
    const roll = dice(seed);
    let line = await commitOn();
    const past = [line];
    const branches = [line, line, line];
    for (let step = 0; step < 40; step += 1) {
        const at = roll(branches.length);
        const tip = branches[at]!;
        const move = roll(8);
        if (move < 3) {
            line = await commitOn(line);
        } else if (move < 5) {
            branches[at] = await commitOn(tip);
        } else if (move === 5) {
            line = await commitOn(line, tip);
        } else if (move === 6) {
            branches[at] = await commitOn(tip, line);
        } else {
            // Main put back to an earlier commit, and gone on from there.
            line = await commitOn(past[roll(past.length)]!);
        }
        past.push(line);
        for (const branch of branches) {
            const found = await mergeBaseOf(dir, line, branch, defaultGit);
            // Where a merge both ways leaves several, git names one of them, by no rule a caller may rest on.
            const all = (await sh(dir, "merge-base", "--all", line, branch)).split("\n");
            expect(all).toContain(found!);
        }
    }
});

test("a main line that moves costs its own reading once, not one a conversation", async () => {
    const { dir, commitOn } = await graph();
    const base = await commitOn();
    let line = await commitOn(base);
    const branches = await Promise.all(Array.from({ length: 12 }, () => commitOn(base)));
    const ask = async (): Promise<void> => {
        expect(new Set(await Promise.all(branches.map((branch) => mergeBaseOf(dir, line, branch, defaultGit))))).toEqual(new Set([base]));
    };
    await ask();
    // The first move also reads what each branch holds of its own, which every later one has.
    line = await commitOn(line);
    await ask();
    line = await commitOn(line);
    counting();
    await ask();
    expect(runs).toEqual(["merge-base", "rev-list"]);
    runs.length = 0;
    await ask();
    expect(runs).toEqual([]);
});

test("a commit that is gone is asked for again, and a name that moves is asked for every time", async () => {
    const { dir, commitOn } = await graph();
    const [one, other] = [await commitOn(), await commitOn()];
    counting();
    expect([await mergeBaseOf(dir, one, other, defaultGit), await mergeBaseOf(dir, one, other, defaultGit)]).toEqual([undefined, undefined]);
    expect(await isAncestor(dir, "f".repeat(40), one, defaultGit)).toBe(false);
    expect(await isAncestor(dir, "f".repeat(40), one, defaultGit)).toBe(false);
    expect(runs).toHaveLength(4);
    // Git's "no" is an answer, and kept.
    expect([await isAncestor(dir, one, other, defaultGit), await isAncestor(dir, one, other, defaultGit), runs.length]).toEqual([false, false, 5]);

    await sh(dir, "update-ref", "refs/heads/named", one);
    expect(await commitsBetween(dir, other, "named", defaultGit)).toEqual([one]);
    const next = await commitOn(one);
    await sh(dir, "update-ref", "refs/heads/named", next);
    expect(await commitsBetween(dir, other, "named", defaultGit)).toEqual([next, one]);
});

test("a commit's tree is asked for once, in one run for all that are not known", async () => {
    const dir = await newRepo(await tempDir());
    await commit(dir, { "a.ts": "1\n" });
    const first = await sh(dir, "rev-parse", "HEAD");
    await commit(dir, { "a.ts": "2\n" });
    const second = await sh(dir, "rev-parse", "HEAD");
    const trees = [await sh(dir, "rev-parse", `${first}^{tree}`), await sh(dir, "rev-parse", `${second}^{tree}`)];
    counting();
    expect(await treesOf(dir, [first, second], defaultGit)).toEqual(trees);
    expect(await treesOf(dir, [second, first, second], defaultGit)).toEqual([trees[1]!, trees[0]!, trees[1]!]);
    expect(runs).toEqual(["rev-parse"]);
});
