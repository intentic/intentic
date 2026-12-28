import type { S2sFileFrame } from "@intentic/sandbox-contract/schemas/s2s";
import { extensionOf, formatOf } from "@intentic/ui/file-format";
import { pictureType } from "../messagePictures";
import { isPageFile } from "./messagePages";

// HOW EACH OF A MESSAGE'S FILES IS SHOWN IN THE CONVERSATION. Most of what sandboxes send each other can be read where it
// was sent: a picture is drawn, a recording plays, and a file of text shows its first lines and opens whole. Only what
// nothing here can draw is a name to download. Pure, so each rule is tested by value (messageFiles.test.ts).

export interface MessageFile {
    readonly name: string;
    readonly size: number;
    /** A picture's or a recording's box, as the daemon found it: absent for any other, and until it has looked. */
    readonly frame?: S2sFileFrame | undefined;
    /** A large file sent from here, which the contact has and this sandbox no longer keeps. */
    readonly gone?: true | undefined;
}

/**
 * What a file is drawn as: a `picture`, a `video` or a `sound` in place; a web `page` in its sealed frame; `table`,
 * `prose` (markdown) and `text` by their first lines; a `document` by its viewer; `bytes` by its name alone.
 */
export type FileLook = `picture` | `video` | `sound` | `page` | `table` | `prose` | `text` | `document` | `bytes`;

/**
 * The look of one file. `opens` is whether the reader may run what draws it: a document is parsed and a page is run, so
 * one from a contact this sandbox has not accepted is bytes (and the page its source, which is only text). `viewed` is
 * whether a viewer for its kind is installed.
 */
export const lookOf = (file: MessageFile, { opens, viewed }: { readonly opens: boolean; readonly viewed: boolean }): FileLook => {
    if (file.gone === true) {
        return `bytes`;
    }
    if (pictureType(file.name) !== undefined) {
        return `picture`;
    }
    const format = formatOf(file.name);
    if (format.category === `video`) {
        return `video`;
    }
    if (format.category === `audio`) {
        return `sound`;
    }
    if (opens && isPageFile(file)) {
        return `page`;
    }
    if (format.binary === true || format.reads === `document`) {
        return opens && viewed ? `document` : `bytes`;
    }
    return format.reads === `table` ? `table` : format.reads === `markdown` ? `prose` : `text`;
};

/** The looks that are read as words, so the reader may see their first lines, copy them and open them whole. */
export const readsAsText = (look: FileLook): boolean => look === `table` || look === `prose` || look === `text`;

// The types a player is told: a name the engine does not know by its own (a phone's `.mov` is an MP4 by another name).
const PLAYED = new Map([
    [`mp4`, `video/mp4`],
    [`m4v`, `video/mp4`],
    [`mov`, `video/mp4`],
    [`webm`, `video/webm`],
    [`ogv`, `video/ogg`],
    [`mp3`, `audio/mpeg`],
    [`m4a`, `audio/mp4`],
    [`m4b`, `audio/mp4`],
    [`aac`, `audio/aac`],
    [`wav`, `audio/wav`],
    [`flac`, `audio/flac`],
    [`ogg`, `audio/ogg`],
    [`oga`, `audio/ogg`],
    [`opus`, `audio/ogg`],
    [`weba`, `audio/webm`],
]);

/** The type a picture, a recording or a sound is handed to the engine as; the daemon answers every file as plain bytes. */
export const mediaType = (name: string): string => pictureType(name) ?? PLAYED.get(extensionOf(name)) ?? `application/octet-stream`;

// Bytes looked through for a NUL, which text never holds: a name that says text over bytes that are not.
const SNIFFED = 8192;

/** A file's words, or undefined when its bytes are not text. UTF-16 is read by its mark, as spreadsheets export it. */
export const wordsIn = async (blob: Blob): Promise<string | undefined> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? `utf-16le` : bytes[0] === 0xfe && bytes[1] === 0xff ? `utf-16be` : undefined;
    if (wide === undefined && bytes.subarray(0, SNIFFED).includes(0)) {
        return undefined;
    }
    return new TextDecoder(wide ?? `utf-8`).decode(bytes).replace(/\r\n?/gu, `\n`);
};

// JSON on one line longer than this is unreadable as it stands; a short one reads better left alone.
const ONE_LINE_JSON = 100;

/** The words as they are best read: JSON written on one line is set out, everything else is left as it was sent. */
export const setOut = (name: string, text: string): string => {
    const body = text.trim();
    if (extensionOf(name) !== `json` || body.length <= ONE_LINE_JSON || body.includes(`\n`)) {
        return text;
    }
    try {
        return JSON.stringify(JSON.parse(body), undefined, 2);
    } catch {
        // not JSON after all, so it is read as the text it is.
        return text;
    }
};

export interface Lead {
    readonly text: string;
    /** Lines in the whole file, its closing newline not counted as one. */
    readonly total: number;
}

/** The first lines of a text, and how many it has. */
export const leadOf = (text: string, lines: number): Lead => {
    const all = text.replace(/\n+$/u, ``).split(`\n`);
    return { text: all.slice(0, lines).join(`\n`), total: all.length };
};

// A figure as spreadsheets write one: a sign, a currency, grouped digits, a decimal part, a unit of percent.
const FIGURE = /^[-+−]?\s*[$€£¥]?\s*\d[\d\s.,']*\s*(?:%|[a-z€£]{1,3})?$/iu;

/** Which columns of a table hold figures (its header aside), so they are set to the right as figures are. */
export const figureColumns = (rows: readonly (readonly string[])[]): readonly boolean[] => {
    const body = rows.slice(1);
    return (rows[0] ?? []).map((_, column) => {
        const cells = body.map((row) => row[column]?.trim() ?? ``).filter((cell) => cell !== ``);
        return cells.length > 0 && cells.every((cell) => FIGURE.test(cell));
    });
};

// Only a small file is read before anyone asks for it: its first lines are a courtesy, not worth megabytes each.
export const LEAD_BYTES = 512 * 1024;
// With more than this many files of text, each is a line of its own (its first lines a hover away) rather than a card:
// a message of eight files is a list, and eight cards would bury the words it came with.
const LEADS_MAX = 2;

/** Whether a message's files of text show their first lines in the conversation: few enough of them, and small enough. */
export const showsLeads = (files: readonly MessageFile[]): boolean => files.length <= LEADS_MAX;
