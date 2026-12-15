import { type Fence, fenceAllows, fenceIntersection, foldPath, isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { S2sContactScope, S2sFilesGrant } from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import { callerEditFence, callerFence } from "../../areas/area-scope.js";

/* WHAT A CONTACT REACHES OF THE FILES THIS SANDBOX SHARES (2026-12-14), the sharing side's one rule, pure:
 * - READ: the grant's folders, met with the person's own fence here for a person-scoped contact (callerFence, what the
 *   editor's file routes hold that person to), or the grant's folders alone for a sandbox-scoped one, whose owner named
 *   them for that sandbox.
 * - WRITE: nothing unless the grant says `write`; then the grant's folders met with where the person may edit here
 *   (callerEditFence), or the grant's folders alone for a sandbox-scoped contact.
 * Always a list of folders, never "the whole workspace": the grant names at least one folder, and an intersection with
 * a named list is a named list. A person-scoped contact whose person is no longer on the roster reaches nothing (the
 * calls door refuses them first).
 *
 * A PATH a contact names is folded first, then held to that list as spelled (sharedPath) and, once on disk, as it really
 * lands (the handlers' `onDisk`), so a symlink inside a shared folder leads nowhere outside it. Never a `.git` entry,
 * never the sandbox's own configuration or outbox, whatever a grant names. */

export interface FilesReach {
    readonly read: readonly string[];
    readonly write: readonly string[];
}

const NOTHING: FilesReach = { read: [], write: [] };

// A named list met with a fence; a named list stays named, so the fallback only closes what can never happen.
const within = (folders: readonly string[], fence: Fence): string[] => [...(fenceIntersection(folders, fence) ?? [])];

// The grant's folders, folded and each once; one that does not fold (the schema already refuses it) names nothing.
const grantFolders = (grant: S2sFilesGrant): string[] => [
    ...new Set(grant.folders.flatMap((folder) => {
        const folded = foldPath(folder);
        return folded === undefined || folded === "" ? [] : [folded];
    })),
];

/** What a contact holding this grant reaches here now. `person` is the roster's row for a person-scoped contact's person. */
export const reachOf = (grant: S2sFilesGrant, scope: S2sContactScope, areas: readonly Area[], person: Caller | undefined): FilesReach => {
    const folders = grantFolders(grant);
    if (scope.kind === "sandbox") {
        return { read: folders, write: grant.write ? folders : [] };
    }
    if (person === undefined) {
        return NOTHING;
    }
    return {
        read: within(folders, callerFence(areas, person)),
        write: grant.write ? within(folders, callerEditFence(areas, person)) : [],
    };
};

export type SharedPath = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly why: string };

const GIT_DIR = ".git";

/**
 * A path a contact named, as this sandbox may let it reach: folded, never a `.git` entry, never the sandbox's own
 * configuration or outbox, and inside `folders`. Said as the contact spelled it.
 */
export const sharedPath = (raw: string, folders: readonly string[]): SharedPath => {
    const path = foldPath(raw);
    if (path === undefined || path === "") {
        return { ok: false, why: `${raw} is not a path inside the shared folders` };
    }
    if (path.split("/").includes(GIT_DIR)) {
        return { ok: false, why: `${raw} is inside a repository's own .git` };
    }
    if (isSandboxPath(path)) {
        return { ok: false, why: `${raw} is the sandbox's own configuration` };
    }
    if (!fenceAllows(folders, path)) {
        return { ok: false, why: folders.length === 0 ? `no folder here is shared with you for this, so ${raw} is out of reach` : `${raw} is outside the shared folders (${folders.join(", ")})` };
    }
    return { ok: true, path };
};

/** Whether where a path really lands on disk (`realRel`, root-relative) is still one the contact may reach. */
export const landsInside = (realRel: string, folders: readonly string[]): boolean => {
    const real = foldPath(realRel);
    return real !== undefined && real !== "" && !real.split("/").includes(GIT_DIR) && !isSandboxPath(real) && fenceAllows(folders, real);
};
