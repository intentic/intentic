import { readFile } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { DocumentSpec } from "./documents.js";

// WHAT FOLLOWS A STORE'S WRITE STARTS AT THE STORE. A write of a document the workspace's git tracks (`versioned` in the
// contract's WORKSPACE_STATE_FILES) is told to whoever listens, whoever made it: a page, a card, an agent's tool, a
// timer, the boot. Its listener commits it (seams/config-commits/config-write-commits.ts). Told in the writer's own async
// context, so a listener can tell which request made it.

export interface DocumentWritten {
    readonly document: DocumentSpec;
    // The file on disk: the document's own, or one entry's in a directory.
    readonly path: string;
    // Its text before and after the write; undefined where there was no file.
    readonly before: string | undefined;
    readonly after: string | undefined;
}

const listeners = new Set<(written: DocumentWritten) => void>();

export const onDocumentWritten = (listener: (written: DocumentWritten) => void): (() => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
};

// Runs `write`, which replaces or removes the file at `path`, and tells the listeners when its text moved. Called on the
// file's own queue, so `before` is what the write replaced.
export const announcing = async <T>(document: DocumentSpec | undefined, path: string, write: () => Promise<T>): Promise<T> => {
    if (document?.stateFile?.versioned !== true || listeners.size === 0) {
        return write();
    }
    const text = (): Promise<string | undefined> => readFile(path, "utf8").catch(undefinedIfMissing);
    const before = await text();
    const result = await write();
    const after = await text();
    if (after !== before) {
        for (const listener of listeners) {
            listener({ document, path, before, after });
        }
    }
    return result;
};
