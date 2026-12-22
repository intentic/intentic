import { createHash } from "node:crypto";
import { BoundedMap } from "@intentic/base/held";
import { PRIVACY_REPLACEMENTS_MAX, type PrivacyImages } from "@intentic/sandbox-contract/schemas/privacy";
import { readCappedBytes } from "@intentic/base/capped-read";
import { byteBudgeted, stringBytes } from "../byte-budget.js";
import { distinctFinds, type PaintedImage, paintRegions, readingText, regionsFor } from "../image-mask.js";
import type { ClassCounts, Masker, Replacement } from "../masker.js";
import { documentWords, paintedPdf, type PdfReading } from "../pdf-pages.js";
import type { PrivacyImageArchive } from "../privacy-images.js";
import type { ImageReading, LocalReaders } from "../readers.js";
import { LITERAL_PREFIX, tokenKey, tokenPattern } from "../tokens.js";
import type { SentScope } from "./sent-forms.js";
import type { DocumentVerdict, ImageVerdict, RequestShield, ShieldBinary, ShieldTally } from "./shield-types.js";

// The shield one request is walked with: the masker for text, the local readers for images and PDFs, and the note that
// tells the model what a token is. Masking builds the body that leaves; watching builds the same tally over a body that
// leaves untouched, and never pays to read an image.

// Appended to the instructions of every masked request, worded the same every time so the provider's prompt cache keeps.
// Its examples spell the number as a letter: a real one would be a token the vault may have given somebody.
export const SHIELD_NOTE =
    "Personal data in this conversation (names, identity and tax numbers, accounts, contact details, addresses) reaches you as tokens of the form ⟦PERSON_n⟧ or ⟦NATIONAL_ID_n⟧ (n a number), and each token is turned back into the real value on the user's machine before anything runs or is shown. In images and PDFs, the personal data is painted over with its token in black on white. Treat a token as the value it stands for: write it exactly as given, brackets, label and number, wherever that value belongs, in replies, commands, code and file edits alike. Never guess, reconstruct or ask for the values behind tokens. Only values you were given as tokens are tokens: anything you make up yourself (example, sample or test data, fictional people, companies and addresses) write out in full, and never invent a token or a number of your own.";

const WITHHELD_IMAGE =
    "[An image was withheld by the privacy shield: this model provider is not trusted with personal data, and the image could not be read on this machine to cover the personal data in it. Only the user can switch this conversation to a trusted model.]";
const WITHHELD_DOCUMENT =
    "[A document was withheld by the privacy shield: this model provider is not trusted with personal data, and the document could not be read on this machine to mask it. Only the user can switch this conversation to a trusted model.]";
const READ_DOCUMENT = "[A document, replaced by its text as read on the user's machine, with personal data masked by the privacy shield:]";

const addCounts = (into: Record<string, number>, counts: ClassCounts): void => {
    for (const [kind, count] of Object.entries(counts)) {
        into[kind] = (into[kind] ?? 0) + (count ?? 0);
    }
};

// The first of each token, until the log's share is full: the same value found twice in one request says nothing new.
// One found in an image is marked so, with the id its picture is kept under when it was (privacy-images.ts).
const addFound = (tally: ShieldTally, found: readonly Replacement[], image?: { readonly id: string | undefined }): void => {
    for (const each of found) {
        if (tally.replacements.length >= PRIVACY_REPLACEMENTS_MAX) {
            return;
        }
        if (!tally.replacements.some((kept) => kept.token === each.token)) {
            tally.replacements.push(image === undefined ? each : { ...each, image: true, ...(image.id !== undefined ? { imageId: image.id } : {}) });
        }
    }
};

export const emptyTally = (): ShieldTally => ({ counts: {}, images: 0, documents: 0, replacements: [] });

// The tokens a masked text gives the provider, by key, into `given`. An escaped literal (tokens.ts LITERAL_PREFIX) was
// never given out for anything, so it is not one of them.
const gather = (given: Set<string> | undefined, tokens: Iterable<string>): void => {
    if (given === undefined) {
        return;
    }
    for (const token of tokens) {
        for (const [, label, index] of token.matchAll(tokenPattern())) {
            if (label !== undefined && index !== undefined && !label.startsWith(LITERAL_PREFIX)) {
                given.add(tokenKey(label, index));
            }
        }
    }
};

// Values by content hash, oldest dropped first: a screenshot re-sent with every request of a turn is read once.
export interface Memo<T> {
    // `null` is a miss; `undefined` remembers that there was nothing.
    readonly get: (key: string) => T | undefined | null;
    readonly set: (key: string, value: T | undefined) => void;
}

