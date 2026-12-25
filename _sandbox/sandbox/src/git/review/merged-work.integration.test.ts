import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import { defaultGit } from "@intentic/base/git";
import { withOwnEditsTrailer, withTrailers } from "../../git-identity.js";
import { createMergedWork } from "./merged-work.js";

const roots: string[] = [];
const git = (dir: string, ...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
afterEach(() => {
    for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

const warned: object[] = [];
const logger = { warn: (row: object) => void warned.push(row) } as unknown as Parameters<typeof createMergedWork>[0];
beforeEach(() => warned.splice(0));

const repoAt = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "merged-work-"));
    roots.push(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "intentic");
    git(dir, "config", "user.email", "agent@intentic.dev");
    return dir;
};

const commit = (dir: string, at: number, message: string, files: Readonly<Record<string, string>>, author = "Ada <ada@example.com>"): string => {
    for (const [path, body] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), body);
    }
    git(dir, "add", "-A");
    execFileSync("git", ["commit", "-qm", message, "--author", author], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: `${at} +0000`, GIT_COMMITTER_DATE: `${at} +0000` } });
    return git(dir, "rev-parse", "HEAD");
};

const sessionOf = (id: string) => (id === "hidden" ? undefined : { id, title: `Title of ${id}` });
const DAY = 1_790_000_000;

test("lists what each commit says of itself, newest first across repositories", async () => {
    const [web, api] = [repoAt(), repoAt()];
    const first = commit(web, DAY, "Scaffold the shop", { "a.txt": "one\n" });
    const landed = commit(
        web,
        DAY + 20,
        withTrailers("feat(cart)!: keep the cart", ["Release-Note: Your cart is kept between visits.", "Breaking-Note: The old cart link is gone.", "Conversation-Id: c1", "Conversation-Id: hidden"]),
        { "a.txt": "one\ntwo\n", "pnpm-lock.yaml": "x\n".repeat(400) },
    );
    git(web, "tag", "v1.0.0");
    const bump = commit(api, DAY + 10, "chore: bump hono", { "b.txt": "b\n" }, "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>");

    const read = createMergedWork(logger);
    const repos = [{ repo: "web", dir: web }, { repo: "api", dir: api }];
    const { commits, hasMore } = await read({ repos, sessionOf });

    expect(hasMore).toBe(false);
    expect(commits).toEqual([
        {
            repo: "web",
            sha: landed,
            at: (DAY + 20) * 1000,
            subject: "feat(cart)!: keep the cart",
            author: "Ada",
            note: "Your cart is kept between visits.",
            breaking: "The old cart link is gone.",
            tags: ["v1.0.0"],
            // The lockfile is one of the files and none of the lines.
            files: 2,
            additions: 1,
            deletions: 0,
            sessions: [{ id: "c1", title: "Title of c1" }],
        },
        { repo: "api", sha: bump, at: (DAY + 10) * 1000, subject: "chore: bump hono", author: "dependabot[bot]", bot: true, files: 1, additions: 1, deletions: 0, sessions: [] },
        { repo: "web", sha: first, at: DAY * 1000, subject: "Scaffold the shop", author: "Ada", files: 1, additions: 1, deletions: 0, sessions: [] },
    ]);
    expect(await read({ repos, limit: 2, sessionOf })).toEqual({ commits: commits.slice(0, 2), hasMore: true });
});

test("says which commits are the owner's own edits, apart from the sandbox's housekeeping", async () => {
    const dir = repoAt();
    const sandbox = "intentic <agent@intentic.dev>";
    commit(dir, DAY, "Settings: agent settings", { "a.json": "{}\n" }, sandbox);
    commit(dir, DAY + 1, withOwnEditsTrailer("Edit notes.md"), { "notes.md": "mine\n" }, sandbox);
    const { commits } = await createMergedWork(logger)({ repos: [{ repo: "root", dir }], sessionOf });
    expect(commits.map(({ subject, own, author }) => [subject, own, author])).toEqual([
        ["Edit notes.md", true, undefined],
        ["Settings: agent settings", undefined, undefined],
    ]);
});

test("leaves out work still on a branch and the merge that brings it in, and names what a revert takes back", async () => {
    const dir = repoAt();
    commit(dir, DAY, "Scaffold", { "a.txt": "a\n" });
    git(dir, "checkout", "-qb", "feature");
    const work = commit(dir, DAY + 1, "Add b", { "b.txt": "b\n" });
    git(dir, "checkout", "-q", "main");
    const read = createMergedWork(logger);
    const subjects = async () => (await read({ repos: [{ repo: "root", dir }], sessionOf })).commits.map((each) => each.subject);
    expect(await subjects()).toEqual(["Scaffold"]);

    git(dir, "merge", "-q", "--no-ff", "-m", "Merge branch 'feature'", "feature");
    expect((await subjects()).toSorted()).toEqual(["Add b", "Scaffold"]);

    git(dir, "revert", "--no-edit", work);
    const [newest] = (await read({ repos: [{ repo: "root", dir }], sessionOf })).commits;
    expect(newest?.reverts).toBe(work);
});

test("counts a commit's lines once, and answers the others when one repository has no history", async () => {
    const [dir, empty] = [repoAt(), repoAt()];
    commit(dir, DAY, "One", { "a.txt": "a\n" });
    const counted: string[][] = [];
    const counting: GitRunner = (at, args, env) => {
        if (args.includes("--numstat")) {
            counted.push(args.filter((arg) => /^[0-9a-f]{40}$/u.test(arg)));
        }
        return defaultGit(at, args, env);
    };
    const read = createMergedWork(logger, counting);
    const repos = [{ repo: "root", dir }, { repo: "empty", dir: empty }];
    expect((await read({ repos, sessionOf })).commits).toHaveLength(1);
    expect(warned).toEqual([expect.objectContaining({ repo: "empty" })]);

    const second = commit(dir, DAY + 1, "Two", { "b.txt": "b\n" });
    expect((await read({ repos, sessionOf })).commits.map((each) => each.files)).toEqual([1, 1]);
    expect(counted[1]).toEqual([second]);
    expect(counted).toHaveLength(2);
});
