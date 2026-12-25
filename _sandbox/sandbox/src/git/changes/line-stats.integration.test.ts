import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { changedFiles } from "./changes.js";

// The Changes scan's +/- per row: git counts the rows whose sides moved, by name, and every other row keeps its count.

afterEach(() => {
    observeGitCommands(() => undefined);
});

const LINES = Array.from({ length: 12 }, (_, index) => `line ${String(index)}\n`).join("");
// Written a while ago, as the files of a real tree are: one written this instant is counted every time.
const settle = (dir: string, ...paths: string[]): Promise<unknown> =>
    Promise.all(paths.map((path, index) => utimes(join(dir, path), new Date(1_700_000_000_000 + index), new Date(1_700_000_000_000 + index))));
const numstats: string[][] = [];
const watching = (): void => {
    numstats.length = 0;
    observeGitCommands(({ args }) => {
        if (args.includes("--numstat")) {
            numstats.push(args.includes("--") ? args.slice(args.lastIndexOf("--") + 1).map((path) => path.replace(":(literal)", "")) : ["every row"]);
        }
    });
};
// Each side's rows with their counts, as the panel shows them.
const counts = async (dir: string): Promise<string[]> => {
    const { staged, unstaged } = await changedFiles(dir);
    const row =
        (side: string) =>
        ({ path, additions, deletions }: GitChange): string =>
            `${side} ${path} +${String(additions ?? "?")} -${String(deletions ?? "?")}`;
    return [...staged.map(row("staged")), ...unstaged.map(row("unstaged"))];
};

test("counts only the rows that moved since the last scan, staged and unstaged apart", async () => {
    const dir = await newRepo(await tempDir(), { "a.ts": LINES, "b.ts": LINES, "[c].ts": LINES, "bin.dat": "x\0y" });
    await write(dir, { "a.ts": `${LINES}a\n`, "[c].ts": LINES.replace("line 3\n", ""), "bin.dat": "x\0z" });
    await sh(dir, "add", "a.ts");
    await write(dir, { "b.ts": `${LINES}b\nb\n` });
    await settle(dir, "b.ts", "[c].ts", "bin.dat");
    watching();
    const first = ["staged a.ts +1 -0", "unstaged [c].ts +0 -1", "unstaged b.ts +2 -0", "unstaged bin.dat +? -?"];
    expect(await counts(dir)).toEqual(first);
    expect(numstats.toSorted()).toEqual([["[c].ts", "b.ts", "bin.dat"], ["a.ts"]].toSorted());
    numstats.length = 0;
    expect(await counts(dir)).toEqual(first);
    expect(numstats).toEqual([]);

    // One file edited again, one staged one edited on top: each asks for its own row.
    await write(dir, { "b.ts": `${LINES}b\n`, "a.ts": `${LINES}a\nunstaged\n` });
    await settle(dir, "b.ts", "a.ts");
    expect(await counts(dir)).toEqual(["staged a.ts +1 -0", "unstaged [c].ts +0 -1", "unstaged a.ts +1 -0", "unstaged b.ts +1 -0", "unstaged bin.dat +? -?"]);
    expect(numstats).toEqual([["a.ts", "b.ts"]]);
});

test("a staged rename is counted against where it came from, and a commit underneath counts again", async () => {
    const dir = await newRepo(await tempDir(), { "from.ts": LINES, "other.ts": LINES });
    await sh(dir, "mv", "from.ts", "to.ts");
    await write(dir, { "to.ts": `${LINES}more\n` });
    await sh(dir, "add", "-A");
    watching();
    expect(await counts(dir)).toEqual(["staged to.ts +1 -0"]);
    expect(numstats).toEqual([["from.ts", "to.ts"]]);
    await commit(dir);
    await write(dir, { "to.ts": LINES });
    await sh(dir, "add", "-A");
    expect(await counts(dir)).toEqual(["staged to.ts +0 -1"]);
});
