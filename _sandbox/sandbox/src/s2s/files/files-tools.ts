import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { S2S_FILES_CHANGES_MAX, S2S_FILES_EDITS_MAX, S2S_FILES_NOTE_MAX, type S2sFileChange, type S2sFileReadAnswer, type S2sMirrorStatus } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { sdk } from "../../engines/claude-sdk.js";
import { opt } from "../../opt.js";
import type { ContactToolGroup, MountedContact } from "../contacts/contact-mounts.js";

/* A CONTACT'S FILES TOOLS (2026-12-14), the mirroring side: the third group of a contact's tool server
 * (s2s/contacts/contact-mounts.ts), for a contact that says it shares files with this sandbox (`theirGrants.files`).
 * - `search_files` and `read_files` reach the files over there, by call: always current, and the way in for files kept
 *   from this sandbox's disk (a mirror `held-back`, or `too-large`);
 * - `change_files`, where the grant says `write`: changes sent over, checked whole against what the files hold there
 *   now (each against the hash it was read at), then the mirror synced, so the copy here shows them at once;
 * - `sync_files`: the mirror synced now.
 * Reading the mirror itself (refs/mirrors/<name>) needs no tool: it is files, for grep, cat and anything else. */

type ToolAnswer = { content: { type: "text"; text: string }[] };

const answer = <Payload extends object>(payload: Payload): ToolAnswer => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

const CallExtraSchema = z.object({ signal: z.instanceof(AbortSignal) });

// How much of a file one read shows: a longer one reads on from `offset`.
const READ_SHOWN = 100_000;
const READS_MAX = 20;

// The path as the sharing sandbox names it: one given as the mirror's copy (refs/mirrors/<name>/…) is read past its folder.
const farPath = (status: S2sMirrorStatus | undefined, path: string): string => {
    const trimmed = path.replace(/^\.\//u, "");
    const dir = status?.dir;
    return dir !== undefined && trimmed.startsWith(`${dir}/`) ? trimmed.slice(dir.length + 1) : trimmed;
};

// Where the copy here is, in a line for a tool's description.
const copyLine = (status: S2sMirrorStatus | undefined): string => {
    if (status?.state === "held-back") {
        return "They are not copied into this sandbox (they are one person's to read, and that person does not own it): read them with read_files.";
    }
    return status?.dir === undefined
        ? "A read-only copy is kept here under refs/mirrors once it first syncs (sync_files)."
        : `A read-only copy is kept here at ${status.dir}, as of its last sync: read and grep it directly for anything heavier; never edit it, since a sync puts it back.`;
};

// A part of a file as the model reads it: text, or a word that it is not.
const shown = (read: S2sFileReadAnswer) => {
    if (!read.present) {
        return { path: read.path, present: false };
    }
    const bytes = Buffer.from(read.data, "base64");
    const end = read.offset + bytes.length;
    const more = end < read.size ? `${read.size - end} bytes more: read again with offset ${end}` : undefined;
    // A NUL byte is no text file's: such a file is named, not shown.
    const text = bytes.includes(0) ? undefined : bytes.toString("utf8");
    return { path: read.path, size: read.size, sha256: read.sha256, offset: read.offset, ...opt("text", text), ...opt("binary", text === undefined ? true : undefined), ...opt("more", more) };
};

const searchTool = (contact: MountedContact, words: string) =>
    sdk().tool(
        "search_files",
        `Search the files ${words}, over there with its own text search: matching lines with their paths, a page at a time. ${copyLine(contact.mirror.status())}`,
        {
            query: z.string().min(2).max(512).describe("Plain words, or a regular expression unless `literal`."),
            folder: z.string().max(512).optional().describe("Only inside this folder, as the sharing sandbox names it."),
            literal: z.boolean().optional(),
            word: z.boolean().optional().describe("Whole words only."),
            caseSensitive: z.boolean().optional(),
            include: z.string().max(512).optional().describe("Files to include: comma-separated globs, a leading ! excludes."),
            after: z.string().max(400).optional().describe("The cursor the previous page answered, to read on."),
        },
        async (input, extra) => {
            const found = await contact.call("files.search", { ...input, ...opt("folder", input.folder === undefined ? undefined : farPath(contact.mirror.status(), input.folder)) }, CallExtraSchema.safeParse(extra).data?.signal);
            return found.ok ? answer({ ok: true, ...found.value }) : answer({ ok: false, message: found.message });
        },
        { annotations: toolAnnotations("read") },
    );

const readTool = (contact: MountedContact, words: string) =>
    sdk().tool(
        "read_files",
        `Read files ${words}, as they are over there now, with each one's sha256 (what change_files takes as \`base\`). A long file reads on from \`offset\`.`,
        {
            reads: z
                .array(
                    z.object({
                        path: z.string().min(1).describe("As the sharing sandbox names it (or the copy's path under refs/mirrors)."),
                        offset: z.number().int().nonnegative().optional().describe("Where to start, in bytes."),
                    }),
                )
                .min(1)
                .max(READS_MAX),
        },
        async ({ reads }, extra) => {
            const status = contact.mirror.status();
            const read = await contact.call("files.read", { reads: reads.map((one) => ({ path: farPath(status, one.path), ...opt("offset", one.offset), length: READ_SHOWN })) }, CallExtraSchema.safeParse(extra).data?.signal);
            return read.ok ? answer({ ok: true, files: read.value.files.map(shown) }) : answer({ ok: false, message: read.message });
        },
        { annotations: toolAnnotations("read") },
    );

const Sha256 = z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .describe("The sha256 the file held when you read it: read_files' sha256, or `sha256sum` of the copy here.");

const ChangeSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("create"), path: z.string().min(1), content: z.string().describe("The new file's text.") }),
    z.object({ op: z.literal("replace"), path: z.string().min(1), base: Sha256, content: z.string().describe("The whole file's new text.") }),
    z.object({
        op: z.literal("edit"),
        path: z.string().min(1),
        edits: z
            .array(z.object({ old: z.string().min(1).describe("Text the file holds now, exactly once unless `all`."), new: z.string(), all: z.boolean().optional() }))
            .min(1)
            .max(S2S_FILES_EDITS_MAX),
    }),
    z.object({ op: z.literal("delete"), path: z.string().min(1), base: Sha256 }),
]);

