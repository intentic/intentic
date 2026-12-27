import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { pictureTime } from "./catalogue.mjs";
import { keep } from "./keep.mjs";

// A window the size the README's are taken at, with one box drawn on it.
const picture = (box, size = { width: 1440, height: 900 }) =>
    sharp({ create: { ...size, channels: 3, background: "#171c29" } })
        .composite([{ input: { create: { ...box, channels: 3, background: "#efe3cd" } }, left: 300, top: 300 }])
        .png()
        .toBuffer();

describe("keep", () => {
    const folder = mkdtempSync(join(tmpdir(), "shots-"));
    const target = join(folder, "set", "board.webp");
    const bytes = () => readFileSync(target).toString("base64");
    afterAll(() => rmSync(folder, { recursive: true }));

    it("writes a picture that is not there yet, and leaves one that shows the same", async () => {
        expect(await keep(await picture({ width: 200, height: 60 }), target)).toBe(true);
        const first = bytes();
        expect(await keep(await picture({ width: 200, height: 60 }), target)).toBe(false);
        expect(bytes()).toBe(first);
    });

    it("lets a pixel here and there go by, and writes a control that moved or grew", async () => {
        const first = bytes();
        expect(await keep(await picture({ width: 201, height: 60 }), target)).toBe(false);
        expect(bytes()).toBe(first);
        expect(await keep(await picture({ width: 260, height: 60 }), target)).toBe(true);
        expect(bytes()).not.toBe(first);
    });

    it("writes a picture of another size, and any when forced", async () => {
        expect(await keep(await picture({ width: 260, height: 60 }, { width: 1440, height: 880 }), target)).toBe(true);
        expect(await keep(await picture({ width: 260, height: 60 }, { width: 1440, height: 880 }), target, { force: true })).toBe(true);
    });

    it("keeps an upload form's PNG in all its colours, and lets a larger change go by where told to", async () => {
        const kit = join(folder, "kit", "board.png");
        const sky = await sharp({ create: { width: 512, height: 64, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 30 }, background: "#000000" } })
            .png()
            .toBuffer();
        expect(await keep(sky, kit)).toBe(true);
        expect(await sharp(kit).metadata()).toMatchObject({ format: "png", isPalette: false });

        const board = join(folder, "kit", "fleet.png");
        await keep(await picture({ width: 200, height: 60 }), board);
        expect(await keep(await picture({ width: 260, height: 60 }), board, { share: 0.02 })).toBe(false);
        expect(await keep(await picture({ width: 900, height: 60 }), board, { share: 0.02 })).toBe(true);
    });
});

describe("pictureTime", () => {
    it("is the first Tuesday of the quarter, whatever the day in it", () => {
        expect(pictureTime(new Date("2026-12-27T01:00:00Z")).toISOString()).toBe("2026-10-06T14:20:00.000Z");
        expect(pictureTime(new Date("2027-01-01T00:00:00Z")).toISOString()).toBe("2027-01-05T14:20:00.000Z");
        expect(pictureTime(new Date("2027-06-30T23:00:00Z")).toISOString()).toBe("2027-04-06T14:20:00.000Z");
    });
});
