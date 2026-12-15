import { errorMessage } from "@intentic/base/errors";
import { createHash } from "node:crypto";
import { isUtf8 } from "@intentic/base/utf8-text";
import {
    S2S_FILES_BYTES_MAX,
    type S2sFileChange,
    type S2sFileConflict,
    type S2sFilesWriteInput,
} from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import { sharedPath } from "./files-reach.js";

/* A CONTACT'S CHANGES TO THE SHARED FILES (2026-12-14), the sharing side: planned whole, then written.
 *
 * PLANNING reads what every named file holds now and checks each change against it: a create finds nothing there, a
 * replace or a delete finds exactly the `base` it was made from, and an edit finds each `old` text once (or, with `all`,
 * at least once) in the text as the edits before it left it. One change that does not hold, and nothing is written: the
 * answer lists every one that did not, with what the file holds now, so the caller re-reads and tries again. A path
 * outside where the contact may write, named twice, or past the byte cap refuses the whole call in words.
 *
 * WRITING goes one file at a time, each whole (writeWorkspaceFile stages and renames), deletes into the trash; the
 * check and the writes run under one lock (files-calls.ts), so two contacts' changes never interleave between them. A
 * write the disk refuses midway is said with how many went before it. */

// Text past this is not edited by text in one call: a caller replaces it whole.
const EDIT_MAX_BYTES = 8 * 1024 * 1024;

export type Current = { readonly kind: "file"; readonly bytes: Buffer } | { readonly kind: "absent" } | { readonly kind: "folder" };

export interface PlanDeps {
    // Where a shared path really lands on disk when the contact may write it there, or why not (a symlink leading out).
    readonly locate: (path: string) => Promise<{ readonly ok: true; readonly abs: string } | { readonly ok: false; readonly why: string }>;
    readonly current: (abs: string) => Promise<Current>;
}

export interface WriteStep {
    readonly path: string;
    readonly abs: string;
    // The new bytes; null for a delete.
    readonly next: Buffer | null;
}

export type WritePlan =
    | { readonly kind: "refused"; readonly status: 400 | 403 | 413; readonly error: string }
    | { readonly kind: "conflicts"; readonly conflicts: readonly S2sFileConflict[] }
    | { readonly kind: "planned"; readonly steps: readonly WriteStep[] };

export const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// Base64 as Buffer writes it, padding included: anything else (a stray character Buffer would skip) is refused rather
// than written as something the caller did not send.
const decoded = (data: string): Buffer | undefined => {
    const bytes = Buffer.from(data, "base64");
    return bytes.toString("base64") === data ? bytes : undefined;
};

// Every occurrence of `needle` in `text`, not overlapping, up to `limit` of them.
const occurrences = (text: string, needle: string, limit: number): number => {
    let found = 0;
    for (let at = text.indexOf(needle); at !== -1 && found < limit; at = text.indexOf(needle, at + needle.length)) {
        found += 1;
    }
    return found;
};

type EditOutcome = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: "edit-missing" | "edit-ambiguous"; readonly edit: number };

/** Edits applied in order, each to the text the ones before it left. */
export const applyEdits = (text: string, edits: Extract<S2sFileChange, { op: "edit" }>["edits"]): EditOutcome => {
    let current = text;
    for (const [index, edit] of edits.entries()) {
        const found = occurrences(current, edit.old, edit.all === true ? Number.POSITIVE_INFINITY : 2);
        if (found === 0) {
            return { ok: false, reason: "edit-missing", edit: index };
        }
        if (found > 1 && edit.all !== true) {
            return { ok: false, reason: "edit-ambiguous", edit: index };
        }
        // split/join rather than replace(): replace() reads `$&` and its kin in the new text as patterns.
        current = edit.all === true ? current.split(edit.old).join(edit.new) : current.replace(edit.old, () => edit.new);
    }
    return { ok: true, text: current };
};

type Checked = { readonly step: WriteStep } | { readonly conflict: S2sFileConflict } | { readonly refused: Extract<WritePlan, { readonly kind: "refused" }> };

const tooLargeToEdit = (path: string): Checked => ({
    refused: { kind: "refused", status: 413, error: `${path} is over ${EDIT_MAX_BYTES / 1024 / 1024} MB: replace it whole rather than edit it` },
});

