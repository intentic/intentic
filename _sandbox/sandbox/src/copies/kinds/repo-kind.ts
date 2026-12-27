import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { politeGit } from "@intentic/base/git";
import { IGNORED_DIRS } from "@intentic/workspace-ignore";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { convergeSharedConfig } from "../../git/remote/repo-git-dirs.js";
import { commonDirOf, gitDirOf, headBranchIn } from "../../store/git/git-dir.js";
import { freeGitDirFor } from "../../workspace/layout/git-dir-owners.js";
import { isPrivateFileName, repoGitDir, syncProjectExclude, syncRootExcludes } from "../../workspace/layout/git-layout.js";
import { discoverRepos, isValidRepoId } from "../../workspace/layout/repo-discovery.js";
import type { CopyKind, CopyListing, ListedItem } from "../kind.js";
import { exchange, isThere, wayBack, wayTo } from "./content/exchange.js";
import { borrows, hasCheckouts, holdGitStill } from "./content/git-store.js";
import { keepPrivateFiles, leftOutNext } from "./content/own-files.js";

/* A REPOSITORY, whole: its files as they stand with everything uncommitted, and its git dir with every branch, stash and
 * tag. It lands as any repository here does, its git dir on the history volume and a pointer in its folder, so the
 * daemon finds it as one it always had. Left behind: what git ignores (dependencies, build output), the checkouts of
 * conversations, and files with keys unless credentials go. */

export type RepoKindDeps = Pick<Services, "config" | "logger" | "history" | "agentWorktrees">;

const KIND = "repo";
const FILES = "worktree";
const GIT = "git";
// A changed file is compared by its content up to here, by its size and time past it.
const READ_BYTES = 8 * 1024 * 1024;

const DocumentSchema = z.object({ v: z.literal(1), left: z.array(z.string()) });
const UndoSchema = z.object({ files: z.string(), git: z.string(), made: z.array(z.string()) });

const repoOf = (id: string): string => id.slice(KIND.length + 1);

// Git's NUL-separated answers, and none where it cannot answer.
const lines = async (dir: string, args: readonly string[]): Promise<string[]> =>
    (await politeGit(dir, args)).stdout.split("\0").filter((line) => line !== "");

