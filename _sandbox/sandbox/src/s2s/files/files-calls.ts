import { open } from "node:fs/promises";
import { serialLock } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { fenceIntersection, foldPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { includeGlobs } from "@intentic/sandbox-contract/policy/search-globs";
import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { AuditActor, AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import {
    S2S_FILES_BYTES_MAX,
    type S2sCallAnswer,
    type S2sFileReadAnswer,
    type S2sFilesReadInput,
    type S2sFilesSearchInput,
    type S2sFilesWriteInput,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { readRegularFile } from "../../store/plain-files/regular-file.js";
import { writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { resolveWorkspacePath } from "../../workspace/files/workspace-files-paths.js";
import type { TextSearch } from "../../workspace/text-search.js";
import type { CallCaller, CallHandlers } from "../calls/call-door.js";
import { listShared, type ListingDeps } from "./files-listing.js";
import { type FilesReach, landsInside, reachOf, sharedPath } from "./files-reach.js";
import { applyWrite, type Current, planWrite } from "./files-write.js";

/* WHAT A CONTACT'S `files.*` CALLS ANSWER (2026-12-14), the sharing side, registered on the calls door, which has
 * already checked the session, the `files` grant and, for a person-scoped contact, that person on the roster above the
 * read floor. Every call works out the contact's reach afresh (files-reach.ts: the grant as it stands, the person's
 * areas as they stand), so a grant narrowed or an area edited holds from the very next call:
 * - `files.list`: every file under the readable folders, with its size and hash (files-listing.ts);
 * - `files.read`: files' bytes in order, up to S2S_FILES_BYTES_MAX an answer, each path checked first;
 * - `files.search`: this sandbox's own text search, its scope the readable folders that really lie where they say;
 * - `files.write`: changes checked whole then written, one write at a time across every contact (files-write.ts), each
 *   recorded in the audit trail under the person or the contact that made it.
 * A path is refused in words (403) when it is outside the contact's folders as spelled or as it really lands on disk. */

const SEARCH_PAGE = { hits: 200, files: 100 } as const;

export interface FilesCallDeps {
    readonly root: string;
    readonly areas: () => Promise<readonly Area[]>;
    readonly listing: ListingDeps;
    readonly textSearch: Pick<TextSearch, "find">;
    // Into the workspace's trash: a delete a person here can take back.
    readonly trash: (abs: string, path: string) => Promise<string | undefined>;
    // Files this daemon just wrote in the shared tree: the watcher, the editor's tree and history hear of them.
    readonly wrote: (absPaths: readonly string[]) => void;
    readonly audit: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
}

const NOTHING: FilesReach = { read: [], write: [] };

const refused = (status: 400 | 403 | 413, error: string): S2sCallAnswer => ({ status, body: { error } });

const nameOf = (caller: CallCaller): string => caller.row.name ?? caller.row.document.name;

type OnDisk = { readonly ok: true; readonly abs: string } | { readonly ok: false; readonly why: string };

// Where a shared path really lands: inside the workspace, outside its control plane, and still inside `folders` once
// every symlink on the way is followed.
const onDisk = async (root: string, path: string, folders: readonly string[]): Promise<OnDisk> => {
    const where = await resolveWorkspacePath(root, path);
    if (where.kind === "controlPlane") {
        return { ok: false, why: "it is the sandbox's own configuration" };
    }
    if (where.kind === "outside") {
        return { ok: false, why: "it leads outside the workspace" };
    }
    return landsInside(where.realRel, folders) ? { ok: true, abs: where.path } : { ok: false, why: "it leads outside the shared folders" };
};

const currentOf = async (abs: string): Promise<Current> => {
    const read = readRegularFile(abs, {}).then((found): Current => (found === undefined ? { kind: "folder" } : { kind: "file", bytes: found.bytes }));
    return (await read.catch(undefinedIfMissing)) ?? { kind: "absent" };
};

// One part of a file: its bytes from `offset`, at most `length` of them, with the whole file's size and hash; undefined
// when it is not there or not a file.
const readPart = async (deps: FilesCallDeps, abs: string, offset: number, length: number) => {
    const handle = await open(abs, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const stats = await handle.stat();
        if (!stats.isFile()) {
            return undefined;
        }
        const from = Math.min(offset, stats.size);
        const buffer = Buffer.alloc(Math.min(length, stats.size - from));
        const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, from);
        return { size: stats.size, sha256: await deps.listing.hashes.of(abs, stats), offset: from, bytes: buffer.subarray(0, bytesRead) };
    } finally {
        await handle.close();
    }
};

// Who the audit trail names for a contact's change: its person, at the tier the roster holds them at, or the contact.
const actorOf = (caller: CallCaller): AuditActor =>
    caller.person === undefined
        ? { kind: "system", reason: `the contact ${nameOf(caller)} (${caller.row.address})` }
        : { kind: "member", email: caller.person.email.toLowerCase(), role: caller.person.tier };

const auditWrite = (deps: FilesCallDeps, caller: CallCaller, input: S2sFilesWriteInput, outcome: AuditEvent["outcome"], why?: string): void => {
    const paths = input.changes.map((change) => change.path);
    deps.audit({
        actor: actorOf(caller),
        action: "files.write",
        target: paths.length === 1 ? (paths[0] ?? "") : `${paths.length} files`,
        outcome,
        details: {
            contact: nameOf(caller),
            address: caller.row.address,
            changes: input.changes.slice(0, 50).map((change) => `${change.op} ${change.path}`),
            ...opt("note", input.note),
            ...opt("why", why),
        },
    });
};

const reachFor = async (deps: FilesCallDeps, caller: CallCaller): Promise<FilesReach> => {
    const grant = caller.row.grants.files;
    return grant === undefined ? NOTHING : reachOf(grant, caller.row.scope, await deps.areas(), caller.person);
};

const list = async (deps: FilesCallDeps, caller: CallCaller, signal: AbortSignal): Promise<S2sCallAnswer> => {
    const reach = await reachFor(deps, caller);
    const listed = await listShared(deps.listing, reach.read, signal);
    return { status: 200, body: { folders: reach.read, writable: reach.write, files: listed.files, truncated: listed.truncated } };
};

interface LocatedRead {
    readonly path: string;
    readonly abs: string;
    readonly offset: number;
    readonly length: number | undefined;
}

// Every read's path checked before any is read: one out of reach refuses the call and reads nothing.
const locateReads = async (deps: FilesCallDeps, reads: S2sFilesReadInput["reads"], folders: readonly string[]): Promise<readonly LocatedRead[] | S2sCallAnswer> => {
    const located: LocatedRead[] = [];
    for (const read of reads) {
        const shared = sharedPath(read.path, folders);
        if (!shared.ok) {
            return refused(403, `you may not read ${read.path} here: ${shared.why}`);
        }
        const where = await onDisk(deps.root, shared.path, folders);
        if (!where.ok) {
            return refused(403, `you may not read ${read.path} here: ${where.why}`);
        }
        located.push({ path: shared.path, abs: where.abs, offset: read.offset ?? 0, length: read.length });
    }
    return located;
};

const read = async (deps: FilesCallDeps, input: S2sFilesReadInput, caller: CallCaller): Promise<S2sCallAnswer> => {
    const located = await locateReads(deps, input.reads, (await reachFor(deps, caller)).read);
    if ("status" in located) {
        return located;
    }
    const files: S2sFileReadAnswer[] = [];
    let budget = S2S_FILES_BYTES_MAX;
    for (const one of located) {
        if (budget === 0) {
            break;
        }
        const part = await readPart(deps, one.abs, one.offset, Math.min(one.length ?? budget, budget));
        if (part === undefined) {
            files.push({ path: one.path, present: false });
            continue;
        }
        budget -= part.bytes.byteLength;
        files.push({ path: one.path, present: true, size: part.size, sha256: part.sha256, offset: part.offset, data: part.bytes.toString("base64") });
    }
    return { status: 200, body: { files } };
};

const search = async (deps: FilesCallDeps, input: S2sFilesSearchInput, caller: CallCaller, signal: AbortSignal): Promise<S2sCallAnswer> => {
    const reach = await reachFor(deps, caller);
    const folder = input.folder === undefined ? undefined : foldPath(input.folder);
    if (folder === undefined && input.folder !== undefined) {
        return refused(400, `${input.folder} is not a folder inside the workspace`);
    }
    const scoped = folder === undefined || folder === "" ? reach.read : [...(fenceIntersection(reach.read, [folder]) ?? [])];
    // Only the folders that really lie where they say: a shared folder that is a symlink leading elsewhere is not searched.
    const paths: string[] = [];
    for (const path of scoped) {
        if ((await onDisk(deps.root, path, reach.read)).ok) {
            paths.push(path);
        }
    }
    const { globs, notGlobs } = includeGlobs(input.include);
    const answer = await deps.textSearch.find(
        {
            root: deps.root,
            query: input.query,
            literal: input.literal === true,
            word: input.word === true,
            caseSensitive: input.caseSensitive === true,
            ignored: false,
            paths,
            globs,
            notGlobs,
            page: SEARCH_PAGE,
            after: input.after,
        },
        signal,
    );
    return { status: 200, body: answer.result };
};

const write = async (deps: FilesCallDeps, input: S2sFilesWriteInput, caller: CallCaller): Promise<S2sCallAnswer> => {
    const reach = await reachFor(deps, caller);
    if (reach.write.length === 0) {
        auditWrite(deps, caller, input, "refused", "read-only");
        return refused(403, "this sandbox lets you read these files, not change them");
    }
    const plan = await planWrite({ locate: (path) => onDisk(deps.root, path, reach.write), current: currentOf }, reach.write, input);
    if (plan.kind === "refused") {
        auditWrite(deps, caller, input, "refused", plan.error);
        return refused(plan.status, plan.error);
    }
    if (plan.kind === "conflicts") {
        return { status: 200, body: { written: false, conflicts: plan.conflicts } };
    }
    const applied = await applyWrite({ write: writeWorkspaceFile, remove: async (abs, path) => void (await deps.trash(abs, path)) }, plan.steps);
    const done = applied.ok ? applied.files.map((file) => file.path) : applied.done;
    deps.wrote(plan.steps.filter((step) => done.includes(step.path)).map((step) => step.abs));
    deps.logger.info({ contact: caller.row.id, name: nameOf(caller), ...opt("person", caller.person?.email), files: done.length }, "contact: files changed");
    if (!applied.ok) {
        auditWrite(deps, caller, input, "failed", `${applied.failed}: ${applied.error}`);
        return { status: 500, body: { error: `wrote ${applied.done.length} of ${plan.steps.length} files, then ${applied.failed} failed: ${applied.error}` } };
    }
    auditWrite(deps, caller, input, "ok");
    return { status: 200, body: { written: true, files: applied.files } };
};

/** The `files.*` methods, over this sandbox's shared tree. */
export const filesCallHandlers = (deps: FilesCallDeps): CallHandlers => {
    // One write at a time across every contact: what one checked is what it writes over.
    const writing = serialLock();
    return {
        "files.list": async (_input, caller, signal) => list(deps, caller, signal),
        "files.read": async (input, caller) => read(deps, input, caller),
        "files.search": async (input, caller, signal) => search(deps, input, caller, signal),
        "files.write": async (input, caller) => writing(async () => write(deps, input, caller)),
    };
};
