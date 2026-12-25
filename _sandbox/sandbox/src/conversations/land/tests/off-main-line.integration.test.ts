import { existsSync } from "node:fs";
import { join } from "node:path";
import { OffMainLineError } from "../../../git/main-line-lock.js";
import { landFailureOf } from "../land-failure.js";
import { landAgent } from "../land.js";
import { syncConversation } from "../sync.js";
import { commitFiles, headOf, landConversation, read, sh, write } from "./land-workspace.testing.js";

// THE SAFETY NET UNDER THE MAIN-LINE LOCK (git/main-line-lock.ts). Every door keeps the shared checkout on its main
// line; when something went around them anyway, a conversation is still cut from and synced onto the main line's own
// tip, never the branch the checkout was moved to, and a land waits rather than write onto that branch.

// A conversation cut while the shared checkout stood on `main`, and a `side` branch one commit ahead of it.
const setup = async () => {
    const landing = await landConversation({ "app.ts": "one\n" });
    await sh(landing.work, "checkout", "-q", "-b", "side");
    await commitFiles(landing.work, { "side.ts": "only on the side branch\n" });
    await sh(landing.work, "checkout", "-q", "main");
    return landing;
};
// What bypasses every door: a raw checkout of the shared tree.
const moveOffLine = (work: string): Promise<string> => sh(work, "checkout", "-q", "side");
const lineOf = (dir: string): Promise<string> => sh(dir, "symbolic-ref", "--short", "HEAD");

test("while the shared checkout stands off its line, a conversation is cut from the main line's tip and one synced onto it", async () => {
    const { work, worktrees, cwd } = await setup();
    const main = await commitFiles(work, { "app.ts": "one\ntwo\n" });
    await moveOffLine(work);

    const opened = await worktrees.ensure("c2", []);
    expect(opened.repos).toEqual([{ repo: "root", base: main }]);
    expect(await headOf(opened.cwd)).toBe(main);

    const synced = await syncConversation(worktrees, "c1", [{ repo: "root" }], "fix the thing");
    expect(synced.map(({ onto }) => onto)).toEqual([main]);
    expect(await headOf(cwd)).toBe(main);
    expect(existsSync(join(cwd, "side.ts"))).toBe(false);
});

test("a land into a shared checkout moved off its line writes nothing and says why, by its own kind", async () => {
    const { work, worktrees, cwd, entry } = await setup();
    await write(cwd, { "app.ts": "one\nagent\n" });
    await moveOffLine(work);
    const failure = await landAgent(worktrees, entry).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(OffMainLineError);
    expect(landFailureOf(failure)).toMatchObject({ code: "off_main_line" });
    expect(await sh(work, "status", "--porcelain")).toBe("");
    // Back on its line, the same land goes through.
    await sh(work, "checkout", "-q", "main");
    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect(await read(work, "app.ts")).toBe("one\nagent\n");
});

// targowisko, 2026-11-11: git linked the shared checkout into the home conversation's worktree record, and every land
// waited on a checkout no person had moved. The land now undoes that link itself and goes on.
test("a land into a shared checkout git linked into a conversation's worktree record undoes the link and goes through", async () => {
    const { work, worktrees, cwd, entry } = await setup();
    const home = await worktrees.ensure("home", []);
    await write(cwd, { "app.ts": "one\nagent\n" });
    const admin = (await read(home.cwd, ".git")).replace(/^gitdir:\s*/u, "").trim();
    await write(admin, { gitdir: `${join(work, ".git")}\n` });
    await sh(work, "worktree", "repair");
    expect(await lineOf(work)).toBe("agent/home");

    expect((await landAgent(worktrees, entry)).landed).toBe(true);
    expect([await lineOf(work), await lineOf(home.cwd)]).toEqual(["main", "agent/home"]);
    expect(await read(work, "app.ts")).toBe("one\nagent\n");
});
