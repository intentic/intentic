// Cuts each look's picture for the page: `node scripts/plate-art.mjs [look...]`, from _site/site. The masters are
// src/assets/plate/<look>.png and the cuts public/assets/plate/<look>-{wide,phone}.avif, the names a look's stylesheet and the
// page's preloads both use (src/styles/looks/README.md). A CSS background, not astro:assets (imports only), so the output is
// committed. 10-bit AVIF, since a dark sky bands in 8.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

const root = join(import.meta.dirname, "..");
const OUT_DIR = join(root, "public/assets/plate");

/** The desktop's cut, 16:9 in every look (`--role-plate-ratio`). */
const WIDE = { width: 2400, height: 1350 };
/** A phone's cut is the same shape, unless the look has a picture that survives being cropped to a portrait. */
const PHONE = { width: 900, height: 506 };

/**
 * `phone` is the box a phone's cut is resized to, `left` where in the picture its crop starts (0 to 1 of the room there is).
 * @type {Record<string, { quality: number, phone?: { width: number, height: number, left: number } }>}
 */
const PLATES = {
    // The glow and the left-hand pines, which is the half of the picture a portrait has room for.
    sunset: { quality: 58, phone: { width: 1080, height: 1350, left: 0.16 } },
    sanctum: { quality: 46 },
    paper: { quality: 46 },
};

const asked = process.argv.slice(2);
await mkdir(OUT_DIR, { recursive: true });
for (const [look, { quality, phone }] of Object.entries(PLATES)) {
    if (asked.length > 0 && !asked.includes(look)) {
        continue;
    }
    const master = join(root, "src/assets/plate", `${look}.png`);
    const { width = 0, height = 0 } = await sharp(master).metadata();
    const portrait = phone === undefined ? undefined : Math.round((height * phone.width) / phone.height);
    const cuts = [
        { name: "wide", box: WIDE, crop: undefined },
        {
            name: "phone",
            box: phone ?? PHONE,
            crop:
                portrait === undefined || phone === undefined
                    ? undefined
                    : { left: Math.round((width - portrait) * phone.left), top: 0, width: portrait, height },
        },
    ];
    for (const { name, box, crop } of cuts) {
        const source = crop === undefined ? sharp(master) : sharp(master).extract(crop);
        const buffer = await source
            .resize(box.width, box.height, { fit: "fill", kernel: "lanczos3" })
            .avif({ quality, effort: 9, chromaSubsampling: "4:4:4", bitdepth: 10 })
            .toBuffer();
        await writeFile(join(OUT_DIR, `${look}-${name}.avif`), buffer);
        console.log(`${look}-${name}.avif  ${box.width}×${box.height}  ${(buffer.length / 1024).toFixed(1)} KB`);
    }
}
