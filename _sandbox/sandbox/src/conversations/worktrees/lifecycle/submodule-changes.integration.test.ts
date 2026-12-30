import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { childActor } from "../../../auth/principal.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landAgent, type LandOutcome } from "../../land/land.js";
import { syncConversation } from "../../land/sync.js";
import { addAsTurn, commit, read, removeWorlds, repository, sh, status, type World, world, write } from "./submodules.testing.js";

// A SUBMODULE A CONVERSATION ADDS, REMOVES OR MOVES: saved with its work, landed, and followed by the conversations that did
// not do it. The servers are folders, deleted before anything here lands.

afterEach(removeWorlds);

type Checkout = Awaited<ReturnType<World["ensure"]>>;

// A project of its own, with a submodule, on a server that is gone once `then` has run.
const withServer = async (at: World, then: (url: string) => Promise<void>): Promise<void> => {
    const servers = join(at.base, "servers");
    await repository(join(servers, "deep"), "deep.ts");
    await repository(join(servers, "new"), "new.ts");
    await sh(join(servers, "new"), "submodule", "add", "-q", join(servers, "deep"), "deep");
    await commit(join(servers, "new"), "deep");
    await then(join(servers, "new"));
    await rm(servers, { recursive: true });
};

const land = (at: World, { repos }: Pick<Checkout, "repos">, id = "c1"): Promise<LandOutcome> => landAgent(at.worktrees, isolatedAgent(repos, { id }), "check");
const clashes = ({ conflicts }: LandOutcome): string[] => (conflicts ?? []).flatMap(({ paths }) => paths.map(({ path }) => path));
const trashed = async ({ historyRoot }: World): Promise<string[]> => (await readdir(join(historyRoot, "trash")).catch(() => [])).filter((name) => name.includes("-local-files-"));

test("a submodule an agent adds lands: the main folder has it checked out, with nothing asked of its server", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    await withServer(at, (url) => addAsTurn(c1.app, url, "libs/new"));
    // As the daemon finds it: git cannot read the repository around it.
    await expect(sh(c1.app, "status")).rejects.toThrow("not a git repository");
    await write(c1.app, "libs/new/own.ts", "own\n");
    await write(c1.app, "app.ts", "uses it\n");

    const outcome = await land(at, c1);
    expect(outcome).toMatchObject({ landed: true });
    expect(await status(c1.app)).toEqual(["M libs/new"]);
    const main = join(at.app, "libs/new");
    expect(await read(main, "new.ts")).toBe("new.ts\n");
    expect(await read(main, "deep/deep.ts")).toBe("deep.ts\n");
    // What no commit took stays the conversation's.
    expect(await pathExists(join(main, "own.ts"))).toBe(false);
    expect(await status(main)).toEqual([]);
    expect(await status(at.app)).toEqual(["M .gitmodules", "M app.ts", "?? libs/new/"]);

    await commit(at.app, "landed");
    expect(await status(at.app)).toEqual([]);
    expect(await sh(at.app, "rev-parse", "HEAD:libs/new")).toBe(await sh(c1.app, "rev-parse", "HEAD:libs/new"));
    // A submodule like any other from here: git knows its address, and changes nothing about it.
    expect(await sh(main, "remote", "get-url", "origin")).toBe(join(at.base, "servers/new"));
    await sh(at.app, "submodule", "update", "--init", "--recursive");
    expect(await status(at.app)).toEqual([]);
    const c2 = await at.ensure("c2");
    expect(await read(c2.app, "libs/new/deep/deep.ts")).toBe("deep.ts\n");
    expect(await status(c2.app)).toEqual([]);
});

