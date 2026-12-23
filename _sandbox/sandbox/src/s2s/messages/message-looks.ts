import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { SingleFlight, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { S2sFileFrame } from "@intentic/sandbox-contract/schemas/s2s";
import sharp from "sharp";
import { opt } from "../../opt.js";
import { encodedPicture } from "../../workspace/files/workspace-thumbnail.js";
import { isVideo, videoFacts, videoPoster, videoToolsPresent } from "../../workspace/files/media/workspace-video.js";
import type { ContactsStore } from "../contacts/contacts-store.js";
import type { S2sDeps } from "../s2s-service.js";
import type { PictureType, Placed, ThreadsStore } from "./threads-store.js";

// HOW A MESSAGE'S PICTURES AND VIDEOS LOOK, worked out once, as the message is filed: the box each is shown in with a blur of
// a few pixels, listed with the file so a conversation holds its place before asking for it; and the picture at the size a
// conversation draws it, some tens of kilobytes where the file is megabytes. A screenful of messages used to move every
// file on it whole, a 5 MB poster to fill 440 pixels (2026-12-23). Both are kept sealed with the message (threads-store.ts).
//
// A file is decoded here, in the daemon, only when it was sent from here or by a contact the owner accepted, and only when
// its own first bytes say it is one of the few formats named below: a name proves nothing, and the libraries read far more
// kinds of file (an SVG that fetches, a playlist that opens other files) than a message has any business handing them.

// What a conversation draws a picture into at most (MessageMedia.vue, MessageWords.vue: 384 px tall in a column under 768
// wide), in the pixels of a screen of two to one.
const BOX = { width: 1536, height: 768 } as const;
// Never past the picture's own size, which a video's frame is cut larger than.
const within = ({ width, height }: S2sFileFrame) => ({ width: Math.min(BOX.width, width), height: Math.min(BOX.height, height) });
const WEBP_QUALITY = 82;
// A blur this many pixels across is a hundred or two bytes, and reads as the picture out of focus.
const BLUR = { width: 24, height: 24 } as const;
// Past this many pixels a picture is not decoded: a few kilobytes can claim a gigabyte of them.
const MAX_PIXELS = 80_000_000;
// A file this small is drawn from itself: a picture of it saves nothing worth a second copy.
const SMALL_BYTES = 48 * 1024;
// A picture must save at least this much of its file to be kept instead of it.
const WORTH = 0.8;
// The one directory a video's bytes are written through for ffmpeg, which reads files: memory, never the disk, where
// nothing a message carries is written in the clear (store/s2s-db.ts). Where there is none, a video has no still.
const MEMORY_DIR = "/dev/shm";
// Between two messages of `catchUp`, so work nobody waits for never fills the daemon's thread.
const PAUSE_MS = 400;

const starts = (bytes: Buffer, at: number, text: string): boolean => bytes.subarray(at, at + text.length).toString("latin1") === text;

// Whether the bytes are of a format decoded here, by their own signature.
const isBitmap = (bytes: Buffer): boolean =>
    starts(bytes, 0, "\u0089PNG") ||
    starts(bytes, 0, "\u00ff\u00d8\u00ff") ||
    starts(bytes, 0, "GIF8") ||
    (starts(bytes, 0, "RIFF") && starts(bytes, 8, "WEBP")) ||
    starts(bytes, 4, "ftypavif") ||
    starts(bytes, 4, "ftypavis");
const isFilm = (bytes: Buffer): boolean => starts(bytes, 4, "ftyp") || starts(bytes, 0, "\u001a\u0045\u00df\u00a3") || starts(bytes, 0, "OggS");

const PICTURES: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif"]);
// Whether a file of this name is one a look is worked out for.
const hasLook = (name: string): boolean => PICTURES.has(extname(name).toLowerCase()) || isVideo(name);

// A picture that moves is drawn from its file, since one frame of it is another picture. An animated PNG says so in a chunk
// ahead of its pixels, which sharp does not report.
const moves = (bytes: Buffer, pages: number | undefined): boolean => (pages ?? 1) > 1 || bytes.subarray(0, 4096).includes("acTL");

interface Seen {
    // The still to encode: the picture's own bytes, or a frame of the video.
    readonly still: Buffer;
    readonly frame: S2sFileFrame;
    readonly moving: boolean;
}

const blurOf = async (still: Buffer): Promise<string | undefined> => {
    const bytes = await sharp(still, { failOn: "none", animated: false, limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ ...BLUR, fit: "inside" })
        .webp({ quality: 40 })
        .toBuffer()
        // allow(silent-catch): a picture with no blur is held by its box alone
        .catch(() => undefined);
    return bytes?.toString("base64");
};

const seenPicture = async (bytes: Buffer): Promise<Seen | undefined> => {
    if (!isBitmap(bytes)) {
        return undefined;
    }
    const { autoOrient, pageHeight, pages } = await sharp(bytes, { failOn: "none", limitInputPixels: MAX_PIXELS }).metadata();
    // A GIF or WebP of many frames is reported with them stacked; the box is one frame's.
    const box = { width: autoOrient.width, height: pageHeight ?? autoOrient.height };
    return { still: bytes, frame: { ...box, ...opt("blur", await blurOf(bytes)) }, moving: moves(bytes, pages) };
};

const seenVideo = async (name: string, bytes: Buffer): Promise<Seen | undefined> => {
    if (!isFilm(bytes) || !(await videoToolsPresent())) {
        return undefined;
    }
    // allow(silent-catch): no memory to write it through is no still, as with no ffmpeg
    const dir = await mkdtemp(join(MEMORY_DIR, "s2s-video-")).catch(() => undefined);
    if (dir === undefined) {
        return undefined;
    }
    try {
        // Under a name of our own: the contact's is a file name to ffmpeg, and nothing more is wanted of it than its kind.
        const file = join(dir, `clip${extname(name).toLowerCase()}`);
        await writeFile(file, bytes, { mode: 0o600 });
        const facts = await videoFacts(file);
        const still = facts === undefined ? undefined : await videoPoster(file, dir);
        if (facts === undefined || still === undefined) {
            return undefined;
        }
        return { still, frame: { width: facts.width, height: facts.height, ...opt("seconds", facts.duration), ...opt("blur", await blurOf(still)) }, moving: false };
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
};

export interface MessageLooks {
    // A file's picture at the size a conversation draws it, made on the first ask and kept; undefined for one there is
    // nothing smaller to draw of.
    readonly picture: (message: string, name: string, type: PictureType) => Promise<Buffer | undefined>;
    // Works out every look of one message, ahead of anyone asking.
    readonly prepare: (message: string) => Promise<void>;
    // The same for every message filed before there were looks, one at a time and slowly; ends early when `signal` does.
    readonly catchUp: (signal: AbortSignal) => Promise<void>;
}

export interface MessageLooksDeps {
    readonly threads: Pick<ThreadsStore, "placed" | "list" | "fileOf" | "pictureOf" | "keepPicture" | "changeMessage">;
    readonly contacts: Pick<ContactsStore, "get">;
    // Told once a message lists looks it did not before.
    readonly changed: () => void;
    readonly logger: S2sDeps["logger"];
}

export const createMessageLooks = ({ threads, contacts, changed, logger }: MessageLooksDeps): MessageLooks => {
    const making = new SingleFlight<string, Buffer | undefined>();

    const trusted = async ({ thread, message }: Placed): Promise<boolean> => message.direction === "out" || (await contacts.get(thread.contact))?.state === "accepted";

    const listFrame = async ({ thread, message }: Placed, name: string, frame: S2sFileFrame): Promise<void> => {
        await threads.changeMessage(thread.id, message.id, (held) => ({
            ...held,
            attachments: held.attachments.map((file) => (file.name === name ? { ...file, frame } : file)),
        }));
    };

    const make = async (message: string, name: string, type: PictureType): Promise<Buffer | undefined> => {
        const placed = await threads.placed(message);
        if (placed === undefined || !hasLook(name) || !(await trusted(placed))) {
            return undefined;
        }
        const bytes = await threads.fileOf(message, name);
        if (bytes === undefined) {
            return undefined;
        }
        // allow(silent-catch): a file that is not what it is named, or is broken, has no look: it is offered as the file it is.
        const seen = await (isVideo(name) ? seenVideo(name, bytes) : seenPicture(bytes)).catch(() => undefined);
        const worth = seen !== undefined && !seen.moving && (isVideo(name) || bytes.byteLength > SMALL_BYTES);
        const encoded = worth
            ? await encodedPicture(seen.still, { resize: { ...within(seen.frame), fit: "inside", withoutEnlargement: true }, webpQuality: WEBP_QUALITY, type, pixels: MAX_PIXELS })
            : undefined;
        const picture = encoded !== undefined && encoded.byteLength < bytes.byteLength * WORTH ? encoded : undefined;
        await threads.keepPicture(message, name, type, picture);
        if (seen !== undefined && placed.message.attachments.some((file) => file.name === name && file.frame === undefined)) {
            await listFrame(placed, name, seen.frame);
        }
        return picture;
    };

    const picture: MessageLooks["picture"] = async (message, name, type) => {
        const kept = await threads.pictureOf(message, name, type);
        if (kept !== undefined) {
            return kept.kind === "made" ? kept.bytes : undefined;
        }
        return making.run(JSON.stringify([message, name, type]), async () => make(message, name, type));
    };

    const prepare: MessageLooks["prepare"] = async (message) => {
        const before = await threads.placed(message);
        const wanted = before?.message.attachments.filter((file) => hasLook(file.name) && file.frame === undefined) ?? [];
        for (const file of wanted) {
            await picture(message, file.name, "image/avif");
        }
        const after = wanted.length === 0 ? undefined : await threads.placed(message);
        if (after?.message.attachments.some((file) => file.frame !== undefined && wanted.some((each) => each.name === file.name)) === true) {
            changed();
        }
    };

    return {
        picture,
        prepare: async (message) =>
            // allow(silent-catch): said in the log; the picture is made again when it is asked for
            prepare(message).catch((error: unknown) => logger.warn({ err: errorMessage(error), message }, "s2s: working out how a message's pictures look failed")),
        catchUp: async (signal) => {
            const messages = (await threads.list()).flatMap((thread) => thread.messages).toSorted((a, b) => b.sentAt - a.sentAt);
            for (const message of messages) {
                if (signal.aborted) {
                    return;
                }
                if (message.attachments.some((file) => hasLook(file.name) && file.frame === undefined)) {
                    await prepare(message.id);
                    await sleep(PAUSE_MS, { signal, unref: true });
                }
            }
        },
    };
};

/** The threads, each message filed in them handed on once it stands so its looks are worked out (announced.ts wraps likewise). */
export const lookedThreads = (threads: ThreadsStore, looks: Pick<MessageLooks, "prepare">): ThreadsStore => ({
    ...threads,
    file: async (where, message, files, arrived) => {
        const filed = await threads.file(where, message, files, arrived);
        if (filed.kind === "filed" && message.attachments.some((file) => hasLook(file.name))) {
            // After whoever filed it has its answer: a sender waits on this one.
            setImmediate(() => void looks.prepare(message.id));
        }
        return filed;
    },
});
