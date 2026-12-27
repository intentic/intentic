import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { isPublicPath } from "@intentic/workspace-ignore";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { isPrivateFileName } from "../../workspace/layout/git-layout.js";
import { walkTree } from "../engine/wire/tree-index.js";
import type { CopyKind, CopyListing, ListedItem, PackedTree } from "../kind.js";
import { exchange, isThere, wayBack, wayTo } from "./content/exchange.js";
import { keepPrivateFiles, leftOutNext, leftOutOf, mayLand, type OwnFiles, ownFiles } from "./content/own-files.js";

/* FILES AND FOLDERS OF THE WORKSPACE THAT ARE IN NO REPOSITORY, each thing at its top one item, and each thing inside a
 * folder one more when that is opened. A repository inside a folder is an item of its own (repo-kind.ts): it neither goes
 * with the folder nor is moved when the folder around it is replaced or put back. */

export type FilesKindDeps = Pick<Services, "config" | "history">;

const KIND = "files";
const ID_MAX = 500;
const LABEL_MAX = 200;
const TREE = "files";

// Up to here two folders are compared by what is in their files, past it by the files' sizes and times, which a copy keeps.
const READ_BYTES = 64 * 1024 * 1024;
const READ_FILES = 5000;

const DocumentSchema = z.object({
    v: z.literal(1),
    // Files with keys that were left out.
    left: z.array(z.string()),
});

const UndoSchema = z.object({ keep: z.string(), made: z.array(z.string()) });

const pathOf = (id: string): string => id.slice(KIND.length + 1);

const reposBelow = (own: OwnFiles, path: string): string[] =>
    [...own.repos].filter((repo) => repo.startsWith(`${path}/`)).map((repo) => repo.slice(path.length + 1));