const createMemo = <T>(limit: number): Memo<T> => {
    const entries = new BoundedMap<string, T | undefined>(limit);
    return {
        get: (key) => (entries.has(key) ? entries.get(key) : null),
        set: (key, value) => {
            entries.set(key, value);
        },
    };
};

// The same for whole pictures, bounded by what they weigh: by count, eight PDFs of 32 MB were as good as eight of 32 kB.
const createPictureMemo = <T>(budget: number, dataOf: (value: T) => string): Memo<T> => {
    const entries = byteBudgeted<{ readonly made: T | undefined }>(budget, ({ made }) => (made === undefined ? 0 : stringBytes(dataOf(made))));
    return {
        get: (key) => {
            const entry = entries.get(key);
            return entry === undefined ? null : entry.made;
        },
        set: (key, made) => entries.set(key, { made }),
    };
};

const PAINTED_IMAGES_BYTES = 32 * 1024 * 1024;
// Past any PDF a provider takes in one request (32 MB), so the one a turn re-sends is always among them.
const PAINTED_PDFS_BYTES = 64 * 1024 * 1024;

// What the readers produced, kept across the requests of every conversation: documents' text, images' and PDF pages'
// lines, and the masked images and PDFs themselves, so a re-sent one goes out as the same bytes and the provider's
// prompt cache keeps.
export interface ReadingMemo {
    readonly texts: Memo<string>;
    readonly images: Memo<ImageReading>;
    readonly painted: Memo<PaintedImage>;
    readonly pdfs: Memo<PdfReading>;
    // Base64.
    readonly paintedPdfs: Memo<string>;
}

// Few and small, except the painted images and PDFs: those are whole pictures, kept while they fit a budget of bytes.
export const createReadingMemo = (limit = 256): ReadingMemo => ({
    texts: createMemo(limit),
    images: createMemo(limit),
    painted: createPictureMemo(PAINTED_IMAGES_BYTES, (image) => image.data),
    pdfs: createMemo(Math.max(1, Math.floor(limit / 8))),
    paintedPdfs: createPictureMemo(PAINTED_PDFS_BYTES, (data) => data),
});

// A PDF by its media type, or by its first bytes ("%PDF-") when it came as anything else.
const PDF = /^application\/pdf\b/iu;
const isPdf = (binary: ShieldBinary): boolean => PDF.test(binary.mediaType) || binary.data.startsWith("JVBERi0");

// An image or document a request names by its address, fetched here so what is checked is what is sent. Bounded in
// size and time; a PDF may run larger than a picture.
const IMAGE_FETCH_LIMIT = 20 * 1024 * 1024;
const DOCUMENT_FETCH_LIMIT = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

