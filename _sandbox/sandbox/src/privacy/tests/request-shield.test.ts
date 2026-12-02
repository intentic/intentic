import { PRIVACY_REPLACEMENTS_MAX } from "@intentic/sandbox-contract/schemas/privacy";
import sharp from "sharp";
import type { OcrLine } from "@intentic/ocr/paddle-ocr";
import { createMaskMemo, createMasker } from "../masker.js";
import { memoryPrivacyImages } from "../privacy-images.js";
import { privacySliceFake } from "../privacy-slice.testing.js";
import type { PdfReading } from "../pdf-pages.js";
import type { ImageReading, LocalReaders } from "../readers.js";
import { tokenOf } from "../tokens.js";
import { createReadingMemo, emptyTally, maskingShield, watchingShield } from "../gateway/request-shield.js";
import { createSentForms, sentScope } from "../gateway/sent-forms.js";
import type { ShieldBinary } from "../gateway/shield-types.js";

// What an image or a PDF bound for an untrusted provider becomes: masked, an image goes with what the reader finds in
// it painted over; one that cannot be read is held back rather than sent unchecked; allowed, it goes as it is. A PDF
// goes as its masked text.

const PESEL = "44051401458";
const PDF = Buffer.from("%PDF-1.7 fake").toString("base64");
const NATIONAL_ID_1 = tokenOf("NATIONAL_ID", 1);
// What the log keeps of the number read off the page: its token, and the line as the painted picture reads.
const IMAGE_REPLACEMENT = { token: NATIONAL_ID_1, class: "national-id" as const, excerpt: `PESEL ${NATIONAL_ID_1}`, image: true };

// A grey page 200 x 40 with one line of text across it, as the reader would report it: "PESEL <number>", each character
// an equal share of the line's width.
const WIDTH = 200;
const HEIGHT = 40;
const GREY = 128;
const page = async (): Promise<string> =>
    (
        await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: GREY, g: GREY, b: GREY } } })
            .png()
            .toBuffer()
    ).toString("base64");

// page() as pdftoppm would draw it: a JPEG.
const drawnPage = async (): Promise<Buffer> =>
    sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: GREY, g: GREY, b: GREY } } })
        .jpeg()
        .toBuffer();

const lineOf = (text: string): OcrLine => {
    const chars = [...text];
    return {
        text,
        score: 0.99,
        corners: [
            { x: 0, y: 10 },
            { x: WIDTH, y: 10 },
            { x: WIDTH, y: 30 },
            { x: 0, y: 30 },
        ],
        chars: chars.map((char, index) => ({ char, from: index / chars.length, to: (index + 1) / chars.length })),
        column: 1 / chars.length,
        vertical: false,
    };
};

// A reader of pages like page(): an image or a PDF of one such page holds `text`, any other document reads as it. A
// PDF's pictures are checked unless `pixels` says the text reader is missing.
const readers = (text: string | undefined, pixels = true): LocalReaders & { reads: number } => {
    const reader = {
        reads: 0,
        ocr: async () => text !== undefined,
        readImage: async (): Promise<ImageReading | undefined> => {
            reader.reads += 1;
            return text === undefined ? undefined : { width: WIDTH, height: HEIGHT, lines: text === "" ? [] : [lineOf(text)] };
        },
        readPdf: async (): Promise<PdfReading | undefined> => {
            reader.reads += 1;
            return text === undefined ? undefined : { pages: [{ width: WIDTH, height: HEIGHT, lines: text === "" ? [] : [lineOf(text)] }], pixels };
        },
        drawPdf: async () => (text === undefined ? undefined : [await drawnPage()]),
        readDocument: async (data: Buffer, mediaType: string) => (mediaType === "text/plain" ? data.toString("utf8") : undefined),
    };
    return reader;
};

