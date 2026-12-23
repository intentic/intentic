import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { isMissing, undefinedIfMissing } from "@intentic/base/errors";
import type { NotesFolder, NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import { opt } from "../opt.js";
import { type NoteFolder, noteFolderPath, noteFolders, type NoteFoldersDeps } from "./note-folders.js";
import { noteHeader } from "./note-header.js";
import { daysLeft, describesFolder, keepDaysFor } from "./note-life.js";
import { lastWanted, type NoteLedger, readNoteLedger } from "./note-uses.js";

// The notes there are, joined with what is known of each: what the list shows, and what the clean-up acts on, so a note
// never leaves on a day the list did not say it would.

// Folders that hold an editor's or a tool's own files, never notes.
const SKIPPED = new Set([".git", ".obsidian", ".trash", STATE_DIR, "node_modules", ".cache"]);
// A header sits at a file's start, and a vault may hold thousands of files, so only the start is read.
const HEAD_BYTES = 8_192;
// A folder the owner pointed at may be a vault of any size; past this the list stops being a list.
const NOTES_READ = 2_000;
const OPENS_SHOWN = 20;

const markdownIn = async (dir: string, prefix: string): Promise<string[]> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
        if (isMissing(error)) {
            return [];
        }
        throw error;
    });
    const nested = await Promise.all(
        entries.map(async (entry) => {
            const path = `${prefix}/${entry.name}`;
            if (entry.isDirectory()) {
                return SKIPPED.has(entry.name) ? [] : markdownIn(join(dir, entry.name), path);
            }
            return entry.isFile() && /\.md$/iu.test(entry.name) ? [path] : [];
        }),
    );
    return nested.flat();
};

const headOf = async (abs: string): Promise<string> => {
    const file = await open(abs, "r");
    try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
        return buffer.toString("utf8", 0, bytesRead);
    } finally {
        await file.close();
    }
};

interface NoteFile {
    readonly path: string;
    readonly bytes: number;
    readonly modifiedAt: number;
    readonly head: string;
}

const filesOf = async (root: string, folder: string): Promise<NoteFile[]> => {
    const paths = (await markdownIn(noteFolderPath(root, folder), folder)).toSorted().slice(0, NOTES_READ);
    const files = await Promise.all(
        paths.map(async (path): Promise<NoteFile | undefined> => {
            const abs = join(root, path);
            // Gone between the listing and the read: deleted meanwhile, so not a note there is.
            const [info, head] = await Promise.all([stat(abs).catch(undefinedIfMissing), headOf(abs).catch(undefinedIfMissing)]);
            return info === undefined || head === undefined ? undefined : { path, bytes: info.size, modifiedAt: info.mtimeMs, head };
        }),
    );
    return files.filter((file) => file !== undefined);
};

const listed = (folder: NoteFolder, files: readonly NoteFile[], ledger: NoteLedger, now: number): NotesFolder => {
    const keepDays = keepDaysFor(files.reduce((sum, file) => sum + file.bytes, 0));
    const notes = files.map((file): NoteSummary => {
        const header = noteHeader(file.path, file.head);
        const use = ledger.notes[file.path];
        const opens = Object.entries(use?.opens ?? {}).toSorted(([, a], [, b]) => b - a);
        const stays = !folder.managed || header.keep || describesFolder(file.path);
        return {
            path: file.path,
            title: header.title,
            ...opt("type", header.type),
            bytes: file.bytes,
            conversations: opens.length,
            opens: opens.slice(0, OPENS_SHOWN).map(([conversation, at]) => ({ conversation, at: new Date(at).toISOString() })),
            keep: header.keep,
            ...(stays ? {} : { leaves: daysLeft(ledger.days, lastWanted(use, file.modifiedAt, now), keepDays) }),
        };
    });
    return { folder: folder.folder, extension: folder.extension, managed: folder.managed, keepDays, notes };
};

export const noteInventory = async (deps: NoteFoldersDeps, now: number = Date.now()): Promise<NotesFolder[]> => {
    const folders = await noteFolders(deps);
    if (folders.length === 0) {
        return [];
    }
    const ledger = await readNoteLedger(deps.config.historyRoot);
    return Promise.all(folders.map(async (folder) => listed(folder, await filesOf(deps.workspace.root, folder.folder), ledger, now)));
};
