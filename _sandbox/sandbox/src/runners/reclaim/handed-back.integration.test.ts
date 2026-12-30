import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { workHandedBack } from "../runner-sync.js";
import { handedBack } from "./runner-reclaim.js";

// A runner's idle reclaim retires a conversation's checkout only once its parent holds everything in it: nothing
// uncommitted, untracked files included, and its tip inside what the parent last had of the branch or of main.

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]): Promise<string> =>
    (await execFileAsync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

const ID = "sub-paddle";

// A mirror whose main line is the parent's, with the conversation's checkout on its own branch beside it.
const mirror = async (): Promise<{ readonly main: string; readonly checkout: string }> => {
    const main = mkdtempSync(join(tmpdir(), "handed-back-main-"));
    await git(main, ["init", "--quiet"]);
    await writeFile(join(main, "readme.md"), "parent\n");
    await git(main, ["add", "."]);
    await git(main, ["commit", "--quiet", "-m", "first"]);
    await git(main, ["update-ref", "refs/runner-parent/main", "HEAD"]);
    const checkout = join(mkdtempSync(join(tmpdir(), "handed-back-wt-")), "root");
    await git(main, ["worktree", "add", "--quiet", "-b", `agent/${ID}`, checkout]);
    return { main, checkout };
};

const commit = async (checkout: string, file: string): Promise<string> => {
    await writeFile(join(checkout, file), `${file}\n`);
    await git(checkout, ["add", "."]);
    await git(checkout, ["commit", "--quiet", "-m", file]);
    return await git(checkout, ["rev-parse", "HEAD"]);
};

test("a commit the parent never received, or an edit not yet committed, keeps the checkout", async () => {
    const { checkout } = await mirror();
    expect(await workHandedBack(checkout, ID)).toBe(true);
    const tip = await commit(checkout, "work.md");
    expect(await workHandedBack(checkout, ID)).toBe(false);
    // Delivered: the push moved the delivered ref onto the tip.
    await git(checkout, ["update-ref", `refs/runner-delivered/${ID}`, tip]);
    expect(await workHandedBack(checkout, ID)).toBe(true);
    await writeFile(join(checkout, "new.md"), "untracked\n");
    expect(await workHandedBack(checkout, ID)).toBe(false);
});

// A repository may keep untracked files out of its own status, which used to hide the only copy of one (2026-12-30).
test("a file only this checkout has keeps it, whatever the repository's status is set to leave out", async () => {
    const { checkout } = await mirror();
    await git(checkout, ["config", "status.showUntrackedFiles", "no"]);
    expect(await workHandedBack(checkout, ID)).toBe(true);
    await writeFile(join(checkout, "new.md"), "untracked\n");
    expect(await workHandedBack(checkout, ID)).toBe(false);
});

test("a checkout git cannot read is kept", async () => {
    expect(await workHandedBack(mkdtempSync(join(tmpdir(), "handed-back-none-")), ID)).toBe(false);
});

test("the whole conversation counts only when every one of its checkouts is the parent's", async () => {
    const delivered = await mirror();
    const undelivered = await mirror();
    await commit(undelivered.checkout, "work.md");
    const dirs = new Map([
        ["root", delivered.checkout],
        ["app", undelivered.checkout],
    ]);
    const deps = { held: () => ({ state: "none" as const, events: 0, acked: 0 }), worktreeDir: (_id: string, repo: string) => dirs.get(repo) ?? "/nowhere" };
    expect(await handedBack(deps, ID, [{ repo: "root" }])).toBe(true);
    expect(await handedBack(deps, ID, [{ repo: "root" }, { repo: "app" }])).toBe(false);
});
