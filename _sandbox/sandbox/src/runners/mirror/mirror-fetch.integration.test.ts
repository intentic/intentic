import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { syncFromParent } from "../runner-sync.js";
import { awaitsFolder } from "../../workspace/layout/awaited-folders.js";
import { lacksBigFiles } from "./first-download.js";
import { createMainLineFollower, type MainLineFollower } from "./main-line-follower.js";
import { emptyRunner, git, gitDirOf, type ParentDoor, parentDoor } from "./parent-door.testing.js";

/* What a runner's pull asks its parent for, and what it leaves alone: a turn waits on every round trip and every write. */

let parent: ParentDoor;
let runner: ReturnType<typeof emptyRunner>;

beforeEach(async () => {
    parent = await parentDoor();
    runner = emptyRunner();
});
afterEach(() => {
    parent.close();
});

const pull = async (conversationId: string, ...repos: string[]): Promise<string[]> => {
    const said: string[] = [];
    await syncFromParent(runner, parent.identity, await parent.pull(conversationId, ...repos), (line) => void said.push(line));
    return said;
};

// Reads and empties what the parent was asked since the last look.
const askedSince = (): string[] => parent.asked.splice(0).toSorted();

const until = async (holds: () => boolean | Promise<boolean>): Promise<void> => {
    expect(await pollUntil(holds, { intervalMs: 25, timeoutMs: 20_000 })).toBe(true);
};

const quiet = { info: () => undefined, warn: () => undefined };
const followed = (logger = quiet): MainLineFollower => createMainLineFollower(runner, parent.identity, logger);

const has = (repo: string, object: string): Promise<boolean> =>
    git(gitDirOf(runner, repo), "cat-file", "-e", object).then(
        () => true,
        () => false,
    );

// The parent's main line as last fetched, empty until it is.
const parkedMain = (repo: string): Promise<string> => git(gitDirOf(runner, repo), "rev-parse", "--verify", "--quiet", "refs/runner-parent/main").catch(() => "");

test("a new conversation on a main line this runner has asks the parent for nothing", async () => {
    await parent.commit("root", { "readme.md": "hello\n" });
    await parent.commit("engine", { "lib.rs": "one\n" });
    await parent.branch("root", "agent/a");
    await parent.branch("engine", "agent/a");
    await pull("a", "root", "engine");
    expect(askedSince()).toEqual(["engine", "root"]);

    const tip = await parent.branch("root", "agent/b");
    await parent.branch("engine", "agent/b");
    await pull("b", "root", "engine");
    expect(askedSince()).toEqual([]);
    expect(await git(gitDirOf(runner, "root"), "rev-parse", "agent/b")).toBe(tip);
});

test("a main line and a branch that both moved come in one fetch, and nothing is asked of the repo beside them", async () => {
    await parent.commit("root", { "readme.md": "hello\n" });
    await parent.commit("engine", { "lib.rs": "one\n" });
    await parent.branch("root", "agent/a");
    await parent.branch("engine", "agent/a");
    await pull("a", "root", "engine");
    askedSince();

    const ofTurn = await parent.commit("engine", { "turn.rs": "the conversation's\n" });
    await parent.branch("engine", "agent/a", ofTurn);
    await git(join(parent.work, "engine"), "reset", "-q", "--hard", "HEAD~1");
    const main = await parent.commit("engine", { "lib.rs": "two\n" });
    await pull("a", "root", "engine");

    expect(askedSince()).toEqual(["engine"]);
    expect(await git(gitDirOf(runner, "engine"), "rev-parse", "main", "agent/a")).toBe(`${main}\n${ofTurn}`);
    expect(await readFile(join(runner.workspaceRoot, "engine/lib.rs"), "utf8")).toBe("two\n");
});

// Every ref written is a flush of the disk, which a busy one makes a second of.
test("the same conversation's next pull writes nothing", async () => {
    await parent.commit("root", { "readme.md": "hello\n" });
    await parent.branch("root", "agent/a");
    await pull("a", "root");
    const refs = ["heads/main", "heads/agent/a", "runner-delivered/a", "runner-parent/main", "runner-parent/checked-out"].map((ref) => join(gitDirOf(runner, "root"), "refs", ref));
    const written = (): Promise<number[]> => Promise.all([...refs, join(gitDirOf(runner, "root"), "index")].map(async (path) => (await stat(path)).ino));
    const before = await written();

    const said = await pull("a", "root");

    expect(await written()).toEqual(before);
    expect(said).toEqual([expect.stringMatching(/^up to date after \S+ \(fetch \S+, settle \S+\): 0 of 1 repositories fetched, 0 moved$/u)]);
});