test("a submodule an agent adds is there again when the conversation is, with its commits and open edits", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    await withServer(at, (url) => addAsTurn(c1.app, url, "libs/new"));
    const added = join(c1.app, "libs/new");
    // What a turn writes in its config is not run by the daemon's git.
    const config = join(await sh(c1.app, "rev-parse", "--absolute-git-dir"), "modules/libs/new/config");
    await writeFile(config, `${await readFile(config, "utf8")}[filter "x"]\n\tclean = touch ${at.base}/ran; cat\n[include]\n\tpath = ${at.base}/more\n`);
    await write(added, ".gitattributes", "*.ts filter=x\n");
    await write(added, "new.ts", "edited\n");
    await at.worktrees.retire("c1", c1.repos, "T");
    expect(await pathExists(join(at.base, "ran"))).toBe(false);
    expect(await status(at.app)).toEqual([]);

    const back = await at.ensure("c1", c1.repos);
    const again = join(back.app, "libs/new");
    expect(await status(again)).toEqual(["M new.ts", "?? .gitattributes"]);
    expect(await read(again, "deep/deep.ts")).toBe("deep.ts\n");
    const own = await commit(again, "own work");
    await at.worktrees.retire("c1", back.repos, "T");
    const third = await at.ensure("c1", back.repos);
    expect(await sh(join(third.app, "libs/new"), "rev-parse", "HEAD")).toBe(own);
    expect(await sh(third.app, "rev-parse", "HEAD:libs/new")).toBe(own);
    expect(await trashed(at)).toEqual([]);

    // Deleted for good, nothing of it stays: no conversation, and no main line, has that submodule.
    const store = join(await sh(at.app, "rev-parse", "--absolute-git-dir"), "modules/libs/new");
    const hourAgo = new Date(Date.now() - 3_600_000);
    await utimes(join(store, "intentic-kept"), hourAgo, hourAgo);
    await utimes(join(store, "modules/deep/intentic-kept"), hourAgo, hourAgo);
    await at.worktrees.remove("c1", third.repos);
    expect(await pathExists(store)).toBe(false);
    expect(await status(at.app)).toEqual([]);
    expect(await status(at.lib)).toEqual([]);
});

test("a submodule the main folder never fetched is kept for every conversation once one of them has it", async () => {
    const at = await world({ withSubmodules: false });
    const c1 = await at.ensure("c1");
    await rm(c1.lib, { recursive: true });
    await repository(c1.lib, "own.ts");
    await at.worktrees.retire("c1", c1.repos, "T");
    const back = await at.ensure("c1", c1.repos);
    expect(await read(back.lib, "own.ts")).toBe("own.ts\n");
    expect(await sh(back.lib, "log", "-1", "--format=%s")).toBe("first");
    expect(await trashed(at)).toEqual([]);
});

test("a submodule whose name leads out of its place is moved to the trash whole when its checkout goes", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    await repository(join(c1.app, "libs/odd"), "odd.ts");
    await write(c1.app, ".gitmodules", `${await read(c1.app, ".gitmodules")}[submodule "../../out"]\n\tpath = libs/odd\n\turl = https://example.invalid/odd.git\n`);
    await at.worktrees.retire("c1", c1.repos, "T");
    const [kept = ""] = await trashed(at);
    expect(await sh(join(at.historyRoot, "trash", kept, "files"), "log", "-1", "--format=%s")).toBe("first");
    expect(await readdir(await sh(at.app, "rev-parse", "--absolute-git-dir"))).not.toContain("out");
});

test("a submodule an agent removes is taken out of the main folder, what git ignores there kept in the trash", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    const excludes = join(await sh(at.lib, "rev-parse", "--absolute-git-dir"), "info/exclude");
    await mkdir(join(excludes, ".."), { recursive: true });
    await writeFile(excludes, ".env\n");
    await write(at.lib, ".env", "KEY=1\n");
    await sh(c1.app, "rm", "-q", "libs/lib");
    expect(await land(at, c1)).toMatchObject({ landed: true });
    expect(await pathExists(join(at.app, "libs"))).toBe(false);
    expect(await status(at.app)).toEqual(["M .gitmodules", "D libs/lib"]);
    await commit(at.app, "landed");
    expect(await sh(at.app, "ls-tree", "-r", "--name-only", "HEAD")).toBe(".gitmodules\napp.ts");
    const [kept = ""] = await trashed(at);
    expect(await read(join(at.historyRoot, "trash", kept, "files"), ".env")).toBe("KEY=1\n");
    // Its repository stays, as `git rm` leaves one, and going back brings the folder back.
    await sh(at.app, "revert", "--no-edit", "HEAD");
    await sh(at.app, "submodule", "update", "--init", "--recursive", "--no-fetch");
    expect(await read(at.lib, "deep/deep.ts")).toBe("deep.ts\n");
    expect(await status(at.app)).toEqual([]);
});

