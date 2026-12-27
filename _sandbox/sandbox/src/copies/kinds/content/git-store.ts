import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { politeGit } from "@intentic/base/git";

/* A REPOSITORY'S GIT DIR HELD STILL while another sandbox reads it: agents commit in it, and git packs and drops objects
 * whenever it likes. What moves (refs, the index, the config) is copied first and the objects are linked after it, loose
 * ones before packs, so every object a ref names is in what goes, whichever way git moved it meanwhile. The links cost no
 * room, whatever the repository weighs. */

// Of this sandbox alone: the conversations' own checkouts, a running git's marks, and what a tool keeps beside them.
const STAYS: ReadonlySet<string> = new Set(["worktrees", "gc.pid", ".turbo", "gitdir"]);
// The order they are read in; what is not named goes between the refs and the objects. A ref being packed is in one of the
// first two at any moment, read this way round.
const FIRST = ["refs", "packed-refs"];
const LAST = "objects";

const inOrder = (names: readonly string[], first: readonly string[], last: readonly string[]): string[] => {
    const rank = (name: string): number =>
        first.includes(name) ? first.indexOf(name) - first.length : last.includes(name) ? 1 + last.indexOf(name) : 0;
    return names.toSorted((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
};

const OBJECTS = /(?:^|\/)objects\//u;
// A person's name and password, or a token in their place, in a web address.
const IN_ADDRESS = /(https?:\/\/)[^@\s/"']+@/giu;
const HEADERS = /^[ \t]*extraheader[ \t]*=.*\n?/gimu;
// Where git writes such an address down.
const NAMES_ADDRESSES = /^(?:.*\/)?(?:config|config\.worktree|FETCH_HEAD)$|(?:^|\/)logs\//u;

/** A git file's text without the keys it may name. */
const withoutKeys = (text: string): string => text.replace(IN_ADDRESS, "$1").replace(HEADERS, "");

export interface StillGit {
    readonly path: string;
    readonly release: () => Promise<void>;
}

export const holdGitStill = async (
    gitDir: string,
    into: string,
    options: { readonly credentials: boolean; readonly signal: AbortSignal },
): Promise<StillGit> => {
    const { credentials, signal } = options;

    const file = async (from: string, to: string, rel: string): Promise<void> => {
        if (OBJECTS.test(rel)) {
            // Named by what is in them, so never written to again.
            await link(from, to).catch(async (error: unknown) => {
                if (!["EXDEV", "EPERM", "EMLINK", "EOPNOTSUPP"].includes(errnoCode(error) ?? "")) {
                    throw error;
                }
                await copyFile(from, to, constants.COPYFILE_FICLONE);
            });
        } else if (!credentials && NAMES_ADDRESSES.test(rel)) {
            await writeFile(to, withoutKeys(await readFile(from, "utf8")), { mode: 0o600 });
        } else {
            await copyFile(from, to, constants.COPYFILE_FICLONE);
        }
    };

    // Answers how many files went away while the folder was read.
    const folder = async (from: string, to: string, rel: string): Promise<number> => {
        signal.throwIfAborted();
        await mkdir(to, { recursive: true, mode: 0o700 });
        const names = (await readdir(from, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
        const byName = new Map(names.map((name) => [name.name, name]));
        const ordered =
            rel === ""
                ? inOrder([...byName.keys()], FIRST, [LAST])
                : /(?:^|\/)objects$/u.test(rel)
                  ? inOrder([...byName.keys()], [], ["pack"])
                  : [...byName.keys()];
        let vanished = 0;
        for (const name of ordered) {
            const entry = byName.get(name);
            const [source, target, path] = [join(from, name), join(to, name), rel === "" ? name : `${rel}/${name}`];
            if (entry === undefined || (rel === "" && STAYS.has(name)) || name.endsWith(".lock") || name.startsWith("tmp_")) {
                continue;
            }
            if (entry.isDirectory()) {
                vanished += await folder(source, target, path);
                continue;
            }
            try {
                if (entry.isSymbolicLink()) {
                    await symlink(await readlink(source), target);
                } else if (entry.isFile()) {
                    await file(source, target, path);
                }
            } catch (error) {
                const code = errnoCode(error);
                if (code === "ENOENT") {
                    vanished += 1;
                } else if (code !== "EEXIST") {
                    throw error;
                }
            }
        }
        return vanished;
    };

    const release = async (): Promise<void> => await rm(into, { recursive: true, force: true });
    try {
        await folder(gitDir, into, "");
        // Objects that went while they were read are in a pack written before that: read until none does.
        for (let tries = 0; tries < 5 && (await folder(join(gitDir, LAST), join(into, LAST), LAST)) > 0; tries += 1) {
            // again.
        }
        // Where the files are, as this sandbox knows it.
        await politeGit(into, ["config", "--file", join(into, "config"), "--unset-all", "core.worktree"]).catch(() => undefined);
        await politeGit(into, ["config", "--file", join(into, "config"), "core.bare", "false"]);
        return { path: into, release };
    } catch (error) {
        await release();
        throw error;
    }
};

/** Whether conversations stand in checkouts of their own on this git dir, which would lose it. */
export const hasCheckouts = async (gitDir: string): Promise<boolean> =>
    ((await readdir(join(gitDir, "worktrees")).catch(undefinedIfMissing)) ?? []).length > 0;

/** Whether it leans on another repository's objects. */
export const borrows = async (commonDir: string): Promise<boolean> =>
    (await lstat(join(commonDir, "objects/info/alternates")).catch(undefinedIfMissing)) !== undefined;