const shieldWith = (images: "mask" | "allow", reader: LocalReaders, fetchImage?: (url: string) => Promise<ShieldBinary | undefined>) => {
    const { privacyShield } = privacySliceFake();
    const masker = createMasker({
        vault: privacyShield.vault,
        policy: { classes: ["national-id"], allow: [], names: "dictionary" },
        memo: createMaskMemo(),
    });
    const tally = emptyTally();
    const readings = createReadingMemo();
    return {
        tally,
        shield: maskingShield({ masker, readers: reader, readings, images, tally, ...(fetchImage === undefined ? {} : { fetchImage }) }),
    };
};

// The shade of the painted image at one point: what the reader's line held there is either still grey or covered.
const shadeAt = async (image: ShieldBinary, x: number, y: number): Promise<number> => {
    const { data, info } = await sharp(Buffer.from(image.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    return data[(y * info.width + x) * info.channels] ?? -1;
};

test("masked, an image goes as the same picture with the value painted over and its label left", async () => {
    const reader = readers(`PESEL ${PESEL}`);
    const { shield, tally } = shieldWith("mask", reader);
    const out = await shield.image({ mediaType: "image/png", data: await page() });
    if (typeof out === "string" || !("image" in out)) {
        throw new Error(`expected a painted image, got ${JSON.stringify(out)}`);
    }
    expect(out.image.mediaType).toBe("image/png");
    // "PESEL " is the first sixth of the line and stays; the number's stretch is covered in white.
    expect(await shadeAt(out.image, 10, 20)).toBe(GREY);
    expect(await shadeAt(out.image, 150, 11)).toBe(255);
    expect(tally).toEqual({ counts: { "national-id": 1 }, images: 1, documents: 0, replacements: [IMAGE_REPLACEMENT] });
});

test("the same image, re-sent, is read once and goes as the same bytes, counted once", async () => {
    const reader = readers(`PESEL ${PESEL}`);
    const { shield, tally } = shieldWith("mask", reader);
    const image = { mediaType: "image/png", data: await page() };
    const first = await shield.image(image);
    const second = await shield.image(image);
    expect(second).toEqual(first);
    expect(reader.reads).toBe(1);
    expect(tally).toEqual({ counts: { "national-id": 1 }, images: 1, documents: 0, replacements: [IMAGE_REPLACEMENT] });
});

test("a painted image is kept beside the picture it was, and the log's replacement names it", async () => {
    const { privacyShield } = privacySliceFake();
    const masker = createMasker({
        vault: privacyShield.vault,
        policy: { classes: ["national-id"], allow: [], names: "dictionary" },
        memo: createMaskMemo(),
    });
    const tally = emptyTally();
    const archive = memoryPrivacyImages();
    const shield = maskingShield({ masker, readers: readers(`PESEL ${PESEL}`), readings: createReadingMemo(), images: "mask", tally, archive });
    const before = { mediaType: "image/png", data: await page() };
    const out = await shield.image(before);
    if (typeof out === "string" || !("image" in out)) {
        throw new Error(`expected a painted image, got ${JSON.stringify(out)}`);
    }
    const imageId = tally.replacements[0]?.imageId;
    expect(imageId).toMatch(/^[A-Za-z0-9_-]{16,64}$/u);
    expect(tally.replacements).toEqual([{ ...IMAGE_REPLACEMENT, imageId }]);
    expect(await archive.read(imageId ?? "")).toEqual({ at: expect.any(String), before, after: out.image });
});

test("an image with nothing personal on it is never kept", async () => {
    const { privacyShield } = privacySliceFake();
    const masker = createMasker({
        vault: privacyShield.vault,
        policy: { classes: ["national-id"], allow: [], names: "dictionary" },
        memo: createMaskMemo(),
    });
    const archive = memoryPrivacyImages();
    const shield = maskingShield({ masker, readers: readers("Hello"), readings: createReadingMemo(), images: "mask", tally: emptyTally(), archive });
    expect(await shield.image({ mediaType: "image/png", data: await page() })).toBe("keep");
    expect(archive.pairs.size).toBe(0);
});

test("an image with nothing personal on it goes as it is", async () => {
    const { shield, tally } = shieldWith("mask", readers("Faktura nr 12/2026"));
    expect(await shield.image({ mediaType: "image/png", data: await page() })).toBe("keep");
    const { shield: blank } = shieldWith("mask", readers(""));
    expect(await blank.image({ mediaType: "image/png", data: await page() })).toBe("keep");
    expect(tally).toEqual({ counts: {}, images: 0, documents: 0, replacements: [] });
});

// The reader reads an animation's first frame; the frames after it are as able to carry a number, and were never read.
test("an animation goes as the one frame that was read, never whole, even with nothing found on it", async () => {
    const frame = (shade: number): Promise<Buffer> =>
        sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: shade, g: shade, b: shade } } })
            .png()
            .toBuffer();
    const gif = await sharp([await frame(255), await frame(GREY)], { join: { animated: true } })
        .gif()
        .toBuffer();
    const blank: LocalReaders = {
        ocr: async () => true,
        readImage: async () => ({ width: WIDTH, height: HEIGHT, lines: [], frames: 2 }),
        readPdf: async () => undefined,
        drawPdf: async () => undefined,
        readDocument: async () => undefined,
    };
    const { shield } = shieldWith("mask", blank);
    const out = await shield.image({ mediaType: "image/gif", data: gif.toString("base64") });
    if (out === "keep" || !("image" in out)) {
        throw new Error(`expected the first frame alone, got ${JSON.stringify(out)}`);
    }
    const sent = await sharp(Buffer.from(out.image.data, "base64")).metadata();
    expect(sent.pages ?? 1).toBe(1);
    // The first frame, white, as it was read.
    expect(await shadeAt(out.image, 10, 20)).toBe(255);
});