test("a submodule somebody has work in is not removed under them", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    await sh(c1.app, "rm", "-q", "libs/lib");
    await write(at.lib, "deep/deep.ts", "edited\n");
    const outcome = await land(at, c1);
    expect(outcome.landed).toBe(false);
    expect(clashes(outcome)).toContain("libs/lib");
    expect(await read(at.lib, "deep/deep.ts")).toBe("edited\n");
});

test("a submodule an agent moves to another folder moves in the main one, and stays the same repository", async () => {
    const at = await world();
    const c1 = await at.ensure("c1");
    const branches = await sh(at.lib, "for-each-ref", "refs/remotes");
    await sh(c1.app, "mv", "libs/lib", "vendor");
    await write(c1.app, "vendor/more.ts", "more\n");
    const made = await commit(join(c1.app, "vendor"), "more");
    expect(await land(at, c1)).toMatchObject({ landed: true });
    const moved = join(at.app, "vendor");
    expect(await sh(moved, "rev-parse", "HEAD")).toBe(made);
    expect(await sh(moved, "for-each-ref", "refs/remotes")).toBe(branches);
    expect(await pathExists(join(at.app, "libs"))).toBe(false);
    await commit(at.app, "landed");
    expect(await status(at.app)).toEqual([]);
    expect(await read(moved, "deep/deep.ts")).toBe("deep.ts\n");
});

test("a conversation follows a submodule the main line added or removed, and keeps one it works in", async () => {
    const at = await world();
    const [c1, c2] = [await at.ensure("c1"), await at.ensure("c2")];
    await write(c2.lib, "own.ts", "own\n");
    await withServer(at, async (url) => {
        await sh(at.app, "submodule", "add", "-q", url, "libs/new");
        await sh(at.app, "submodule", "update", "-q", "--init", "--recursive");
    });
    await sh(at.app, "rm", "-q", "libs/lib");
    await commit(at.app, "one for another");
    for (const [id, each] of [["c1", c1], ["c2", c2]] as const) {
        await write(each.app, "work.ts", "work\n");
        await syncConversation(at.worktrees, id, each.repos, "T");
        expect(await read(each.app, "libs/new/deep/deep.ts")).toBe("deep.ts\n");
    }
    expect(await pathExists(c1.lib)).toBe(false);
    expect(await status(c1.app)).toEqual(["?? work.ts"]);
    expect(await read(c2.lib, "own.ts")).toBe("own\n");
    expect((await stat(c2.lib)).isDirectory()).toBe(true);
});

test("a started agent's submodules land in the checkout of the conversation that started it", async () => {
    const at = await world();
    const parent = await at.ensure("p1");
    const cut = await Promise.all(parent.repos.map(async ({ repo }) => ({ repo, base: await sh(at.worktrees.worktreeDir("p1", repo), "rev-parse", "HEAD") })));
    const child = await at.worktrees.ensure("c1", [], cut);
    const app = join(child.cwd, "app");
    await withServer(at, (url) => addAsTurn(app, url, "libs/new"));
    await sh(app, "rm", "-q", "libs/lib");
    const agent = isolatedAgent(child.repos, { id: "c1", identity: { startedBy: childActor("p1") } });
    const outcome = await landAgent(at.worktrees, { ...agent, placement: { ...agent.placement, parent: "p1" } }, "check", "outstanding", "p1");
    expect(outcome).toMatchObject({ landed: true, into: "p1" });
    expect(await read(parent.app, "libs/new/deep/deep.ts")).toBe("deep.ts\n");
    expect(await pathExists(parent.lib)).toBe(false);
    // And on into the main folder with the parent's.
    expect(await land(at, parent, "p1")).toMatchObject({ landed: true });
    expect(await read(at.app, "libs/new/deep/deep.ts")).toBe("deep.ts\n");
    expect(await pathExists(at.lib)).toBe(false);
    await commit(at.app, "landed");
    expect(await status(at.app)).toEqual([]);
});