export const filesKind = ({ config, history }: FilesKindDeps): CopyKind => {
    const root = config.workspaceRoot;

    const treeOf = (own: OwnFiles, path: string, credentials: boolean): PackedTree => ({
        name: TREE,
        from: join(root, path),
        onto: "workspace",
        skip: async (below, isDirectory) => !(await own.goes(`${path}/${below}`, isDirectory, credentials)),
    });

    // Whether a folder has anything of its own beside the repositories in it.
    const holdsFiles = async (own: OwnFiles, path: string): Promise<boolean> => {
        for (const entry of (await readdir(join(root, path), { withFileTypes: true }).catch(undefinedIfMissing)) ?? []) {
            const inside = `${path}/${entry.name}`;
            if (!(await own.goes(inside, entry.isDirectory(), true))) {
                continue;
            }
            if (!entry.isDirectory() || reposBelow(own, inside).length === 0 || (await holdsFiles(own, inside))) {
                return true;
            }
        }
        return false;
    };

    const inFolder = async (folder: string, signal: AbortSignal): Promise<ListedItem[]> => {
        const own = await ownFiles(root);
        const items: ListedItem[] = [];
        for (const entry of (await readdir(join(root, folder), { withFileTypes: true }).catch(undefinedIfMissing)) ?? []) {
            signal.throwIfAborted();
            const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
            const isDirectory = entry.isDirectory();
            const id = `${KIND}:${path}`;
            if (id.length > ID_MAX || !(isDirectory || entry.isFile() || entry.isSymbolicLink()) || !(await own.goes(path, isDirectory, true))) {
                continue;
            }
            if (isDirectory && reposBelow(own, path).length > 0 && !(await holdsFiles(own, path))) {
                continue;
            }
            const stat = isDirectory ? undefined : await lstat(join(root, path)).catch(undefinedIfMissing);
            items.push({
                id,
                label: entry.name.slice(0, LABEL_MAX),
                credentials: !isDirectory && isPrivateFileName(entry.name),
                expandable: isDirectory,
                ...(stat === undefined ? {} : { bytes: stat.size, changedAt: Math.floor(stat.mtimeMs) }),
                // Served to anyone the moment it lands, so it is taken along only by hand.
                ...(isPublicPath(path) ? { detail: "Anyone with a link can read it", recommended: false } : {}),
            });
        }
        return items.toSorted((a, b) => a.label.localeCompare(b.label));
    };

    const measure = async (id: string, { fingerprint, signal }: CopyListing): Promise<Pick<ListedItem, "bytes" | "fingerprint" | "changedAt">> => {
        const path = pathOf(id);
        const own = await ownFiles(root);
        const isKeys = isPrivateFileName(path.slice(path.lastIndexOf("/") + 1));
        const files: { readonly path: string; readonly size: number; readonly mtime: number }[] = [];
        const digest = createHash("sha256");
        let [bytes, changedAt] = [0, 0];
        // A folder's files with keys count for its size and not for whether it is the same: they may have stayed behind.
        for await (const batch of walkTree(treeOf(own, path, true), signal)) {
            for (const entry of batch) {
                if (entry[0] === "f") {
                    bytes += entry[3];
                    changedAt = Math.max(changedAt, entry[4]);
                    if (isKeys || !isPrivateFileName(entry[1].slice(entry[1].lastIndexOf("/") + 1))) {
                        files.push({ path: entry[1], size: entry[3], mtime: entry[4] });
                    }
                } else if (entry[1] !== "") {
                    digest.update(JSON.stringify(entry[0] === "l" ? entry : [entry[0], entry[1]]));
                }
            }
        }
        const read = files.length <= READ_FILES && files.reduce((sum, file) => sum + file.size, 0) <= READ_BYTES;
        for (const file of files) {
            signal.throwIfAborted();
            const inside = read ? await readFile(join(root, path, file.path)).catch(undefinedIfMissing) : undefined;
            digest.update(
                JSON.stringify([
                    file.path,
                    read ? (inside === undefined ? null : createHash("sha256").update(inside).digest("hex")) : [file.size, file.mtime],
                ]),
            );
        }
        return { bytes, ...(changedAt === 0 ? {} : { changedAt }), fingerprint: fingerprint("files/1", digest.digest("hex")) };
    };

    return {
        kind: KIND,
        // Folders are shared ground: one after another.
        oneAtATime: true,
        list: async ({ signal }) => await inFolder("", signal),
        children: async (id, { signal }) => (mayLand(pathOf(id)) ? await inFolder(pathOf(id), signal) : []),
        measure,
        pack: async (id, { credentials }) => {
            const path = pathOf(id);
            const own = await ownFiles(root);
            const stat = mayLand(path) ? await lstat(join(root, path)).catch(undefinedIfMissing) : undefined;
            if (stat === undefined || !(await own.goes(path, stat.isDirectory(), credentials))) {
                throw new Error("It is not in that workspace any more.");
            }
            const left = credentials || !stat.isDirectory() ? [] : await leftOutOf(join(root, path), new Set(reposBelow(own, path)));
            return { document: { v: 1, left } satisfies z.infer<typeof DocumentSchema>, trees: [treeOf(own, path, credentials)] };
        },
        place: async ({ id, document, tree, keep, replaces, signal }) => {
            const { left } = DocumentSchema.parse(document);
            const path = pathOf(id);
            const at = join(root, path);
            const kept = await keep("workspace");
            const journal = join(kept, "parts");
            const own = await ownFiles(root);
            if (!(await isThere(journal))) {
                if (!mayLand(path)) {
                    throw new Error("This is not a place for files here.");
                }
                if ([...own.repos].some((repo) => path === repo || path.startsWith(`${repo}/`))) {
                    throw new Error("There is a repository at that place here.");
                }
                if (replaces !== true && (await isThere(at)) && (reposBelow(own, path).length === 0 || (await holdsFiles(own, path)))) {
                    throw new Error(`${path} came here since the list was read. Read it again to replace it.`);
                }
                signal.throwIfAborted();
            }
            const staged = tree(TREE);
            if (staged === undefined && !(await isThere(journal))) {
                throw new Error("It did not arrive whole. Try again.");
            }
            const made = await wayTo(root, at);
            const aside = join(kept, "before");
            await exchange({ from: staged ?? join(kept, "none"), at, aside, stays: reposBelow(own, path), journal });
            await keepPrivateFiles(aside, at);
            history.notifyUserWrite();
            const next = leftOutNext(left);
            return { undo: { keep: kept, made } satisfies z.infer<typeof UndoSchema>, ...(next === undefined ? {} : { next }) };
        },
        undo: async (id, undo) => {
            const { keep, made } = UndoSchema.parse(undo);
            const path = pathOf(id);
            await exchange({
                from: join(keep, "before"),
                at: join(root, path),
                aside: join(keep, "after"),
                // As they are now: one may have come since.
                stays: reposBelow(await ownFiles(root), path),
                journal: join(keep, "back"),
            });
            await wayBack(made);
            history.notifyUserWrite();
        },
    };
};
