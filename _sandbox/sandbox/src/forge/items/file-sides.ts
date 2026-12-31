import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { clipPatch, MAX_FILE_DIFF_BYTES } from "../../git/changes/diff-partial.js";
import { opt, present } from "../../opt.js";
import { throwOn } from "../refusals.js";

/* ONE FILE OF A PULL REQUEST, BEFORE AND AFTER, in the shape every diff here arrives in (git/changes/changes-diff.ts): both
   sides whole up to the same size, the forge's own patch past it, a binary file only named. Read from the forge, since the
   branch of a pull request is in no clone of ours until somebody fetches it. */

// What one side is: how big, and its words when it is text small enough to send.
export interface FileSide {
    readonly bytes: number;
    readonly text?: string;
    readonly binary?: true;
}

/** A forge's answer with a file's bytes, read to the end for its size but kept only up to what a diff ships; undefined
 *  where the file does not exist at that commit. */
export const fileSide = async (response: Response, what: string): Promise<FileSide | undefined> => {
    if (response.status === 404) {
        await response.body?.cancel();
        return undefined;
    }
    const { body } = await throwOn(response, what);
    let bytes = 0;
    let binary = false;
    const kept: Uint8Array[] = [];
    for await (const chunk of body ?? []) {
        bytes += chunk.byteLength;
        binary ||= chunk.includes(0);
        if (bytes <= MAX_FILE_DIFF_BYTES) {
            kept.push(chunk);
        }
    }
    if (binary) {
        return { bytes, binary: true };
    }
    return bytes > MAX_FILE_DIFF_BYTES ? { bytes } : { bytes, text: Buffer.concat(kept).toString("utf8") };
};

const tooBig = (side: FileSide | undefined): boolean => side !== undefined && side.text === undefined;

/** The two sides as one answer; `patch` is asked only for a file too big to ship whole. */
export const fileDiff = async (before: FileSide | undefined, after: FileSide | undefined, patch: () => Promise<string | undefined>): Promise<FileDiff> => {
    if (before?.binary === true || after?.binary === true) {
        return { binary: true };
    }
    if (!tooBig(before) && !tooBig(after)) {
        return present({ before: before?.text, after: after?.text });
    }
    const sizes = present({ beforeBytes: before?.bytes, afterBytes: after?.bytes });
    const whole = await patch();
    if (whole === undefined || whole === "") {
        return { partial: sizes };
    }
    const cut = clipPatch(whole);
    return { partial: { ...sizes, patch: cut.patch, ...opt("more", cut.more || undefined) } };
};
