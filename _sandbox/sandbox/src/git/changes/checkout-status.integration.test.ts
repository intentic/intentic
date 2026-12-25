import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, observeGitCommands } from "@intentic/base/git";
import { useCheckoutFeed } from "../feed/checkout-feed.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { changedFiles, changesAgainstBase, deltaAgainst, statusPaths } from "./changes.js";
import { checkoutStatus, ignoredRowsOf, uncommittedPaths } from "./checkout-status.js";

// One status for everything that asks what a checkout holds uncommitted, and nothing more asked of a clean one.

const LINES = Array.from({ length: 12 }, (_, index) => `line ${String(index)}`).join("\n");
const runs: string[] = [];
let generation = 1;
beforeEach(() => {
    generation = 1;
    useCheckoutFeed({ generation: async () => generation });
});
afterEach(() => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
});
// The commands git is asked from here on, each by its verb.
const watching = (): void => {
    runs.length = 0;
    observeGitCommands(({ args }) => runs.push(args.find((arg) => !arg.startsWith("-")) ?? ""));
};

const repo = async (): Promise<string> =>
    newRepo(await tempDir(), { "a.ts": `${LINES}\na\n`, "b.ts": `${LINES}\nb\n`, "c.ts": `${LINES}\nc\n`, "gone.ts": "gone\n", ".gitignore": "out/\n*.tmp\n" });

test("every reader of one state shares its status, and a change is read again", async () => {
    const dir = await repo();
    const base = await sh(dir, "rev-parse", "HEAD");
    await write(dir, { "a.ts": `${LINES}\nedited\n`, "new.ts": "new\n" });
    watching();
    expect((await changedFiles(dir)).unstaged.map(({ path }) => path)).toEqual(["a.ts", "new.ts"]);
    expect(await statusPaths(dir)).toEqual(["a.ts", "new.ts"]);
    expect(await uncommittedPaths(dir)).toEqual(new Set(["a.ts", "new.ts"]));
    expect((await changesAgainstBase(dir, base)).map(({ path, status }) => [path, status])).toEqual([["a.ts", "modified"], ["new.ts", "added"]]);
    expect(runs).toEqual(["status", "diff", "diff"]);

    runs.length = 0;
    await write(dir, { "b.ts": undefined });
    generation = 2;
    expect(await statusPaths(dir)).toEqual(["a.ts", "b.ts", "new.ts"]);
    expect([...(await uncommittedPaths(dir))]).toEqual(["a.ts", "b.ts", "new.ts"]);
    expect(runs).toEqual(["status"]);
});

test("a checkout that reads as its HEAD is not walked again: nothing against that commit, the two commits' own delta against another", async () => {
    const dir = await repo();
    const before = await sh(dir, "rev-parse", "HEAD");
    const head = await commit(dir, { "a.ts": `${LINES}\ncommitted\n` });
    watching();
    expect(await deltaAgainst(dir, head)).toEqual({ changes: [], names: new Map() });
    expect(runs).toEqual(["status"]);
    expect(await changesAgainstBase(dir, before)).toEqual([{ path: "a.ts", status: "modified", additions: 1, deletions: 1 }]);
    generation = 2;
    expect((await deltaAgainst(dir, before)).changes).toEqual([{ path: "a.ts", status: "modified", additions: 1, deletions: 1 }]);
    expect(runs).toEqual(["status", "diff", "status"]);
});

// The spellings the shared reading stands in for, over every state a path can be in.
test("names the paths the separate listings named", async () => {
    const dir = await repo();
    await write(dir, { "a.ts": `${LINES}\nstaged\n`, "made/deep/er.ts": "x\n", "made/out/z": "ignored\n", "y.tmp": "ignored\n", "added.ts": "added\n" });
    await sh(dir, "add", "a.ts", "added.ts");
    await write(dir, { "a.ts": `${LINES}\nstaged, then edited\n` });
    await rename(join(dir, "b.ts"), join(dir, "moved.ts"));
    await sh(dir, "add", "b.ts", "moved.ts");
    await rm(join(dir, "gone.ts"));
    await sh(dir, "rm", "-q", "--cached", "c.ts");
    await mkdir(join(dir, "nested"));
    await newRepo(join(dir, "nested"));

    const listed = async (...args: string[]): Promise<string[]> => (await sh(dir, ...args)).split("\n").filter((path) => path !== "");
    const tracked = await listed("diff", "--name-only", "--no-renames", "HEAD");
    const others = await listed("ls-files", "--others", "--exclude-standard");
    expect([...(await uncommittedPaths(dir))].toSorted()).toEqual([...new Set([...tracked, ...others])].toSorted());
    expect((await checkoutStatus(dir)).untracked.toSorted()).toEqual(others.toSorted());
});

test("an open review's ignored rows come with the status, and only for the checkout it asked of", async () => {
    const [dir, other] = [await repo(), await repo()];
    await write(dir, { "out/render.mp4": "x\n", "notes.tmp": "x\n" });
    expect((await checkoutStatus(dir)).ignored).toBeUndefined();
    watching();
    // Held from before anybody asked, without them: read by themselves, this once.
    expect(await ignoredRowsOf(dir, defaultGit, 60_000)).toEqual(["notes.tmp", "out/"]);
    expect(runs).toEqual(["status"]);
    generation = 2;
    expect(await ignoredRowsOf(dir, defaultGit, 60_000)).toEqual(["notes.tmp", "out/"]);
    expect(await statusPaths(dir)).toEqual([]);
    expect(runs).toEqual(["status", "status"]);
    expect((await checkoutStatus(other)).ignored).toBeUndefined();
});
