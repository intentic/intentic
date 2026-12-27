import { constants } from "node:fs";
import { copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import { STATE_DIR } from "@intentic/constants";
import { createIgnoreScope, IGNORED_DIRS, type IgnoreScope, isReferencePath } from "@intentic/workspace-ignore";
import { carries, workspacePortability } from "../../../portability/classify.js";
import { isPrivateFileName } from "../../../workspace/layout/git-layout.js";
import { discoverRepos } from "../../../workspace/layout/repo-discovery.js";
import type { Placed } from "../../kind.js";

// WHAT OF THE WORKSPACE IS A PERSON'S OWN FILES, outside every repository: what a bundle carries (portability/classify.ts,
// the workspace's own .gitignore, no dependencies and no build output), less what other kinds copy.

// At the top of the workspace: the daemon's state, git's, and the instructions and skills agents read, which are kinds of
// their own.
const OTHERS: ReadonlySet<string> = new Set([STATE_DIR, ".git", ".agents", ".claude", "AGENTS.md", "CLAUDE.md"]);

/** Whether a path another sandbox names may be written here: plainly inside the workspace, and none of what is not a person's own files. */
export const mayLand = (path: string): boolean => {
    const parts = path.split("/");
    return (
        !path.includes("\0") &&
        parts.every((part) => !["", ".", "..", ".git"].includes(part)) &&
        !OTHERS.has(parts[0] ?? "") &&
        !isReferencePath(path) &&
        carries(workspacePortability(path), true)
    );
};

export interface OwnFiles {
    // Repositories by their paths in the workspace.
    readonly repos: ReadonlySet<string>;
    // Whether the thing at a workspace path goes with a copy that takes keys along, or not.
    readonly goes: (path: string, isDirectory: boolean, credentials: boolean) => Promise<boolean>;
}

export const ownFiles = async (root: string): Promise<OwnFiles> => {
    const repos = new Set(await discoverRepos(root));
    // The ignore rules in force inside a folder, each read once.
    const scopes = new Map<string, Promise<IgnoreScope>>();
    const scopeIn = (folder: string): Promise<IgnoreScope> => {
        const held = scopes.get(folder);
        if (held !== undefined) {
            return held;
        }
        const scope = (async () =>
            (await (folder === "" ? createIgnoreScope() : scopeIn(folder.slice(0, Math.max(folder.lastIndexOf("/"), 0))))).descend(
                join(root, folder),
                folder,
            ))();
        scopes.set(folder, scope);
        return scope;
    };
    return {
        repos,
        goes: async (path, isDirectory, credentials) => {
            const at = path.lastIndexOf("/");
            const [folder, name] = [path.slice(0, Math.max(at, 0)), path.slice(at + 1)];
            if ((folder === "" && OTHERS.has(name)) || repos.has(path) || !carries(workspacePortability(path), credentials)) {
                return false;
            }
            if (!isDirectory && isPrivateFileName(name)) {
                // Ignored by git nearly always, and still a person's: it goes where keys do.
                return credentials;
            }
            return !(await scopeIn(folder)).isIgnored(name, path, isDirectory);
        },
    };
};

// Every file of a private name below a folder, by its path in it, without entering what holds none of anyone's own.
const privateFilesIn = async (folder: string, stays: ReadonlySet<string>): Promise<string[]> => {
    const found: string[] = [];
    const enter = async (rel: string): Promise<void> => {
        for (const entry of (await readdir(join(folder, rel), { withFileTypes: true }).catch(undefinedIfMissing)) ?? []) {
            const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory()) {
                if (!IGNORED_DIRS.has(entry.name) && !stays.has(path)) {
                    await enter(path);
                }
            } else if (entry.isFile() && isPrivateFileName(entry.name)) {
                found.push(path);
            }
        }
    };
    await enter("");
    // A disk lists a folder in any order, and the first few are named to a person.
    return found.toSorted();
};

const NAMED_MAX = 4;

/** The files with keys that are left out of a folder, for whoever sets them up again on the other side. */
export const leftOutOf = async (folder: string, stays: ReadonlySet<string>): Promise<string[]> => (await privateFilesIn(folder, stays)).slice(0, 100);

export const leftOutNext = (left: readonly string[]): Placed["next"] =>
    left.length === 0
        ? undefined
        : {
              kind: "add-credential",
              note: `${plural(left.length, "file")} with keys stayed: ${left.slice(0, NAMED_MAX).join(", ")}${left.length > NAMED_MAX ? ", …" : ""}`.slice(
                  0,
                  300,
              ),
          };

/**
 * The private files of a folder that was replaced, put into the one that took its place where that has none: no copy brings
 * a machine's own keys unless asked, so the ones it had go on working. Copied, since what was replaced is kept whole.
 */
export const keepPrivateFiles = async (before: string, now: string): Promise<void> => {
    for (const path of await privateFilesIn(before, new Set())) {
        await copyFile(join(before, path), join(now, path), constants.COPYFILE_EXCL).catch((error: unknown) => {
            // It brought its own, or has no such folder any more.
            if (!["EEXIST", "ENOENT", "ENOTDIR"].includes(errnoCode(error) ?? "")) {
                throw error;
            }
        });
    }
};
