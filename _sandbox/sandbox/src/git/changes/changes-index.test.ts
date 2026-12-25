import type { GitRunner } from "@intentic/base/git";
import { chunkPaths, discardPaths, unstagePaths } from "./changes-index.js";
import { headSha } from "./changes.js";

// Only an answer from git may read as "no HEAD"; the unborn spelling of discard untracks the tree and cleans it.

// Fails every rev-parse with `error`, records every verb after it.
const headFails = (error: Error): { readonly git: GitRunner; readonly verbs: string[] } => {
    const verbs: string[] = [];
    const git: GitRunner = async (_dir, args) => {
        if (args[0] === "rev-parse") {
            throw error;
        }
        verbs.push(args.join(" "));
        return { stdout: "", stderr: "" };
    };
    return { git, verbs };
};

test("a git that never answered for HEAD is not an unborn repository: discard and unstage move nothing", async () => {
    for (const code of [1, 128]) {
        expect(await headSha("/repo", headFails(Object.assign(new Error("exit"), { code })).git)).toBeUndefined();
    }
    const { git, verbs } = headFails(Object.assign(new Error("spawn git EAGAIN"), { code: "EAGAIN" }));
    await expect(discardPaths("/repo", undefined, git)).rejects.toThrow("spawn git EAGAIN");
    await expect(unstagePaths("/repo", ["a.txt"], git)).rejects.toThrow("spawn git EAGAIN");
    expect(verbs).toEqual([]);
});

test("paths are split into runs that each fit one command line, in order and losing nothing", () => {
    const long = Array.from({ length: 5 }, (_, index) => `${index}/${"p".repeat(40 * 1024)}`);
    expect(chunkPaths(long)).toEqual([long.slice(0, 2), long.slice(2, 4), long.slice(4)]);
    // One past the budget by itself still gets a call of its own.
    const huge = "x".repeat(200 * 1024);
    expect(chunkPaths([huge, "a.ts", "b.ts"])).toEqual([[huge], ["a.ts", "b.ts"]]);
    expect(chunkPaths([])).toEqual([]);
});