interface Carried {
    readonly files: ReadonlySet<string>;
    // Every folder that holds one of them.
    readonly folders: ReadonlySet<string>;
    // Repositories made inside this one, which git reports as one name: they go whole.
    readonly nested: readonly string[];
    // Files with keys that stay.
    readonly left: readonly string[];
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const carriedOf = async (dir: string, credentials: boolean): Promise<Carried> => {
    const [tracked, untracked, ignored] = await Promise.all([
        lines(dir, ["ls-files", "-z", "--cached"]),
        lines(dir, ["ls-files", "-z", "--others", "--exclude-standard"]),
        // Whole ignored folders as one name each, so none is walked.
        lines(dir, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
    ]);
    const nested = untracked.filter((path) => path.endsWith("/")).map((path) => path.slice(0, -1));
    const loose = untracked.filter((path) => !path.endsWith("/"));
    const keys = [...loose, ...ignored.filter((path) => !path.endsWith("/"))].filter((path) => isPrivateFileName(nameOf(path)));
    const files = new Set([...tracked, ...loose.filter((path) => !isPrivateFileName(nameOf(path))), ...(credentials ? keys : [])]);
    const folders = new Set<string>();
    for (const path of [...files, ...nested]) {
        for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
            const folder = path.slice(0, at);
            if (folders.has(folder)) {
                break;
            }
            folders.add(folder);
        }
    }
    return { files, folders, nested, left: credentials ? [] : keys.toSorted() };
};

const skipOf = ({ files, folders, nested }: Carried, credentials: boolean): ((path: string, isDirectory: boolean) => boolean) => {
    const inNested = (path: string): boolean => nested.some((repo) => path === repo || path.startsWith(`${repo}/`));
    return (path, isDirectory) => {
        if (inNested(path)) {
            const name = nameOf(path);
            return isDirectory ? name !== ".git" && IGNORED_DIRS.has(name) : !credentials && isPrivateFileName(name);
        }
        // A submodule is a file to git and a folder on the disk: it lands empty, for git to fill again.
        return isDirectory ? !folders.has(path) && !files.has(path) : !files.has(path);
    };
};

const contentOf = async (path: string): Promise<string> => {
    const stat = await lstat(path).catch(undefinedIfMissing);
    if (stat === undefined) {
        return "gone";
    }
    if (!stat.isFile() || stat.size > READ_BYTES) {
        return `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    }
    const digest = createHash("sha256");
    await pipeline(createReadStream(path), digest);
    return digest.digest("hex");
};

const LINKED = "It is a checkout of another repository. Copy that one.";
const BROKEN = "Its git history is not here, so there is nothing whole to copy.";
const BORROWS = "It uses another repository's history, so it can't go by itself.";
const IN_USE = "Conversations here work in their own copies of it. Archive them first, then copy it.";

export const repoKind = ({ config, logger, history, agentWorktrees }: RepoKindDeps): CopyKind => {
    const { workspaceRoot: root, historyRoot } = config;

    const standing = async (repo: string): Promise<{ readonly common?: string; readonly branch?: string; readonly blocked?: string }> => {
        const admin = await gitDirOf(join(root, repo));
        if (admin === undefined) {
            return { blocked: BROKEN };
        }
        const [common, branch] = [await commonDirOf(admin), await headBranchIn(admin)];
        const blocked = common !== admin ? LINKED : (await borrows(common)) ? BORROWS : undefined;
        return { common, ...(branch === undefined ? {} : { branch }), ...(blocked === undefined ? {} : { blocked }) };
    };

    // By its name alone, at its top: enough to say that it holds keys without walking every repository for it.
    const holdsKeys = async (repo: string): Promise<boolean> =>
        ((await readdir(join(root, repo)).catch(undefinedIfMissing)) ?? []).some(isPrivateFileName);

    const listed = async (repo: string): Promise<ListedItem> => {
        const { common, branch, blocked } = await standing(repo);
        const held = common !== undefined && (await hasCheckouts(common));
        return {
            id: `${KIND}:${repo}`,
            label: repo.slice(0, 200),
            credentials: await holdsKeys(repo),
            ...(branch === undefined ? {} : { detail: branch.slice(0, 300) }),
            ...(blocked === undefined ? {} : { blocked }),
            ...(held ? { held: IN_USE } : {}),
        };
    };

    // The same when the branches, tags, stashes and what is checked out are, and the files differ from it the same way. What
    // was fetched from a remote is not looked at: it moves by itself. Nor are the branches of conversations.
    const measure = async (id: string, { fingerprint, signal }: CopyListing): Promise<Pick<ListedItem, "bytes" | "fingerprint" | "changedAt">> => {
        const dir = join(root, repoOf(id));
        const gitDir = (await gitDirOf(dir)) ?? dir;
        const [head, refs, status, carried, counted, committed] = await Promise.all([
            headBranchIn(gitDir),
            politeGit(dir, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags", "refs/stash"]),
            lines(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=all"]),
            carriedOf(dir, true),
            politeGit(dir, ["count-objects", "-v"]),
            // no commit yet.
            politeGit(dir, ["log", "-1", "--format=%H %ct"]).catch(() => ({ stdout: "" })),
        ]);
        const own = refs.stdout.split("\n").filter((line) => line !== "" && !line.startsWith("refs/heads/agent/"));
        const changed = status.map((line) => line.slice(3)).filter((path) => !path.endsWith("/") && !isPrivateFileName(nameOf(path)));
        const contents: (readonly [string, string])[] = [];
        await mapPool(changed, 16, async (path) => {
            contents.push([path, await contentOf(join(dir, path))]);
        });
        signal.throwIfAborted();
        let bytes = 0;
        let changedAt = Number(committed.stdout.split(" ")[1] ?? 0) * 1000;
        const dirty = new Set(changed);
        await mapPool([...carried.files], 64, async (path) => {
            const stat = await lstat(join(dir, path)).catch(undefinedIfMissing);
            bytes += stat?.isFile() === true ? stat.size : 0;
            changedAt = dirty.has(path) ? Math.max(changedAt, Math.floor(stat?.mtimeMs ?? 0)) : changedAt;
        });
        // In KiB, the loose objects and the packed ones.
        for (const [, kib] of counted.stdout.matchAll(/^size(?:-pack)?: (\d+)$/gmu)) {
            bytes += Number(kib) * 1024;
        }
        return {
            bytes,
            ...(changedAt === 0 ? {} : { changedAt }),
            fingerprint: fingerprint(
                "repo/1",
                head ?? "",
                committed.stdout.split(" ")[0] ?? "",
                own.toSorted().join("\n"),
                JSON.stringify(contents.toSorted(([a], [b]) => (a < b ? -1 : 1))),
            ),
        };
    };

    const converge = async (repo: string, dir: string): Promise<void> => {
        await syncRootExcludes(historyRoot, await discoverRepos(root));
        if (await isThere(dir)) {
            await convergeSharedConfig(dir);
            await syncProjectExclude(dir);
        }
        history.notifyUserWrite();
        logger.info({ repo }, "copies: a repository was put in place");
    };

    return {
        kind: KIND,
        withoutCredentials: true,
        list: async () => await Promise.all((await discoverRepos(root)).map(listed)),
        measure,
        pack: async (id, { credentials, signal }) => {
            const repo = repoOf(id);
            const { common, blocked } = isValidRepoId(repo) ? await standing(repo) : { blocked: BROKEN };
            if (common === undefined || blocked !== undefined) {
                throw new Error(blocked);
            }
            const dir = join(root, repo);
            // On the trash's volume, which is the git dir's, and swept there should this process die.
            const still = await holdGitStill(
                common,
                join(historyRoot, "trash", `copying-${encodeURIComponent(repo)}-${randomBytes(4).toString("hex")}-${Date.now()}`),
                { credentials, signal },
            );
            try {
                const carried = await carriedOf(dir, credentials);
                return {
                    document: { v: 1, left: carried.left.slice(0, 100) } satisfies z.infer<typeof DocumentSchema>,
                    trees: [
                        { name: GIT, from: still.path, onto: "history" },
                        { name: FILES, from: dir, onto: "workspace", skip: skipOf(carried, credentials) },
                    ],
                    release: still.release,
                };
            } catch (error) {
                await still.release();
                throw error;
            }
        },
        place: async ({ id, document, tree, keep, replaces, signal }) => {
            const { left } = DocumentSchema.parse(document);
            const repo = repoOf(id);
            if (!isValidRepoId(repo)) {
                throw new Error("This is not a name for a repository here.");
            }
            const [dir, gitDir] = [join(root, repo), repoGitDir(historyRoot, repo)];
            const [keptFiles, keptGit] = [await keep("workspace"), await keep("history")];
            const [files, git] = [tree(FILES), tree(GIT)];
            const started = await isThere(join(keptGit, "parts"));
            return await agentWorktrees.withRepoLock(repo, async () => {
                if (!started) {
                    if (files === undefined || git === undefined) {
                        throw new Error("It did not arrive whole. Try again.");
                    }
                    const repos = await discoverRepos(root);
                    const around = repos.find((other) => repo.startsWith(`${other}/`) || other.startsWith(`${repo}/`));
                    if (around !== undefined) {
                        throw new Error(`${around} is a repository here, and one can't be inside another.`);
                    }
                    if (replaces !== true && ((await readdir(dir).catch(undefinedIfMissing)) ?? []).length > 0) {
                        throw new Error(`There is something at ${repo} here already.`);
                    }
                    if (await hasCheckouts(gitDir)) {
                        throw new Error(IN_USE);
                    }
                    if (!repos.includes(repo) && (await freeGitDirFor({ workspaceRoot: root, historyRoot, logger }, repos, repo)) !== undefined) {
                        throw new Error(`Another folder here still uses the git history of ${repo}.`);
                    }
                    signal.throwIfAborted();
                }
                const made = await wayTo(root, dir);
                await mkdir(join(historyRoot, "gits"), { recursive: true });
                if (files !== undefined) {
                    // Pointed at before it appears, so no one ever sees a folder that is no repository yet.
                    await writeFile(join(files, ".git"), `gitdir: ${gitDir}\n`);
                    await syncRootExcludes(historyRoot, [...new Set([...(await discoverRepos(root)), repo])]);
                }
                await exchange({
                    from: git ?? join(keptGit, "none"),
                    at: gitDir,
                    aside: join(keptGit, "before"),
                    stays: [],
                    journal: join(keptGit, "parts"),
                });
                await exchange({
                    from: files ?? join(keptFiles, "none"),
                    at: dir,
                    aside: join(keptFiles, "before"),
                    stays: [],
                    journal: join(keptFiles, "parts"),
                });
                await keepPrivateFiles(join(keptFiles, "before"), dir);
                await converge(repo, dir);
                const next = leftOutNext(left);
                return {
                    undo: { files: keptFiles, git: keptGit, made } satisfies z.infer<typeof UndoSchema>,
                    ...(next === undefined ? {} : { next }),
                };
            });
        },
        undo: async (id, undo) => {
            const { files, git, made } = UndoSchema.parse(undo);
            const repo = repoOf(id);
            const [dir, gitDir] = [join(root, repo), repoGitDir(historyRoot, repo)];
            await agentWorktrees.withRepoLock(repo, async () => {
                if (!(await isThere(join(git, "back"))) && (await hasCheckouts(gitDir))) {
                    throw new Error(`Conversations work in ${basename(repo)} already. Archive them first.`);
                }
                await exchange({ from: join(files, "before"), at: dir, aside: join(files, "after"), stays: [], journal: join(files, "back") });
                await exchange({ from: join(git, "before"), at: gitDir, aside: join(git, "after"), stays: [], journal: join(git, "back") });
                await wayBack(made);
                await converge(repo, dir);
            });
        },
    };
};