// One change against what its file holds now.
const check = (change: S2sFileChange, path: string, abs: string, current: Current, data: Buffer | undefined): Checked => {
    const held = current.kind === "file" ? sha256Of(current.bytes) : undefined;
    const conflict = (reason: S2sFileConflict["reason"], edit?: number): Checked => ({
        conflict: { path, reason, ...opt("sha256", held), ...opt("edit", edit) },
    });
    switch (change.op) {
        case "create":
            return current.kind === "absent" ? { step: { path, abs, next: data ?? Buffer.alloc(0) } } : conflict("exists");
        case "replace":
        case "delete":
            if (current.kind !== "file") {
                return conflict("missing");
            }
            if (held !== change.base) {
                return conflict("changed");
            }
            return { step: { path, abs, next: change.op === "delete" ? null : (data ?? Buffer.alloc(0)) } };
        case "edit": {
            if (current.kind !== "file") {
                return conflict("missing");
            }
            if (current.bytes.byteLength > EDIT_MAX_BYTES) {
                return tooLargeToEdit(path);
            }
            if (!isUtf8(current.bytes)) {
                return conflict("not-text");
            }
            const edited = applyEdits(current.bytes.toString("utf8"), change.edits);
            return edited.ok ? { step: { path, abs, next: Buffer.from(edited.text, "utf8") } } : conflict(edited.reason, edited.edit);
        }
    }
};

type Refusal = Extract<WritePlan, { kind: "refused" }>;

interface Located {
    readonly change: S2sFileChange;
    readonly path: string;
    readonly abs: string;
    readonly data: Buffer | undefined;
}

// One change's path, as the contact may write it and as it lands on disk, and its bytes decoded.
const locate = async (deps: PlanDeps, writable: readonly string[], change: S2sFileChange): Promise<Located | Refusal> => {
    const shared = sharedPath(change.path, writable);
    if (!shared.ok) {
        return { kind: "refused", status: 403, error: `you may not change ${change.path} here: ${shared.why}` };
    }
    const carries = change.op === "create" || change.op === "replace";
    const data = carries ? decoded(change.data) : undefined;
    if (carries && data === undefined) {
        return { kind: "refused", status: 400, error: `${shared.path}: its data is not base64` };
    }
    const where = await deps.locate(shared.path);
    return where.ok ? { change, path: shared.path, abs: where.abs, data } : { kind: "refused", status: 403, error: `you may not change ${shared.path} here: ${where.why}` };
};

// Every change located: each file once, the bytes within the cap.
const locateAll = async (deps: PlanDeps, writable: readonly string[], input: S2sFilesWriteInput): Promise<readonly Located[] | Refusal> => {
    const located: Located[] = [];
    for (const change of input.changes) {
        const one = await locate(deps, writable, change);
        if ("kind" in one) {
            return one;
        }
        if (located.some((other) => other.path === one.path)) {
            return { kind: "refused", status: 400, error: `${one.path} is named twice: one change per file` };
        }
        located.push(one);
    }
    const bytes = located.reduce((sum, one) => sum + (one.data?.byteLength ?? 0), 0);
    return bytes > S2S_FILES_BYTES_MAX
        ? { kind: "refused", status: 413, error: `one call carries at most ${S2S_FILES_BYTES_MAX / 1024 / 1024} MB of file content: split the changes` }
        : located;
};

/** Every change checked against what its file holds now: the steps to write, every change that does not hold, or a refusal. */
export const planWrite = async (deps: PlanDeps, writable: readonly string[], input: S2sFilesWriteInput): Promise<WritePlan> => {
    const located = await locateAll(deps, writable, input);
    if ("kind" in located) {
        return located;
    }
    const steps: WriteStep[] = [];
    const conflicts: S2sFileConflict[] = [];
    for (const { change, path, abs, data } of located) {
        const checked = check(change, path, abs, await deps.current(abs), data);
        if ("refused" in checked) {
            return checked.refused;
        }
        if ("conflict" in checked) {
            conflicts.push(checked.conflict);
        } else {
            steps.push(checked.step);
        }
    }
    return conflicts.length > 0 ? { kind: "conflicts", conflicts } : { kind: "planned", steps };
};

export interface ApplyDeps {
    readonly write: (abs: string, bytes: Buffer) => Promise<void>;
    // Into the trash, so a person here can take it back.
    readonly remove: (abs: string, path: string) => Promise<void>;
}

export type Applied =
    | { readonly ok: true; readonly files: readonly { readonly path: string; readonly sha256: string | null }[] }
    | { readonly ok: false; readonly done: readonly string[]; readonly failed: string; readonly error: string };

/** The planned steps written in order, each whole; a failure stops there and says what went before it. */
export const applyWrite = async (deps: ApplyDeps, steps: readonly WriteStep[]): Promise<Applied> => {
    const done: { readonly path: string; readonly sha256: string | null }[] = [];
    for (const step of steps) {
        try {
            if (step.next === null) {
                await deps.remove(step.abs, step.path);
            } else {
                await deps.write(step.abs, step.next);
            }
        } catch (error) {
            return { ok: false, done: done.map((file) => file.path), failed: step.path, error: errorMessage(error) };
        }
        done.push({ path: step.path, sha256: step.next === null ? null : sha256Of(step.next) });
    }
    return { ok: true, files: done };
};
