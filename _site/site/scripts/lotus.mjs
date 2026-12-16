// Shared geometry for every icon ladder (favicons and the editor's, desktop OS icons, the browser extension, the
// Android and iOS apps): crop, square box and ember colour applied to the lotus in `src/components/ornaments.ts`. No
// leaves, and no ground at browser sizes: at 16px a filled backdrop drowned the flower and the leaves turned to mud, so
// five petals fill a transparent square. Only a phone's icon, which its platform masks, puts them on a ground.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The ornament kit, from any of the three ladders: this file sits two directories under the repository root. */
export const ORNAMENTS = join(import.meta.dirname, "../src/components/ornaments.ts");

/** The one ember the brand spends, from global.css; named here since a stylesheet is not a module. */
export const EMBER = "#e07b27";

/* The backends' own tints (scripts/backend-icons.mjs): the same lotus, recoloured, so a tab on api.intentic.dev or on a
 * sandbox's address tells itself apart from the site and from each other at 16px. */
export const API_BLUE = "#5b8def";
export const SANDBOX_GREEN = "#2fb58a";

// Box crops to the petals' actual extent, no padding: every unit of margin is a unit off the shape at 16px.
export const PETALS_BOX = "7.2 2.6 17.6 20.2";

// Every path in the mark, leaves included. Read from LOTUS_PETALS and not LOTUS, which is a one-line `<svg>` wrapper
// interpolating it: matching that finds no paths at all.
export const lotusPaths = () => {
    const kit = readFileSync(ORNAMENTS, "utf8");
    const petalSource = /export const LOTUS_PETALS = `([\s\S]*?)`;/u.exec(kit)?.[1];
    if (petalSource === undefined) {
        throw new Error(`No LOTUS_PETALS export found in ${ORNAMENTS}: the mark moved, and every icon ladder has to follow it.`);
    }
    return petalSource.match(/<path\b[^>]*\/>/gu) ?? [];
};

// The five petals: the two leaves, identified by their .42 opacity, are dropped. Throws if that stops matching, rather
// than silently drawing the wrong flower.
export const petals = () => {
    const all = lotusPaths();
    const kept = all.filter((path) => !path.includes('opacity=".42"'));
    if (kept.length !== all.length - 2) {
        throw new Error(`Expected two .42-opacity leaves in LOTUS, found ${all.length - kept.length}`);
    }
    return kept;
};

/**
 * One square icon at `size`, in `fill` (the ember unless a backend tints it). The explicit square viewBox matters: a
 * rasteriser given only a width keeps the crop's portrait ratio, writing e.g. 16x18 under a square name.
 */
export const icon = (size, paths, fill = EMBER) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${PETALS_BOX}" fill="${fill}">\n  ${paths.join("\n  ")}\n</svg>`;

// ICO is a directory of images bolted to a header; each entry is 16 bytes, with the size byte 0 meaning 256. Payloads
// are ordinary PNGs.
export const buildIco = (images) => {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);

    let offset = 6 + images.length * 16;
    const entries = images.map(({ size, data }) => {
        const entry = Buffer.alloc(16);
        entry.writeUInt8(size >= 256 ? 0 : size, 0);
        entry.writeUInt8(size >= 256 ? 0 : size, 1);
        entry.writeUInt8(0, 2);
        entry.writeUInt8(0, 3);
        entry.writeUInt16LE(1, 4);
        entry.writeUInt16LE(32, 6);
        entry.writeUInt32LE(data.length, 8);
        entry.writeUInt32LE(offset, 12);
        offset += data.length;
        return entry;
    });

    return Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
};

/** The dark ground the phone apps put the lotus on: the iOS build's icon and splash colour (mobile-release.yml). */
export const PHONE_GROUND = "#141210";

/* The petals' height as a share of what a phone shows of its app icon: the Android launcher's 72 visible dp, the iOS
 * icon's whole square. It keeps the side petals inside the circle every Android mask keeps, and reads at a glance. */
export const PHONE_SHARE = 0.62;

/** The centre of PETALS_BOX, which every icon that is not cropped to the petals centres them on. */
export const petalsCentre = () => {
    const [x, y, width, height] = PETALS_BOX.split(" ").map(Number);
    return { x: x + width / 2, y: y + height / 2, width, height };
};

/**
 * One square icon at `size` with the petals centred on a filled `ground`, their height `share` of the side: what a
 * store listing or an app launcher wants, since it masks the square and shows a transparent one on whatever is behind.
 */
export const iconOnGround = (size, paths, ground, share, fill = EMBER) => {
    const centre = petalsCentre();
    const side = centre.height / share;
    const box = [centre.x - side / 2, centre.y - side / 2, side, side];
    return [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${box.join(" ")}" fill="${fill}">`,
        `  <rect x="${box[0]}" y="${box[1]}" width="${side}" height="${side}" fill="${ground}"/>`,
        `  ${paths.join("\n  ")}`,
        `</svg>`,
    ].join("\n");
};

/**
 * An SVG as a PNG; `opaque` drops the alpha channel, which App Store icons must not carry. sharp is the site's
 * dependency, imported here so a ladder outside the site resolves it too.
 */
export const toPng = async (svg, { opaque = false } = {}) => {
    const { default: sharp } = await import("sharp");
    const image = sharp(Buffer.from(svg));
    return (opaque ? image.removeAlpha() : image).png({ compressionLevel: 9 }).toBuffer();
};