test("an edit made by hand in the runner's copy stands until the parent's main line moves, and is kept then", async () => {
    await parent.commit("root", { "readme.md": "hello\n" });
    await parent.branch("root", "agent/a");
    await pull("a", "root");
    const readme = join(runner.workspaceRoot, "readme.md");
    await writeFile(readme, "tried here\n");

    await pull("a", "root");
    expect(await readFile(readme, "utf8")).toBe("tried here\n");

    await parent.commit("root", { "readme.md": "hello again\n" });
    await pull("a", "root");
    expect(await readFile(readme, "utf8")).toBe("hello again\n");
    const [kept = ""] = (await git(gitDirOf(runner, "root"), "for-each-ref", "--format=%(refname)", "refs/runner-rescue/main-line/")).split("\n");
    expect(await git(gitDirOf(runner, "root"), "show", `${kept}:readme.md`)).toBe("tried here");
});

// Going back is a move like any other: never "already behind what is here".
test("a main line the parent took back is taken back here", async () => {
    const first = await parent.commit("root", { "readme.md": "hello\n" });
    await parent.commit("root", { "readme.md": "a mistake\n" });
    await parent.branch("root", "agent/a", first);
    await pull("a", "root");
    await git(parent.work, "reset", "-q", "--hard", first);

    await pull("a", "root");
    expect(await git(runner.workspaceRoot, "rev-parse", "HEAD")).toBe(first);
    expect(await readFile(join(runner.workspaceRoot, "readme.md"), "utf8")).toBe("hello\n");
});

test("pulls of several conversations at once all get through, one of them on a repo the others wait for", async () => {
    await parent.commit("root", { "readme.md": "hello\n" });
    await parent.commit("engine", { "lib.rs": "one\n" });
    const ids = ["a", "b", "c", "d"];
    for (const id of ids) {
        await parent.branch("root", `agent/${id}`);
        await parent.branch("engine", `agent/${id}`);
    }
    parent.lateMs = 50;
    await Promise.all(ids.map((id) => pull(id, "root", "engine")));

    // The first to come fetched each repo; the rest found it.
    expect(askedSince()).toEqual(["engine", "root"]);
    for (const id of ids) {
        expect(await git(gitDirOf(runner, "engine"), "rev-parse", `agent/${id}`)).toBe(await git(join(parent.work, "engine"), "rev-parse", "main"));
    }
    expect(await readFile(join(runner.workspaceRoot, "engine/lib.rs"), "utf8")).toBe("one\n");
});

describe("a runner's first download", () => {
    const BIG = 400_000;
    const big = (): Buffer => randomBytes(BIG);

    // A video re-rendered three times, whose last version stands beside code that changed as often.
    const history = async (): Promise<{ readonly old: string[]; readonly tip: string }> => {
        const old: string[] = [];
        for (const take of [1, 2, 3]) {
            await parent.commit("root", { "video/intro.mp4": big(), "code.ts": `take ${take}\n` });
            old.push(await git(parent.work, "rev-parse", "HEAD:video/intro.mp4"));
        }
        return { old: old.slice(0, 2), tip: old[2] ?? "" };
    };

    test("leaves out earlier versions of big files, and has all it checks out and every version of the code", async () => {
        const { old, tip } = await history();
        await parent.branch("root", "agent/a");
        await pull("a", "root");

        expect(await readFile(join(runner.workspaceRoot, "video/intro.mp4"))).toEqual(await readFile(join(parent.work, "video/intro.mp4")));
        expect(await has("root", tip)).toBe(true);
        expect(await Promise.all(old.map((blob) => has("root", blob)))).toEqual([false, false]);
        expect(await git(runner.workspaceRoot, "log", "-p", "--format=%s", "--", "code.ts")).toContain("-take 1\n+take 2");
        expect(await git(runner.workspaceRoot, "status", "--porcelain")).toBe("");
    });

    test("has the big files of a branch that stands on an earlier main line", async () => {
        const { old } = await history();
        await parent.branch("root", "agent/a", "main~1");
        await pull("a", "root");
        expect(await has("root", old[1] ?? "")).toBe(true);
        expect(await has("root", old[0] ?? "")).toBe(false);
    });

    test("is made whole in the background once the pull is over, after which the repository is like any other", async () => {
        const { old } = await history();
        await parent.branch("root", "agent/a");
        const follower = followed();
        await follower.besides(async () => {
            await pull("a", "root");
            // Nothing of it comes while the pull has the link.
            expect(await has("root", old[0] ?? "")).toBe(false);
        });

        await until(async () => !(await lacksBigFiles(gitDirOf(runner, "root"))));
        expect(await Promise.all(old.map((blob) => has("root", blob)))).toEqual([true, true]);
        expect(await git(gitDirOf(runner, "root"), "config", "--local", "--list")).not.toContain("promisor");
        await git(gitDirOf(runner, "root"), "fsck", "--connectivity-only");
    });

    // The refs come first and the files after: a runner stopped between the two.
    test("cut short before its files came is finished by the next pull", async () => {
        const { tip } = await history();
        await parent.branch("root", "agent/a");
        const gitDir = gitDirOf(runner, "root");
        await git(runner.historyRoot, "init", "-q", "--bare", gitDir);
        await git(gitDir, "config", "core.bare", "false");
        const url = `${parent.identity.parentUrl}/system/runners/git/root`;
        const token = `http.extraHeader=Authorization: Bearer ${parent.identity.token}`;
        await git(gitDir, "-c", token, "fetch", "--no-tags", "--filter=blob:limit=256k", url, "+refs/heads/main:refs/runner-parent/main");
        expect(await has("root", tip)).toBe(false);

        await pull("a", "root");
        expect(await readFile(join(runner.workspaceRoot, "video/intro.mp4"))).toEqual(await readFile(join(parent.work, "video/intro.mp4")));
    });
});

