// Encodes every wallpaper master in src/assets/wallpaper/ into the AVIF rungs the board loads from
// public/assets/wallpaper/ (`pnpm --filter @intentic/web wallpaper:art`). The output is committed. A master is one
// `<name>-<dark|light>.png` per scheme; 10-bit so the soft skies don't band under the scrims drawn over them.
// The Android app draws Sunset's picture itself, behind its own board, and gets both cuts of it here as WebP: AVIF opens
// only from Android 12 on. Intentic OS's lock screen wears the lit cut too, as JPEG: swaylock opens no AVIF.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

const here = import.meta.dirname;
const MASTERS = join(here, `../src/assets/wallpaper`);
const OUT_DIR = join(here, `../public/assets/wallpaper`);
const PHONE_DIR = join(here, `../../android-app/app/src/main/res/drawable-nodpi`);
const LOCK_PICTURE = join(here, `../../../_hosts/os/image/desktop/usr/lib/os/desktop/lock.jpg`);

// A GROUND is a picture blurred for panes to be tinted over. The Silver skin's room (skins/silver.css) is a master blurred
// past recognition and half drained of colour. Small on purpose, since the blur leaves nothing a larger rung would add.
const GROUNDS = new Map([[`valley-dark`, { name: `valley-ground`, blur: 14, saturation: 0.35 }]]);

// A SKIN'S CUT of a master: the same picture, retouched for the one look that wears it. Silver's frame is mid-grey glass,
// and the valley's sunlit sky sits in its left third, which the board's crop puts right against the icon rail: next to
// that glow the rail read as near-black. Its cut keeps the mist and pulls the glow down to the mist's own level.
// Dusk is Sunset's landscape with its sun gone, worn by the Sunset skin as two cuts of one picture that line up to the
// pixel: at rest, and lit (skins/sunset.css lays the lit one over the other where the board has room for its light).
const CUTS = new Map([
    [`valley-dark`, [{ name: `valley-silver`, retouch: dimSkyGlow }]],
    [
        `dusk-dark`,
        [
            // Its ground is what the Sunset skin's chat lets a breath of through (skins/sunset.css).
            { name: `dusk-lit`, retouch: lowerHorizon, phone: `dusk_lit`, lock: true, ground: { name: `dusk-ground`, blur: 7, saturation: 1.2 } },
            { name: `dusk-rest`, retouch: restDusk, phone: `dusk_rest` },
        ],
    ],
]);
// Masters nobody wears whole.
const ONLY_CUT = new Set([`dusk-dark`]);

const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Compresses the highlights inside a soft ellipse over the valley's sky glow (and along the left edge under it), so its
 *  brightest mist lands near the level of the mist elsewhere. Only tones above the knee move: trees and shadows keep
 *  their depth, and the weight falls off smoothly, so there is no edge to find. Works on 16-bit samples, in place. */
function dimSkyGlow(samples, width, height, channels) {
    const KNEE = 0.34;
    const SQUEEZE = 0.55;
    const DIM = 0.08;
    for (let y = 0; y < height; y++) {
        const v = y / height;
        for (let x = 0; x < width; x++) {
            const u = x / width;
            const glow = 1 - smoothstep(Math.hypot((u - 0.2) / 0.5, (v - 0.3) / 0.55));
            const edge = 0.55 * (1 - smoothstep(u / 0.35)) * (1 - smoothstep((v - 0.35) / 0.4));
            const weight = Math.max(glow, edge);
            const i = (y * width + x) * channels;
            for (let c = 0; c < 3; c++) {
                let s = samples[i + c] / 65535;
                if (s > KNEE) {s = KNEE + (s - KNEE) * (1 - SQUEEZE * weight);}
                samples[i + c] = Math.round(s * (1 - DIM * weight) * 65535);
            }
        }
    }
}

/** Moves the landscape down by a tenth of the picture, so its horizon stands where a board's lanes run out of cards. The
 *  plain top of the sky is stretched to fill what opens above it. In place. */
function lowerHorizon(samples, width, height, channels) {
    const from = samples.slice();
    const line = width * channels;
    const drop = Math.round(height * 0.1);
    const plain = Math.round(height * 0.3);
    for (let y = 0; y < height; y++) {
        const at = y < plain + drop ? (y * plain) / (plain + drop) : y - drop;
        const above = Math.floor(at);
        const below = Math.min(height - 1, above + 1);
        const share = at - above;
        for (let i = 0; i < line; i++) {
            samples[y * line + i] = Math.round(from[above * line + i] * (1 - share) + from[below * line + i] * share);
        }
    }
}

/** Dusk with its light gone down: whatever is bright is held near the level of the sky above it, and what was orange is a
 *  faint plum. Dark tones stay, so the ridges keep their depth. In place. */
function restDusk(samples, width, height, channels) {
    lowerHorizon(samples, width, height, channels);
    const KNEE = 0.11;
    const SLOPE = 0.3;
    for (let i = 0; i < samples.length; i += channels) {
        const [red, green, blue] = [samples[i] / 65535, samples[i + 1] / 65535, samples[i + 2] / 65535];
        const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        const held = light > KNEE ? (KNEE + (light - KNEE) * SLOPE) / light : 1;
        const warm = Math.max(0, red - blue);
        const keep = 0.86 - 0.3 * Math.min(1, warm * 3);
        const tone = (value) => Math.round(Math.min(1, Math.max(0, (light + (value - light) * keep) * held)) * 65535);
        samples[i] = tone(red);
        samples[i + 1] = tone(green);
        samples[i + 2] = tone(blue + warm * 0.55);
    }
}

