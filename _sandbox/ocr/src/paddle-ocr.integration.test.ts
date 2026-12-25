import sharp from "sharp";
import { requires } from "@intentic/testing/requires";
import { ocrInstalled, ocrModelDir } from "./models.js";
import { type LoadedTextReader, loadTextReader, pageText } from "./paddle-ocr.js";
import { decodeImage } from "./raster.js";

// The reader against the real PP-OCRv6 models, where they are (the privacy pack, and the CI image) and what it reads off
// a picture drawn here.

const ocr = requires(ocrInstalled(), `the PP-OCRv6 models at ${ocrModelDir()} (the privacy image pack)`);

let reader: LoadedTextReader | undefined;
beforeAll(async () => {
    reader = ocr.runs ? await loadTextReader() : undefined;
});
// Its model sessions are native memory the process would otherwise hold to the end of the run.
afterAll(async () => {
    await reader?.release();
});

// A page on its head with no orientation tag to say so, as a scanner or a phone can leave it: read the right way up,
// the reader found a few characters of nothing in it, and the shield sent it as it was.
test.skipIf(!ocr.runs)(ocr.title("a page upside down is read, its lines placed where they are on the picture"), async () => {
    const width = 1200;
    const height = 500;
    const lines = ["Klient numer 4815162342", "Faktura z dnia 12.03.2026", "Razem do zaplaty 120,00"];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${lines
        .map((text, index) => `<text x="60" y="${90 + index * 70}" font-family="DejaVu Sans, sans-serif" font-size="40" fill="#111">${text}</text>`)
        .join("")}</svg>`;
    const upright = await sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
        .composite([{ input: Buffer.from(svg) }])
        .png()
        .toBuffer();
    // Turned in a pipeline of its own: in one, sharp turns the blank page before it draws on it.
    const page = await sharp(upright)
        .rotate(180)
        .png()
        .toBuffer();
    const image = await decodeImage(page);
    if (image === undefined || reader === undefined) {
        throw new Error("the page did not decode, or the reader did not load");
    }
    const read = await reader.read(image.rgba);
    expect(pageText(read)).toContain("4815162342");
    // Drawn in the page's upper left, so turned over it sits in the picture's lower right.
    const found = read.find((line) => line.text.includes("4815162342"));
    expect(Math.min(...(found?.corners.map((point) => point.y) ?? [0]))).toBeGreaterThan(height / 2);
    expect(Math.min(...(found?.corners.map((point) => point.x) ?? [0]))).toBeGreaterThan(width / 4);
}, 180_000);