test("an image that cannot be read is held back rather than sent unchecked", async () => {
    const { shield, tally } = shieldWith("mask", readers(undefined));
    expect(JSON.stringify(await shield.image({ mediaType: "image/png", data: await page() }))).toContain("withheld");
    expect(tally.images).toBe(1);
});

test("an image named by its address is fetched, checked, and goes inline; one that will not fetch is held back", async () => {
    const fetched = { mediaType: "image/png", data: await page() };
    const asked: string[] = [];
    const { shield } = shieldWith("mask", readers("Faktura nr 12/2026"), async (url) => {
        asked.push(url);
        return fetched;
    });
    expect(await shield.image({ mediaType: "url", data: "https://example.com/scan.png" })).toEqual({ image: fetched });
    expect(asked).toEqual(["https://example.com/scan.png"]);
    const { shield: offline } = shieldWith("mask", readers("anything"), async () => undefined);
    expect(JSON.stringify(await offline.image({ mediaType: "url", data: "https://example.com/scan.png" }))).toContain("withheld");
});

test("allowed, an image goes as it is, is never read and counts for nothing", async () => {
    const reader = readers(`PESEL ${PESEL}`);
    const { shield, tally } = shieldWith("allow", reader);
    expect(await shield.image({ mediaType: "image/png", data: await page() })).toBe("keep");
    expect(reader.reads).toBe(0);
    expect(tally.images).toBe(0);
});

