import { dropStaged, findFileInput, mediaOfRef, pinFileInput, putFile, readStaged, receiveFileSlice, stageMedia } from "./in-page/media.js";

// A FILE BETWEEN A PAGE AND A SANDBOX, for the browsers a person works in themselves: their Chrome through the extension
// (_devices/webext) and Intentic Browser (_devices/host-agents). The extension's own until 2026-12-23. What is each
// browser's own is `PageForFiles`; what may be kept, and every word an agent is refused in, is here once.
//
// How the bytes travel. The page fetches the file itself, from a world its own scripts do not see, so its cookies and its
// blob: addresses (which exist only inside that page) work as they do for the page. The file stays in the page while it
// is read out a base64 slice at a time, since one call's answer cannot carry tens of MB. Only when the page's own fetch
// fails outright (another site that refuses pages from elsewhere) does the browser get it another way (`elsewhere`), and
// then only from a site the agent is allowed on.

/** A refusal in words the agent can act on: nothing went wrong in the code, and the message says what to do instead. */
export class Refused extends Error {}

export interface PageForFiles {
    // Runs one of in-page's functions in the page; throws where the page did not answer.
    readonly run: <Args extends unknown[], Result>(func: (...args: Args) => Result | Promise<Result>, args: Args) => Promise<Result>;
    // The file by this browser's own means, after the page could not fetch it for the reason `why`; or a refusal.
    readonly elsewhere: (url: string, why: string) => Promise<Fetched>;
    // The most one call into the page or out of it carries, in bytes.
    readonly slice: number;
}

export interface Fetched {
    readonly data: Uint8Array<ArrayBuffer>;
    // What the site said it is.
    readonly claimed: string;
    // The site served it as a download (Content-Disposition: attachment).
    readonly attachment: boolean;
}