// A change as the tool takes it, as the call carries it: text as base64, the path as the sharing sandbox names it.
const wireChange = (status: S2sMirrorStatus | undefined, change: z.infer<typeof ChangeSchema>): S2sFileChange => {
    const path = farPath(status, change.path);
    switch (change.op) {
        case "create":
            return { op: "create", path, data: Buffer.from(change.content, "utf8").toString("base64") };
        case "replace":
            return { op: "replace", path, base: change.base, data: Buffer.from(change.content, "utf8").toString("base64") };
        case "edit":
            return { op: "edit", path, edits: change.edits };
        case "delete":
            return { op: "delete", path, base: change.base };
    }
};

const changeTool = (contact: MountedContact, words: string) =>
    sdk().tool(
        "change_files",
        `Change files ${words}: create, replace, edit or delete, all checked together against what they hold over there now ` +
            "and written only if every one still applies, so a file someone changed since you read it is never overwritten. " +
            "Edit by exact text; replace or delete name the sha256 you read the file at. A delete goes to that sandbox's trash. " +
            "On success the copy here is synced at once. On conflicts nothing was written: read the files again and redo the changes.",
        {
            changes: z.array(ChangeSchema).min(1).max(S2S_FILES_CHANGES_MAX).describe("Each file once."),
            note: z.string().max(S2S_FILES_NOTE_MAX).optional().describe("Why, in a line: kept with the change in that sandbox's audit trail."),
        },
        async ({ changes, note }, extra) => {
            const status = contact.mirror.status();
            const wrote = await contact.call("files.write", { changes: changes.map((change) => wireChange(status, change)), ...opt("note", note) }, CallExtraSchema.safeParse(extra).data?.signal);
            if (!wrote.ok) {
                return answer({ ok: false, message: wrote.message });
            }
            if (!wrote.value.written) {
                return answer({ ok: false, written: false, conflicts: wrote.value.conflicts, message: "Nothing was written: read those files again, then redo the changes against what they hold now." });
            }
            const mirror = status?.state === "held-back" ? status : await contact.mirror.sync();
            return answer({ ok: true, written: true, files: wrote.value.files, ...opt("mirror", mirror) });
        },
        { annotations: toolAnnotations("write") },
    );

const syncTool = (contact: MountedContact, words: string) =>
    sdk().tool(
        "sync_files",
        `Sync the copy here of the files ${words} now, rather than on their next change, and say how it stands: where it is, how many files, when it last matched.`,
        {},
        async () => answer({ ok: true, ...opt("mirror", await contact.mirror.sync()) }),
        { annotations: toolAnnotations("read") },
    );

export const contactFilesTools: ContactToolGroup = (contact) => {
    const files = contact.row.theirGrants?.files;
    if (files === undefined) {
        return [];
    }
    const { row, name } = contact;
    const asPerson = row.scope.kind === "person" ? `, as ${row.scope.person} may reach them there` : "";
    const words = `"${name}" shares with this sandbox (${files.folders.join(", ")})${asPerson}`;
    return [searchTool(contact, words), readTool(contact, words), ...(files.write ? [changeTool(contact, words)] : []), syncTool(contact, words)];
};