describe("the parent's main lines, followed between turns", () => {
    test("are fetched and nothing under the workspace moves, so the next pull only checks them out", async () => {
        await parent.commit("root", { "readme.md": "hello\n" });
        await parent.branch("root", "agent/a");
        await pull("a", "root");
        askedSince();
        const tip = await parent.commit("root", { "readme.md": "moved on\n" });
        await parent.commit("engine", { "lib.rs": "one\n" });

        followed().follow({ repos: await parent.lines("root", "engine") });
        await until(async () => (await parkedMain("root")) === tip && (await parkedMain("engine")) !== "");
        expect(await readFile(join(runner.workspaceRoot, "readme.md"), "utf8")).toBe("hello\n");
        expect(existsSync(join(runner.workspaceRoot, "engine"))).toBe(false);
        expect(askedSince()).toEqual(["engine", "root"]);

        await parent.branch("root", "agent/b");
        await parent.branch("engine", "agent/b");
        await pull("b", "root", "engine");
        expect(askedSince()).toEqual([]);
        expect(await readFile(join(runner.workspaceRoot, "readme.md"), "utf8")).toBe("moved on\n");
        expect(await readFile(join(runner.workspaceRoot, "engine/lib.rs"), "utf8")).toBe("one\n");
    });

    // The reaper leaves a git dir alone while its folder is awaited (history/git-dir-reaper.ts).
    test("wait for their folders as long as the parent has the repository, and no longer than its first checkout", async () => {
        await parent.commit("root", { "readme.md": "hello\n" });
        await parent.commit("engine", { "lib.rs": "one\n" });
        await parent.commit("gone", { "old.rs": "one\n" });
        const follower = followed();
        follower.follow({ repos: await parent.lines("root", "engine", "gone") });
        await until(async () => (await parkedMain("engine")) !== "" && (await parkedMain("gone")) !== "");
        const awaited = (repo: string): Promise<boolean> => awaitsFolder(gitDirOf(runner, repo));
        expect([await awaited("engine"), await awaited("gone")]).toEqual([true, true]);

        follower.follow({ repos: await parent.lines("root", "engine") });
        await until(async () => !(await awaited("gone")));
        expect(await awaited("engine")).toBe(true);

        await parent.branch("root", "agent/a");
        await parent.branch("engine", "agent/a");
        await pull("a", "root", "engine");
        expect(await awaited("engine")).toBe(false);
    });

    test("being fetched as a turn comes are waited for, not fetched twice", async () => {
        await parent.commit("root", { "readme.md": "hello\n" });
        await parent.branch("root", "agent/a");
        parent.lateMs = 150;
        followed().follow({ repos: await parent.lines("root") });
        await until(() => parent.asked.length > 0);
        await pull("a", "root");
        expect(askedSince()).toEqual(["root"]);
    });

    test("that cannot be fetched are said in the log, and the next word is followed all the same", async () => {
        await parent.commit("root", { "readme.md": "hello\n" });
        const warned: unknown[] = [];
        const follower = followed({ info: () => undefined, warn: (fields: unknown) => void warned.push(fields) } as typeof quiet);
        follower.follow({ repos: [{ repo: "gone", dir: "gone", mainBranch: "main", mainTip: `${"0".repeat(39)}1` }] });
        await until(() => warned.length > 0);
        expect(warned).toEqual([expect.objectContaining({ repo: "gone" })]);
        follower.follow({ repos: await parent.lines("root") });
        await until(async () => (await parkedMain("root")) !== "");
    });
});