export const megabytes = (bytes: number): string =>
    bytes < 1024 ? `${bytes} bytes` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} kB` : `${(bytes / 1_048_576).toFixed(1)} MB`;

const tooLarge = (cap: number): string => `That file is larger than the ${cap / 1_048_576} MB one save carries, so nothing was saved.`;

export const fromBase64 = (data: string): Uint8Array<ArrayBuffer> => {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) {
        bytes[at] = binary.charCodeAt(at);
    }
    return bytes;
};

export const toBase64 = (bytes: Uint8Array): string => {
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }
    return btoa(binary);
};

/** A name stem from an address, for a file nobody named: the last part of its path, or nothing. */
export const stemOfUrl = (url: string): string => {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? decodeURIComponent(parsed.pathname.split("/").pop() ?? "") : "";
        // allow(silent-catch): an address that does not parse names nothing, and the sandbox's own default names the file
    } catch {
        return "";
    }
};

/* WHAT THE BYTES ARE. */

const ascii = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((value, at) => bytes[at] === value);

// What a file's first bytes say it is, for the formats a page hands out as media or files; undefined for anything
// else. `text/html` is here only so a sign-in page answering in place of a picture can be told apart.
export const sniffType = (head: Uint8Array): string | undefined => {
    const riff = ascii(head, 0, 4) === "RIFF" ? ascii(head, 8, 12) : undefined;
    const brand = ascii(head, 4, 8) === "ftyp" ? ascii(head, 8, 12) : undefined;
    const signatures: readonly (readonly [boolean, string])[] = [
        [startsWith(head, [0x89, 0x50, 0x4e, 0x47]), "image/png"],
        [startsWith(head, [0xff, 0xd8, 0xff]), "image/jpeg"],
        [ascii(head, 0, 4) === "GIF8", "image/gif"],
        [riff === "WEBP", "image/webp"],
        [riff === "WAVE", "audio/wav"],
        [brand === "avif" || brand === "avis", "image/avif"],
        [brand !== undefined && ["heic", "heix", "mif1", "msf1"].includes(brand), "image/heic"],
        [brand === "qt  ", "video/quicktime"],
        [brand === "M4A ", "audio/mp4"],
        [brand !== undefined, "video/mp4"],
        [startsWith(head, [0x1a, 0x45, 0xdf, 0xa3]), "video/webm"],
        [ascii(head, 0, 4) === "OggS", "audio/ogg"],
        [ascii(head, 0, 4) === "fLaC", "audio/flac"],
        [ascii(head, 0, 3) === "ID3" || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0), "audio/mpeg"],
        [ascii(head, 0, 5) === "%PDF-", "application/pdf"],
        [startsWith(head, [0x50, 0x4b, 0x03, 0x04]), "application/zip"],
        [startsWith(head, [0, 0, 1, 0]), "image/x-icon"],
    ];
    const known = signatures.find(([matches]) => matches)?.[1];
    if (known !== undefined) {
        return known;
    }
    const text = ascii(head, 0, Math.min(head.length, 512))
        .replace(/^\uFEFF/u, "")
        .trimStart()
        .toLowerCase();
    if (text.startsWith("<!doctype html") || text.startsWith("<html") || text.startsWith("<head")) {
        return "text/html";
    }
    return text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg")) ? "image/svg+xml" : undefined;
};

// Every type sniffType can name: one of these claimed by a file whose bytes say otherwise is not that file.
const SNIFFABLE = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/heic",
    "image/svg+xml",
    "image/x-icon",
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "audio/wav",
    "audio/mp4",
    "audio/ogg",
    "audio/flac",
    "audio/mpeg",
    "application/pdf",
    "application/zip",
]);

// Sound and video share containers (an .ogg or .mp4 is either), so they are one family when a claim is checked.
const family = (type: string): string => {
    const top = type.split("/")[0] ?? "";
    return top === "audio" || top === "video" ? "av" : top;
};

// The type a file is stored as: what its bytes say when they say anything, checked against what the page claimed. A web
// page where a file was expected (a sign-in page, an expired link) is refused, and so is a claim the bytes contradict:
// what lands in the sandbox is what the agent was told it is.
export const verifiedType = (head: Uint8Array, claimed: string): string => {
    const claim = (claimed.split(";")[0] ?? "").trim().toLowerCase();
    const sniffed = sniffType(head);
    if (sniffed === "text/html" || (sniffed === undefined && claim === "text/html")) {
        throw new Refused(
            `That address answered with a web page, not a file: usually a sign-in page or a link that has expired. Take a fresh snapshot and save the picture by its ref, or open the page and look.`,
        );
    }
    const media = ["image", "av"].includes(family(claim));
    if (sniffed !== undefined) {
        if (media && family(claim) !== family(sniffed)) {
            throw new Refused(`That address said it holds ${claim}, but its bytes are ${sniffed}, so nothing was saved.`);
        }
        return sniffed;
    }
    if (SNIFFABLE.has(claim)) {
        throw new Refused(`That address said it holds ${claim}, but its bytes are not one, so nothing was saved.`);
    }
    return claim === "" ? "application/octet-stream" : claim;
};

/* WHAT AN ADDRESS MAY BRING IN. */

// Documents and archives a site hands out as files, kept from a bare address beside pictures, video and sound. Office
// and OpenDocument formats are matched by prefix below.
const FILE_TYPES = new Set([
    "application/pdf",
    "application/zip",
    "application/x-zip-compressed",
    "application/gzip",
    "application/x-gzip",
    "application/x-tar",
    "application/x-bzip2",
    "application/x-xz",
    "application/x-7z-compressed",
    "application/vnd.rar",
    "application/x-rar-compressed",
    "application/epub+zip",
    "application/rtf",
    "application/msword",
    "application/vnd.ms-excel",
    "application/vnd.ms-powerpoint",
]);
const FILE_TYPE_PREFIXES = ["application/vnd.openxmlformats-officedocument.", "application/vnd.oasis.opendocument."];

// Whether a file fetched from an address the agent gave (not one the page itself pointed at) may be kept. That address
// is fetched with the site's own sign-in, so it could as well be one of the site's own API answers (an account, a chat
// history) as a picture: only media, a listed document or archive, or a file the site serves as a download (an
// attachment) comes in. JSON, text and anything else unlisted stays out. Throws the agent's sentence when refused.
export const keptFromAddress = (mimeType: string, attachment: boolean): void => {
    const top = mimeType.split("/")[0] ?? "";
    if (
        attachment ||
        ["image", "video", "audio"].includes(top) ||
        FILE_TYPES.has(mimeType) ||
        FILE_TYPE_PREFIXES.some((prefix) => mimeType.startsWith(prefix))
    ) {
        return;
    }
    throw new Refused(
        `That address answered with ${mimeType}, not a picture, video, sound, document, archive or download, so nothing was saved: save_media by url keeps only those, since the address is fetched with the site's own sign-in. To keep something the page shows, aim at it by its ref from a snapshot; to read a page's words, use read.`,
    );
};

/* OUT OF THE PAGE. */

/** A response's body, refused past the cap as it arrives rather than after it is all in memory. */
export const cappedBody = async (response: Response, cap: number): Promise<Uint8Array<ArrayBuffer>> => {
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > cap) {
        throw new Refused(tooLarge(cap));
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const read = reader === undefined ? { done: true as const } : await reader.read();
        if (read.done) {
            break;
        }
        size += read.value.byteLength;
        if (size > cap) {
            // allow(silent-catch): the save is refused either way; a cancel that fails has nothing left to stop
            await reader?.cancel().catch(() => undefined);
            throw new Refused(tooLarge(cap));
        }
        chunks.push(read.value);
    }
    const data = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
        data.set(chunk, at);
        at += chunk.byteLength;
    }
    return data;
};

// A data: address carries its own bytes, so no page is asked.
const fromDataUrl = async (url: string, cap: number): Promise<Fetched> => {
    if (url.length * 0.75 > cap) {
        throw new Refused(tooLarge(cap));
    }
    // allow(silent-catch): a data: address that does not decode is refused as one
    const response = await fetch(url).catch(() => undefined);
    if (response === undefined) {
        throw new Refused(`That data: address does not decode, so nothing was saved.`);
    }
    return { data: await cappedBody(response, cap), claimed: response.headers.get("content-type") ?? "", attachment: false };
};

// The file the page holds under `slot`, read out a slice at a time.
const readOut = async (page: PageForFiles, slot: string, bytes: number): Promise<Uint8Array<ArrayBuffer>> => {
    const data = new Uint8Array(bytes);
    for (let offset = 0; offset < bytes; offset += page.slice) {
        const slice = await page.run(readStaged, [slot, offset, page.slice]);
        if (!slice.ok) {
            throw new Refused(`The page let go of the file while it was being read (it may have navigated). Try again.`);
        }
        data.set(fromBase64(slice.data), offset);
    }
    return data;
};

/** The file at `url` (http(s), blob: or data:) as the page itself gets it. */
export const fetchFrom = async (page: PageForFiles, url: string, cap: number): Promise<Fetched> => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
    if (scheme === "data") {
        return await fromDataUrl(url, cap);
    }
    if (scheme !== "http" && scheme !== "https" && scheme !== "blob") {
        throw new Refused(
            `"${url.slice(0, 80)}" is not an address a file can be fetched from: pass an http(s), blob: or data: address, or the file's ref.`,
        );
    }
    const slot = crypto.randomUUID();
    try {
        const staged = await page.run(stageMedia, [url, slot, cap]);
        if (staged.ok) {
            return { data: await readOut(page, slot, staged.bytes), claimed: staged.type, attachment: staged.attachment === true };
        }
        if (staged.reason === "fetch" && scheme !== "blob") {
            return await page.elsewhere(url, staged.message);
        }
        throw new Refused(staged.reason === "fetch" ? `The page could not read that address (${staged.message}).` : staged.message);
    } finally {
        // allow(silent-catch): a page that navigated away has already dropped what it held
        void page.run(dropStaged, [slot]).catch(() => undefined);
    }
};