test("a PDF goes as a PDF of its pages with the value painted over, never as text", async () => {
    const { shield, tally } = shieldWith("mask", readers(`Umowa z PESEL ${PESEL}`));
    const out = await shield.document({ mediaType: "application/pdf", data: PDF });
    if (out === "keep" || !("document" in out)) {
        throw new Error(`the PDF did not go as a PDF: ${JSON.stringify(out)}`);
    }
    expect(out.document.mediaType).toBe("application/pdf");
    const pdf = Buffer.from(out.document.data, "base64");
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // One page, the drawn picture painted over: not the picture as drawn.
    expect(pdf.toString("latin1")).toContain("/Count 1");
    expect(pdf.includes(await drawnPage())).toBe(false);
    expect(pdf.toString("latin1")).not.toContain(PESEL);
    expect(tally.documents).toBe(1);
    expect(tally.counts).toEqual({ "national-id": 1 });
    expect(tally.replacements).toEqual([{ token: NATIONAL_ID_1, class: "national-id", excerpt: `Umowa z PESEL ${NATIONAL_ID_1}` }]);
    // With nothing found it still goes as pictures, never as the PDF it was.
    const clean = await shieldWith("mask", readers("Umowa")).shield.document({
        mediaType: "application/octet-stream",
        data: Buffer.from("%PDF-1.7 fake").toString("base64"),
    });
    expect(clean !== "keep" && "document" in clean).toBe(true);
});

test("a PDF that cannot be read, or whose pictures no reader checked while pictures are masked, is withheld", async () => {
    const withheld = async (reader: LocalReaders, images: "mask" | "allow") =>
        JSON.stringify(await shieldWith(images, reader).shield.document({ mediaType: "application/pdf", data: PDF })).includes("withheld");
    expect(await withheld(readers(undefined), "mask")).toBe(true);
    expect(await withheld(readers(`PESEL ${PESEL}`, false), "mask")).toBe(true);
    // Pictures may go unchecked: the text layer alone is painted over.
    expect(await withheld(readers(`PESEL ${PESEL}`, false), "allow")).toBe(false);
});

test("another document goes as its masked text; one nothing here reads is withheld", async () => {
    const { shield, tally } = shieldWith("mask", readers(""));
    const out = await shield.document({ mediaType: "text/plain", data: Buffer.from(`Umowa z PESEL ${PESEL}`).toString("base64") });
    expect(JSON.stringify(out)).toContain(NATIONAL_ID_1);
    expect(JSON.stringify(out)).not.toContain(PESEL);
    expect(tally.documents).toBe(1);
    expect(JSON.stringify(await shield.document({ mediaType: "application/msword", data: PDF.replace("JVBER", "AAAA") }))).toContain("withheld");
});

test("watching counts what masking would have checked and changes nothing", async () => {
    const { privacyShield } = privacySliceFake();
    const masker = createMasker({
        vault: privacyShield.vault,
        policy: { classes: ["national-id"], allow: [], names: "dictionary" },
        memo: createMaskMemo(),
    });
    const tally = emptyTally();
    const shield = watchingShield({ masker, tally, images: "mask" });
    expect(await shield.mask(`PESEL ${PESEL}`)).toBe(`PESEL ${PESEL}`);
    expect(await shield.image({ mediaType: "image/png", data: await page() })).toBe("keep");
    expect(shield.note).toBeUndefined();
    // What it would have become is recorded all the same, which is what lets the owner judge before masking.
    expect(tally).toEqual({
        counts: { "national-id": 1 },
        images: 1,
        documents: 0,
        replacements: [{ token: NATIONAL_ID_1, class: "national-id", excerpt: `PESEL ${NATIONAL_ID_1}` }],
    });
});

test("a request keeps the first of each token for the log, and no more than the log's share", async () => {
    const { privacyShield } = privacySliceFake();
    const masker = createMasker({
        vault: privacyShield.vault,
        policy: { classes: ["email"], allow: [], names: "dictionary" },
        memo: createMaskMemo(),
    });
    const tally = emptyTally();
    const shield = maskingShield({ masker, readers: readers(undefined), readings: createReadingMemo(), images: "mask", tally });
    await shield.mask("write to first@acme-legal.pl");
    await shield.mask("again first@acme-legal.pl, and then the rest");
    for (let index = 0; index < PRIVACY_REPLACEMENTS_MAX + 3; index += 1) {
        await shield.mask(`copy to person${index}@acme-legal.pl`);
    }
    expect(tally.counts.email).toBe(PRIVACY_REPLACEMENTS_MAX + 5);
    expect(tally.replacements).toHaveLength(PRIVACY_REPLACEMENTS_MAX);
    expect(new Set(tally.replacements.map((each) => each.token)).size).toBe(PRIVACY_REPLACEMENTS_MAX);
    expect(tally.replacements[0]).toEqual({ token: tokenOf("EMAIL", 1), class: "email", excerpt: `write to ${tokenOf("EMAIL", 1)}` });
});

