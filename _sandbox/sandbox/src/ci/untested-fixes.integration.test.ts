import { mkdtempSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { withConversationTrailer } from "../git-identity.js";
import { untestedFixes } from "./untested-fixes.js";

const FIXER = "fix-web-41";

const clone = async () => {
    const root = mkdtempSync(join(tmpdir(), "untested-"));
    const dir = join(root, "web");
    await mkdir(dir);
    const git = async (...args: string[]): Promise<string> => (await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args])).stdout.trim();
    await git("init", "--quiet", "--initial-branch=main");
    const commit = async (message: string): Promise<string> => {
        await git("commit", "--quiet", "--allow-empty", "-m", message);
        return git("rev-parse", "HEAD");
    };
    const ask = (sha: string, pushed?: string) =>
        untestedFixes(root, { repo: "web", branches: ["main", "master"], sha, conversations: [FIXER], pushed }).then((fixes) => fixes.map((fix) => fix.sha));
    return { git, commit, ask };
};

test("a run is asked which of the fix agent's landed commits it did not test, by the trailer its land wrote", async () => {
    const { commit, ask } = await clone();
    const failed = await commit("feat: break it");
    const fix = await commit(withConversationTrailer("fix: mend it", FIXER));
    await commit(withConversationTrailer("feat: another's work", "otter-1"));
    const later = await commit("feat: more");

    expect(await ask(failed)).toEqual([fix]);
    expect(await ask(fix)).toEqual([]);
    expect(await ask(later)).toEqual([]);
});

test("a commit it pushed itself counts once the main line has it, on the remote's branch as last fetched too", async () => {
    const { git, commit, ask } = await clone();
    const failed = await commit("feat: break it");
    const pushed = await commit("fix: mend it");
    await git("update-ref", "refs/remotes/origin/main", pushed);
    await git("reset", "--quiet", "--hard", failed);

    expect(await ask(failed)).toEqual([]);
    expect(await ask(failed, pushed)).toEqual([pushed]);
    expect(await ask(pushed, pushed)).toEqual([]);

    // Its commit reached main rewritten, under another sha: the one it pushed is on no line, and names nothing.
    await git("update-ref", "-d", "refs/remotes/origin/main");
    expect(await ask(failed, pushed)).toEqual([]);
});

test("a run at a commit the clone does not have names none, rather than every commit", async () => {
    const { commit, ask } = await clone();
    await commit(withConversationTrailer("fix: mend it", FIXER));
    expect(await ask("0123456789abcdef0123456789abcdef01234567")).toEqual([]);
});