/** A master as 16-bit RGB, through a retouch, back into a pipeline: 16 bits so the soft sky keeps its 10-bit smoothness. */
async function retouched(path, retouch) {
    const { data, info } = await sharp(path).removeAlpha().toColourspace(`rgb16`).raw({ depth: `ushort` }).toBuffer({ resolveWithObject: true });
    const samples = new Uint16Array(data.buffer, data.byteOffset, data.length / 2);
    retouch(samples, info.width, info.height, info.channels);
    return () => sharp(samples, { raw: { width: info.width, height: info.height, channels: info.channels } }).toColourspace(`srgb`);
}

async function encodeRungs(name, open) {
    for (const { width, quality } of RUNGS) {
        const height = Math.round((width * 9) / 16);
        const buffer = await open()
            .resize(width, height, { fit: `cover`, position: `centre`, kernel: `lanczos3` })
            .avif({ quality, effort: 9, chromaSubsampling: `4:4:4`, bitdepth: 10 })
            .toBuffer();
        const file = join(OUT_DIR, `${name}-${width}.avif`);
        await writeFile(file, buffer);
        console.log(`${file}  ${width}×${height}  ${(buffer.length / 1024).toFixed(1)} KB`);
    }
}

async function encodeGround({ name, blur, saturation }, open) {
    const buffer = await open()
        .resize(480, 270, { fit: `cover`, position: `centre` })
        .blur(blur)
        .modulate({ saturation })
        .avif({ quality: 50, effort: 9, chromaSubsampling: `4:4:4`, bitdepth: 10 })
        .toBuffer();
    const file = join(OUT_DIR, `${name}.avif`);
    await writeFile(file, buffer);
    console.log(`${file}  480×270  ${(buffer.length / 1024).toFixed(1)} KB`);
}

/** The Android app's copy of a cut, as wide as the web's top rung: a resource, so its name takes no hyphen. */
async function encodePhone(name, open) {
    const buffer = await open()
        .resize(1600, 900, { fit: `cover`, position: `centre`, kernel: `lanczos3` })
        .webp({ quality: 92, effort: 6, smartSubsample: true })
        .toBuffer();
    const file = join(PHONE_DIR, `${name}.webp`);
    await writeFile(file, buffer);
    console.log(`${file}  1600×900  ${(buffer.length / 1024).toFixed(1)} KB`);
}

/** Intentic OS's copy of a cut, for its lock screen (lock.conf), which fills a monitor of any size with it. */
async function encodeLock(open) {
    const buffer = await open()
        .resize(1920, 1080, { fit: `cover`, position: `centre`, kernel: `lanczos3` })
        .jpeg({ quality: 92, chromaSubsampling: `4:4:4`, mozjpeg: true })
        .toBuffer();
    await writeFile(LOCK_PICTURE, buffer);
    console.log(`${LOCK_PICTURE}  1920×1080  ${(buffer.length / 1024).toFixed(1)} KB`);
}

// 16:9, which wallpapers.css covers from; the board is never wider than the window, so 1600 is the top rung.
const RUNGS = [
    { width: 900, quality: 56 },
    { width: 1600, quality: 58 },
];

await mkdir(OUT_DIR, { recursive: true });
await mkdir(PHONE_DIR, { recursive: true });

// `wallpaper:art dusk` encodes the masters of that name alone, so the others' files are not written again byte for byte new.
const only = process.argv[2] ?? ``;

for (const master of (await readdir(MASTERS)).filter((file) => file.endsWith(`.png`) && file.startsWith(only))) {
    const name = master.slice(0, -`.png`.length);
    if (!ONLY_CUT.has(name)) {
        await encodeRungs(name, () => sharp(join(MASTERS, master)));
    }
    for (const cut of CUTS.get(name) ?? []) {
        const open = await retouched(join(MASTERS, master), cut.retouch);
        await encodeRungs(cut.name, open);
        if (cut.phone !== undefined) {
            await encodePhone(cut.phone, open);
        }
        if (cut.ground !== undefined) {
            await encodeGround(cut.ground, open);
        }
        if (cut.lock) {
            await encodeLock(open);
        }
    }
    // The Settings nameplate keeps the peak on the right, clear of the sandbox name.
    if (name === `dusk-dark`) {
        await sharp(join(MASTERS, master))
            .extract({ left: 860, top: 560, width: 1700, height: 400 })
            .modulate({ saturation: 0.86 })
            .resize({ width: 1600 })
            .avif({ quality: 55, effort: 5, bitdepth: 8 })
            .toFile(join(OUT_DIR, `dusk-nameplate.avif`));
    }
    const ground = GROUNDS.get(name);
    if (ground !== undefined) {
        await encodeGround(ground, () => sharp(join(MASTERS, master)));
    }
}