const fetchRemote = async (url: string, accepts: (type: string) => boolean, limit: number, send: typeof fetch): Promise<ShieldBinary | undefined> => {
    if (!/^https?:\/\//iu.test(url)) {
        return undefined;
    }
    try {
        const response = await send(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
        const type = response.headers.get("content-type") ?? "";
        const length = Number(response.headers.get("content-length") ?? "0");
        if (!response.ok || !accepts(type.toLowerCase()) || length > limit) {
            return undefined;
        }
        // Counted as it streams, since a chunked answer declares no length for the check above to refuse.
        const { bytes, truncated } = await readCappedBytes(response, limit);
        return truncated ? undefined : { mediaType: type.split(";")[0]?.trim() ?? type, data: Buffer.from(bytes).toString("base64") };
    } catch {
        // allow(silent-catch): what cannot be fetched cannot be checked, which the caller answers by holding it back.
        return undefined;
    }
};

export const fetchRemoteImage = (url: string, send: typeof fetch = fetch): Promise<ShieldBinary | undefined> =>
    fetchRemote(url, (type) => type.startsWith("image/"), IMAGE_FETCH_LIMIT, send);

// Anything but a picture: whether it reads as a document is the readers' to say.
const fetchRemoteDocument = (url: string, send: typeof fetch = fetch): Promise<ShieldBinary | undefined> =>
    fetchRemote(url, (type) => type !== "" && !type.startsWith("image/"), DOCUMENT_FETCH_LIMIT, send);

export interface RequestShieldDeps {
    readonly masker: Masker;
    readonly readers: LocalReaders;
    readonly readings: ReadingMemo;
    readonly images: PrivacyImages;
    readonly tally: ShieldTally;
    // Where the tokens this request gives the provider are gathered, by key (`PERSON_3`), for the restore that reads its
    // answer (masker.ts RestoreScope): in its text, and painted into its images and PDFs.
    readonly given?: Set<string> | undefined;
    // Where each painted image is kept beside the picture it was, for the owner to peek at; none keeps nothing.
    readonly archive?: PrivacyImageArchive;
    // What this conversation's requests already sent this provider, re-sent as it went (sent-forms.ts); none masks every
    // part afresh.
    readonly sent?: SentScope | undefined;
    // Where an image or a document named by its address is fetched from; the network unless a test says otherwise.
    readonly fetchImage?: (url: string) => Promise<ShieldBinary | undefined>;
    readonly fetchDocument?: (url: string) => Promise<ShieldBinary | undefined>;
}

const keyOf = (binary: ShieldBinary): string => createHash("sha1").update(binary.mediaType).update("\0").update(binary.data).digest("base64url");

// The memo's answer, or the reader's, remembered; `fresh` when the reader ran, so a re-sent image counts once.
const remembered = async <T>(memo: Memo<T>, binary: ShieldBinary, read: (data: Buffer) => Promise<T | undefined>) => {
    const key = keyOf(binary);
    const hit = memo.get(key);
    if (hit !== null) {
        return { key, value: hit, fresh: false };
    }
    const value = await read(Buffer.from(binary.data, "base64"));
    memo.set(key, value);
    return { key, value, fresh: true };
};

// A PDF bound for the provider, never as text (pdf-pages.ts): its pages drawn and read here, the words of all of them
// checked as one, each page painted over where its values are, and the pages bound again into a PDF of pictures. Held
// back when it cannot be read, or when its pictures could not be checked and pictures may not go unchecked.
const maskPdf = async (
    { masker, readers, readings, images, tally, given }: Pick<RequestShieldDeps, "masker" | "readers" | "readings" | "images" | "tally" | "given">,
    source: ShieldBinary,
): Promise<DocumentVerdict> => {
    const reading = await remembered(readings.pdfs, source, readers.readPdf);
    if (reading.value === undefined || (!reading.value.pixels && images === "mask")) {
        return { text: WITHHELD_DOCUMENT };
    }
    const { pages } = reading.value;
    const words = documentWords(pages);
    const found = await masker.find(words.text, words.keep);
    gather(
        given,
        found.spans.map((span) => span.token),
    );
    addCounts(tally.counts, found.counts);
    addFound(tally, found.found);
    const regions = pages.map((page, index) => regionsFor(page.lines, words.onPage(found.spans, index), page));
    const paintKey = createHash("sha1").update(reading.key).update("\0").update(JSON.stringify(regions)).digest("base64url");
    let painted = readings.paintedPdfs.get(paintKey);
    if (painted === null) {
        const drawn = await readers.drawPdf(Buffer.from(source.data, "base64"));
        painted = (drawn === undefined ? undefined : await paintedPdf(drawn, pages, regions))?.toString("base64");
        readings.paintedPdfs.set(paintKey, painted);
    }
    return painted === undefined ? { text: WITHHELD_DOCUMENT } : { document: { mediaType: "application/pdf", data: painted } };
};

// An image or a PDF as this conversation already sent it, the tokens painted into it given again into `given`; or masked
// now (`make` gathering its tokens into the set it is handed) and kept so.
const sentOnce = async <V>(
    given: Set<string> | undefined,
    before: { readonly verdict: V; readonly given: readonly string[] } | undefined,
    make: (into: Set<string>) => Promise<V>,
    keep: (verdict: V, tokens: readonly string[]) => void,
): Promise<V> => {
    if (before !== undefined) {
        for (const key of before.given) {
            given?.add(key);
        }
        return before.verdict;
    }
    const into = new Set<string>();
    const verdict = await make(into);
    for (const key of into) {
        given?.add(key);
    }
    keep(verdict, [...into]);
    return verdict;
};

// The image with what the reader found painted over, or the note that holds it back when it could not be read; the tokens
// painted in gathered `into`.
const maskImage = async (
    { masker, readers, readings, tally, archive }: Pick<RequestShieldDeps, "masker" | "readers" | "readings" | "tally"> & { readonly archive: PrivacyImageArchive | undefined },
    source: ShieldBinary,
    into: Set<string>,
): Promise<ImageVerdict> => {
    const reading = await remembered(readings.images, source, readers.readImage);
    if (reading.value === undefined) {
        tally.images += reading.fresh ? 1 : 0;
        return { text: WITHHELD_IMAGE };
    }
    const { lines } = reading.value;
    const found = await masker.find(readingText(lines), (spans) => distinctFinds(lines, spans));
    gather(
        into,
        found.spans.map((span) => span.token),
    );
    addCounts(tally.counts, found.counts);
    // An animation goes as the one frame that was read, painted or not: the frames after it were never checked.
    if (found.spans.length === 0 && (reading.value.frames ?? 1) <= 1) {
        return "keep";
    }
    const regions = regionsFor(reading.value.lines, found.spans, reading.value);
    const paintKey = createHash("sha1").update(reading.key).update("\0").update(JSON.stringify(regions)).digest("base64url");
    let painted = readings.painted.get(paintKey);
    if (painted === null) {
        painted = await paintRegions(Buffer.from(source.data, "base64"), regions);
        readings.painted.set(paintKey, painted);
    }
    // Kept under the painting's own key: the same picture painted for another policy is another pair. Written on the
    // side, since a picture the owner could not peek at later costs the request nothing.
    const kept = painted !== undefined && archive !== undefined && found.spans.length > 0 ? paintKey : undefined;
    if (kept !== undefined && painted !== undefined) {
        // allow(silent-catch): the archive is the owner's peek, never a reason to hold the request back
        void archive?.keep(kept, { mediaType: source.mediaType, data: source.data }, painted).catch(() => undefined);
    }
    addFound(tally, found.found, { id: kept });
    tally.images += reading.fresh ? 1 : 0;
    return painted === undefined ? { text: WITHHELD_IMAGE } : { image: painted };
};

export const maskingShield = ({
    masker,
    readers,
    readings,
    images,
    tally,
    given,
    archive,
    sent,
    fetchImage = fetchRemoteImage,
    fetchDocument = fetchRemoteDocument,
}: RequestShieldDeps): RequestShield => {
    // A string as this conversation already sent it, its tokens given again; or masked now and kept so.
    const counted = async (pass: "mask" | "own", text: string): Promise<string> => {
        const before = sent?.text(pass, text);
        if (before !== undefined) {
            gather(given, [before]);
            return before;
        }
        const result = await masker[pass](text);
        addCounts(tally.counts, result.counts);
        addFound(tally, result.found);
        gather(given, [result.text]);
        sent?.keep(text, { kind: pass, text: result.text });
        return result.text;
    };
    const mask = async (text: string): Promise<string> => counted("mask", text);
    const sentImage = async (source: ShieldBinary): Promise<ImageVerdict> => {
        const key = keyOf(source);
        return sentOnce(
            given,
            sent?.image(key),
            async (into) => maskImage({ masker, readers, readings, tally, archive }, source, into),
            (verdict, tokens) => sent?.keep(key, { kind: "image", verdict, given: tokens }),
        );
    };
    const sentPdf = async (source: ShieldBinary): Promise<DocumentVerdict> => {
        const key = keyOf(source);
        return sentOnce(
            given,
            sent?.pdf(key),
            async (into) => maskPdf({ masker, readers, readings, images, tally, given: into }, source),
            (verdict, tokens) => sent?.keep(key, { kind: "pdf", verdict, given: tokens }),
        );
    };
    return {
        mask,
        own: async (text) => counted("own", text),
        note: SHIELD_NOTE,
        image: async (image) => {
            if (images === "allow") {
                return "keep";
            }
            if (image.mediaType !== "url") {
                return sentImage(image);
            }
            // By address, the image is fetched and checked here and goes inline, masked or not: what the provider would
            // have fetched itself could differ from what was checked.
            const fetched = await fetchImage(image.data);
            if (fetched === undefined) {
                tally.images += 1;
                return { text: WITHHELD_IMAGE };
            }
            const verdict = await sentImage(fetched);
            return verdict === "keep" ? { image: fetched } : verdict;
        },
        // A PDF goes as a PDF of its pages painted over; any other document the readers can read goes as its masked
        // text; the rest, and what cannot be fetched or read, is held back. By address, it is fetched and goes inline.
        document: async (document) => {
            tally.documents += 1;
            const source = document.mediaType === "url" ? await fetchDocument(document.data) : document;
            if (source === undefined) {
                return { text: WITHHELD_DOCUMENT };
            }
            if (isPdf(source)) {
                return sentPdf(source);
            }
            const { value: text } = await remembered(readings.texts, source, async (data) => readers.readDocument(data, source.mediaType));
            return text === undefined ? { text: WITHHELD_DOCUMENT } : { text: `${READ_DOCUMENT}\n${await mask(text)}` };
        },
    };
};

// Watch mode: the same tally, nothing replaced, nothing read. The body built with it is thrown away.
export const watchingShield = ({ masker, tally, images }: Pick<RequestShieldDeps, "masker" | "tally" | "images">): RequestShield => {
    const watched = async (pass: Masker["mask"], text: string): Promise<string> => {
        const result = await pass(text);
        addCounts(tally.counts, result.counts);
        addFound(tally, result.found);
        return text;
    };
    return {
        mask: async (text) => watched(masker.mask, text),
        own: async (text) => watched(masker.own, text),
        note: undefined,
        image: async () => {
            // What masking would have done to it: an allowed image would have gone as it is, and counts for nothing.
            if (images !== "allow") {
                tally.images += 1;
            }
            return "keep";
        },
        document: async () => {
            tally.documents += 1;
            return "keep";
        },
    };
};