// What a conversation already sent a provider goes again as it went (sent-forms.ts): on 2026-12-02 a name the vault
// learned mid-conversation re-masked a file listing the provider had read minutes before, and the next request missed
// the provider's cache back to its instructions. Each test first shows the vault's new value masked where nothing was
// sent before, so a pass is never a value the masker failed to find.
describe("sent as sent", () => {
    const NAME = "Qzarnwick Teodorski";
    const setup = () => {
        const { privacyShield } = privacySliceFake();
        const masker = createMasker({
            vault: privacyShield.vault,
            policy: { classes: ["person-name", "national-id"], allow: [], names: "dictionary" },
            memo: createMaskMemo(),
        });
        const forms = createSentForms();
        const request = (conversationId: string, provider = "claude", reader: LocalReaders = readers(undefined)) => {
            const given = new Set<string>();
            const shield = maskingShield({ masker, readers: reader, readings: createReadingMemo(), images: "mask", tally: emptyTally(), given, sent: sentScope(forms, conversationId, provider) });
            return { shield, given };
        };
        return { vault: privacyShield.vault, request };
    };

    test("a string a conversation already sent goes as it went after the vault learns a value in it, and anywhere else masked", async () => {
        const { vault, request } = setup();
        const text = `call summary, ${NAME}, final`;
        expect(await request("c1").shield.mask(text)).toBe(text);
        await vault.load();
        vault.tokenFor(NAME, "person-name");
        expect(await request("c1").shield.mask(text)).toBe(text);
        // The same string in another conversation, or to another provider in this one, is masked with what the vault knows.
        expect(await request("c2").shield.mask(text)).not.toContain(NAME);
        expect(await request("c1", "codex").shield.mask(text)).not.toContain(NAME);
        // A new string in the conversation that sent the old one is masked in full too.
        expect(await request("c1").shield.mask(`${NAME} called back`)).not.toContain(NAME);
    });

    test("re-sent, a string's tokens are given again, so the reply may still write them back", async () => {
        const { request } = setup();
        const text = `PESEL ${PESEL}`;
        const first = await request("c1").shield.mask(text);
        expect(first).toBe(`PESEL ${NATIONAL_ID_1}`);
        const again = request("c1");
        expect(await again.shield.mask(text)).toBe(first);
        expect([...again.given]).toEqual(["NATIONAL_ID_1"]);
    });

    test("a painted image a conversation already sent goes as the same bytes after the vault learns more in it, its tokens given again", async () => {
        const { vault, request } = setup();
        const reader = readers(`PESEL ${PESEL} ${NAME}`);
        const image = { mediaType: "image/png", data: await page() };
        const first = await request("c1", "claude", reader).shield.image(image);
        await vault.load();
        vault.tokenFor(NAME, "person-name");
        const again = request("c1", "claude", reader);
        expect(await again.shield.image(image)).toEqual(first);
        expect([...again.given]).toEqual(["NATIONAL_ID_1"]);
        // Elsewhere the name the vault learned is painted over too, so the picture differs.
        const elsewhere = request("c2", "claude", reader);
        expect(await elsewhere.shield.image(image)).not.toEqual(first);
        expect([...elsewhere.given].sort()).toEqual(["NATIONAL_ID_1", "PERSON_1"]);
    });

    test("without a conversation to name, nothing is kept and every request is masked afresh", () => {
        expect(sentScope(createSentForms(), undefined, "claude")).toBeUndefined();
    });
});