/** What the agent aimed at: a ref from its snapshot, or an address, which is the page's where it is a relative one. */
export const aimedAt = async (
    page: PageForFiles,
    what: { readonly ref: string | undefined; readonly url: string | undefined },
    base: string,
): Promise<{ readonly url: string; readonly label: string }> => {
    if (what.ref !== undefined) {
        const media = await page.run(mediaOfRef, [what.ref]);
        if (!media.ok) {
            throw new Refused(media.message);
        }
        return { url: media.url, label: media.name };
    }
    try {
        return { url: new URL(what.url ?? "", base).href, label: "" };
    } catch {
        throw new Refused(`"${(what.url ?? "").slice(0, 80)}" is not an address. Pass the file's full address, or its ref from a snapshot.`);
    }
};

/** The type a fetched file is stored as, or why it is not kept. `pointedAt`: the page itself pointed at it (a ref the agent
 * aimed at, a download the page started), and then any file but a web page is kept; an address from elsewhere is held to
 * `keptFromAddress`. */
export const keptAs = ({ data, claimed, attachment }: Fetched, pointedAt: boolean): string => {
    if (data.byteLength === 0) {
        throw new Refused(`That address answered with an empty file, so nothing was saved.`);
    }
    const mimeType = verifiedType(data.subarray(0, 512), claimed);
    if (!pointedAt) {
        keptFromAddress(mimeType, attachment);
    }
    return mimeType;
};

/* INTO THE PAGE. */

export interface FileToGive {
    readonly data: Uint8Array;
    readonly name: string;
    readonly mimeType: string;
}

/** The file input `ref` stands for, held in the page for `giveTo` while the person is asked; answers the pin it is held by. */
export const inputFor = async (page: PageForFiles, ref: string, file: Pick<FileToGive, "name" | "mimeType">): Promise<string> => {
    const pin = crypto.randomUUID();
    const found = await page.run(findFileInput, [ref, pin, file.name, file.mimeType]);
    if (!found.ok) {
        throw new Refused(found.message);
    }
    return pin;
};

/** The file into the page's own input for files, by a kit that knows its site's by `selector`. */
export const attachTo = async (page: PageForFiles, selector: string, file: FileToGive): Promise<void> => {
    const pin = crypto.randomUUID();
    const pinned = await page.run(pinFileInput, [selector, pin, file.name, file.mimeType]);
    if (!pinned.ok) {
        throw new Refused(pinned.message);
    }
    await giveTo(page, pin, file);
};

/** The file into the input held by `pin`, a slice at a time. */
export const giveTo = async (page: PageForFiles, pin: string, { data, name, mimeType }: FileToGive): Promise<void> => {
    for (let offset = 0; offset < data.byteLength; offset += page.slice) {
        await page.run(receiveFileSlice, [pin, toBase64(data.subarray(offset, offset + page.slice))]);
    }
    const put = await page.run(putFile, [pin, name, mimeType]);
    if (!put.ok) {
        throw new Refused(put.message);
    }
};
