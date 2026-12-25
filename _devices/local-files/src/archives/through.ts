import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { archivePrefixOf, isBrowsableArchive } from "@intentic/sandbox-contract/formats/archives";
import type { WorkspaceChildren } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type Reach, resolveExisting, type Resolved, segmentsOf } from "../paths.js";
import { listChildren } from "../walk.js";
import type { Archives } from "./archives.js";
import { NoTool } from "./tools.js";
import { ArchiveError } from "./trouble.js";

// A path that goes through an archive (`drop/photos.zip/a/b.jpg`), which the editor's tree asks for once a zip or a tar is
// opened in it: led to the folder the archive was unpacked into, one archive at a time, since one inside another is a file
// of the outer one's folder. That folder is a root of its own, so nothing in the archive reads out of it.

export interface Landing {
    readonly kind: `at`;
    readonly reach: Reach;
    readonly path: string;
    /** How the way there is spelled in the window: the archives gone through, and the folders to them. */
    readonly prefix: string;
}

type Refused = Extract<Resolved, { readonly kind: `refused` }>;

interface Found {
    readonly archive: string;
    readonly abs: string;
    readonly inside: string;
}

// The first archive `path` goes through that is a file and no folder of that name; `into` counts one it ends at.
const archiveOn = async (reach: Reach, path: string, into: boolean): Promise<Found | undefined> => {
    const segments = segmentsOf(path) ?? [];
    for (const [index, name] of segments.entries()) {
        if (!isBrowsableArchive(name) || (index === segments.length - 1 && !into)) {
            continue;
        }
        const archive = segments.slice(0, index + 1).join(`/`);
        const resolved = await resolveExisting(reach, archive);
        if (resolved.kind === `found` && (await stat(resolved.abs)).isFile()) {
            return { archive, abs: resolved.abs, inside: segments.slice(index + 1).join(`/`) };
        }
    }
    return undefined;
};

/** Where `path` is really read: itself, or its place in the folder of the last archive it goes through. */
export const through = async (reach: Reach, path: string, archives: Archives, into = false): Promise<Landing | Refused> => {
    let at: Landing = { kind: `at`, reach, path, prefix: `` };
    try {
        for (let found = await archiveOn(reach, path, into); found !== undefined; found = await archiveOn(at.reach, at.path, into)) {
            at = { kind: `at`, reach: { root: await archives.folderOf(found.abs) }, path: found.inside, prefix: `${at.prefix}${found.archive}/` };
        }
        return at;
    } catch (error) {
        if (error instanceof ArchiveError || error instanceof NoTool) {
            return { kind: `refused`, why: error.message };
        }
        throw error;
    }
};

export const resolveThrough = async (reach: Reach, path: string, archives: Archives): Promise<Resolved> => {
    const at = await through(reach, path, archives);
    return at.kind === `refused` ? at : resolveExisting(at.reach, at.path);
};

/** One folder's listing, an archive's among them, each entry by its path in the window. */
export const childrenThrough = async (
    reach: Reach,
    path: string,
    depth: number | undefined,
    archives: Archives,
): Promise<WorkspaceChildren | Refused> => {
    const at = await through(reach, path, archives, true);
    if (at.kind === `refused`) {
        return at;
    }
    const { entries, hidden } = await listChildren(at.reach, at.path, depth);
    return { entries: entries.map((entry) => ({ ...entry, path: `${at.prefix}${entry.path}` })), hidden };
};

/** Whether `path` is something inside an archive, which nothing is written to: what is read there is a copy. */
export const isInArchive = (root: string, path: string): boolean =>
    archivePrefixOf(path, (prefix) => statSync(join(root, prefix), { throwIfNoEntry: false })?.isFile() === true) !== undefined;
