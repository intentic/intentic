import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { stateRelPath } from "../../state-paths.js";
import { diskTree } from "../disk-tree.testing.js";
import { workspaceThumbnail } from "./workspace-thumbnail.js";

// The same table entry the module under test builds its cache dir from, so the two cannot drift.
const CACHE = stateRelPath(".intentic/local/cache/", "thumbnails");

const picture = (width: number, height: number): Promise<Buffer> =>
    sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 90 } } }).png().toBuffer();

test("a rendition is the picture whole inside its box, never enlarged, in the format its reader decodes", async () => {
    const root = await diskTree({ "shot.png": await picture(1600, 1200), "wide.png": await picture(3000, 1000), "icon.png": await picture(64, 64) });
    const drawn = async (name: string, rendition: Parameters<typeof workspaceThumbnail>[2], avif = false) => {
        const thumbnail = (await workspaceThumbnail(root, join(root, name), rendition, avif))!;
        const { format, width, height } = await sharp(thumbnail.bytes).metadata();
        return [thumbnail.type, format, width, height];
    };
    expect(await drawn("shot.png", "tile")).toEqual(["image/webp", "webp", 256, 192]);
    // Twice a gallery row's height, for a sharp screen.
    expect(await drawn("shot.png", "gallery")).toEqual(["image/webp", "webp", 640, 480]);
    expect(await drawn("shot.png", "e768")).toEqual(["image/webp", "webp", 768, 576]);
    // A view keeps the picture's own size, up to what a viewer draws; sharp names AVIF by its container, HEIF.
    expect(await drawn("shot.png", "view", true)).toEqual(["image/avif", "heif", 1600, 1200]);
    expect(await drawn("wide.png", "view")).toEqual(["image/webp", "webp", 2560, 853]);
    // Smaller than the edge: its own pixels, which is how a reader knows it has the whole picture.
    expect(await drawn("icon.png", "e512")).toEqual(["image/webp", "webp", 64, 64]);
});

test("a strip tile is the top of the page at 16:10, not the whole page shrunk to a sliver", async () => {
    // Red over its first screenful and blue below: what a full-page capture looks like.
    const top = await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 220, g: 30, b: 30 } } }).png().toBuffer();
    const page = await sharp({ create: { width: 1440, height: 4000, channels: 3, background: { r: 30, g: 30, b: 220 } } })
        .composite([{ input: top, left: 0, top: 0 }])
        .png()
        .toBuffer();
    const root = await diskTree({ "page.png": page });
    const strip = await workspaceThumbnail(root, join(root, "page.png"), "strip");
    const { data, info } = await sharp(strip!.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([480, 300]);
    const middle = (150 * info.width + 240) * info.channels;
    expect(data[middle]!).toBeGreaterThan(data[middle + 2]!);
});

test("a picture is rendered once per version and format, and again when it changes, its time alone included", async () => {
    const root = await diskTree({ "shot.png": await picture(400, 400) });
    const file = join(root, "shot.png");
    const tagOf = async (avif = false): Promise<string> => (await workspaceThumbnail(root, file, "tile", avif))!.etag;
    const first = await tagOf();
    expect(await tagOf()).toBe(first);
    expect(await readdir(join(root, CACHE))).toHaveLength(1);
    // Each format is its own tag, so a cache keyed on Accept never serves the other.
    const avif = await tagOf(true);
    await utimes(file, new Date(), new Date(Date.now() + 60_000));
    const touched = await tagOf();
    await writeFile(file, await picture(640, 480));
    expect(new Set([first, avif, touched, await tagOf()]).size).toBe(4);
    expect(await readdir(join(root, CACHE))).toHaveLength(4);
});

test("a cache that cannot be written still draws, and leaves no partial file", async () => {
    // A file where the cache directory belongs: every write into it fails.
    const root = await diskTree({ "shot.png": await picture(800, 600), [CACHE]: "not a directory" });
    const thumbnail = await workspaceThumbnail(root, join(root, "shot.png"));
    expect((await sharp(thumbnail!.bytes).metadata()).format).toBe("webp");
    expect(await readdir(join(root, CACHE, ".."))).toEqual(["thumbnails"]);
});

test("a file there is no picture in has no thumbnail, and fails nothing", async () => {
    const root = await diskTree({ "broken.png": "this is not a png", "empty.png": "" });
    await mkdir(join(root, "folder.png"));
    for (const name of ["broken.png", "empty.png", "absent.png", "folder.png"]) {
        expect([name, await workspaceThumbnail(root, join(root, name))]).toEqual([name, undefined]);
    }
});

// More at once than there are render slots: each waits its turn and every one is answered.
test("a burst of renders larger than the slots all complete", async () => {
    const names = Array.from({ length: 7 }, (_, index) => `shot-${index}.png`);
    const root = await diskTree(Object.fromEntries(await Promise.all(names.map(async (name, index) => [name, await picture(320 + index, 240)] as const))));
    const drawn = await Promise.all(names.map((name) => workspaceThumbnail(root, join(root, name), "view", true)));
    expect(drawn.every((thumbnail) => thumbnail?.type === "image/avif")).toBe(true);
});
