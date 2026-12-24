import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { intoHead, type PageAppearance, pageByItself, SEALED_PAGE_POLICY, sizedFirst } from "@intentic/sandbox-contract/text/pages";
import type { Browser } from "playwright";
import sharp from "sharp";
import { z } from "zod";
import { statePath } from "../../../state-paths.js";
import { readRegularFile } from "../../../store/plain-files/regular-file.js";
import { pool } from "../../../workspace/files/dir-reads.js";
import { encodedPicture } from "../../../workspace/files/workspace-thumbnail.js";
import { carryPage } from "../page-assets.js";
import { withPageBrowser } from "../page-browser.js";

// A web page file as a picture of its first screen, for the tile the chat shows it by: a page is recognised by how it
// looks, and most are called `index.html`. Drawn as the file viewer opens it (sealed, offline, in the chat's colours
// where it is written in them), kept beside the other renditions, and drawn again only once the page or something it
// names has changed.

// What a tile asks for: `strip` for one of several side by side, `large` for a page standing alone. Both keep the
// screen's own proportions, so a tile of another shape crops the foot rather than the sides.
const SPECS = {
    strip: { resize: { width: 480, height: 300 }, webpQuality: 88 },
    large: { resize: { width: 1024, height: 640 }, webpQuality: 88 },
} as const;
export type PagePictureSize = keyof typeof SPECS;
export const isPagePictureSize = (name: string): name is PagePictureSize => Object.hasOwn(SPECS, name);
const SIZES = Object.keys(SPECS) as readonly PagePictureSize[];

// A small laptop's window: wide enough for a page's desktop layout, small enough that its headline is still legible at a
// third of the size. The scale makes it exactly the large picture's pixels.
const SCREEN = { width: 800, height: 500 };
const SCALE = 1.28;
// What a page's scripts get to draw after it has loaded, and what a page still blank by then gets once more.
const SETTLE_MS = 500;
const BLANK_SETTLE_MS = 1200;
const LOAD_TIMEOUT_MS = 12_000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
// Bumped whenever the drawing above changes, so a picture kept from before is not served for the new.
const DRAWING = 1;

// One at a time: a chat opened on six pages would otherwise hold both of the browser's turns while an agent waits to
// have its own page checked (page-browser.ts).
const inTurn = pool(1);

// Which version of a file a picture was drawn from; an absent file has one too, so a stylesheet written later counts.
const stampOf = async (path: string): Promise<string> => {
    // allow(silent-catch): a file that is not there is the version being recorded
    const info = await stat(path).catch(() => undefined);
    return info === undefined || !info.isFile() ? "none" : `${info.size}-${Math.trunc(info.mtimeMs)}`;
};

// What was last drawn of a page: every file it was drawn from, and whether there was anything on it.
const KeptSchema = z.object({ from: z.array(z.tuple([z.string(), z.string()])), drawn: z.boolean() });
type Kept = z.infer<typeof KeptSchema>;

export interface PagePicture {
    readonly bytes: Uint8Array;
    readonly type: "image/webp";
    readonly etag: string;
}

export interface PagePictureAsk {
    /** The workspace root, where pictures are kept. */
    readonly root: string;
    /** The page, as the file it really is. */
    readonly target: string;
    /** The folders it may carry a file from. */
    readonly roots: readonly string[];
    readonly appearance: PageAppearance;
}

// The page in a frame that fills the window, with an origin of its own, as the viewer opens it. The host's colour scheme
// is the look asked for, so a page that follows light and dark follows it; one that does not is painted opaque.
const hostDocument = (page: string, appearance: PageAppearance): string =>
    `<!DOCTYPE html><html><head><style>html{color-scheme:${appearance};background:#fff}body{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style></head>` +
    `<body><iframe sandbox="allow-scripts" srcdoc="${page.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe></body></html>`;

const sealed = (html: string): string =>
    intoHead(pageByItself(html), `<meta http-equiv="Content-Security-Policy" content="${SEALED_PAGE_POLICY}"><meta name="referrer" content="no-referrer">`);

// One colour from edge to edge: an app's shell before its server fills it, or a page whose script needed the network.
const isBlank = async (png: Buffer): Promise<boolean> => (await sharp(png).stats()).channels.every(({ min, max }) => max - min < 8);

// The page's first screen, or undefined for one with nothing on it.
const shoot = async (browser: Browser, html: string, appearance: PageAppearance): Promise<Buffer | undefined> => {
    const context = await browser.newContext({
        viewport: SCREEN,
        deviceScaleFactor: SCALE,
        colorScheme: appearance,
        reducedMotion: "reduce",
        offline: true,
    });
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(LOAD_TIMEOUT_MS);
        await page.setContent(hostDocument(sizedFirst(sealed(html)), appearance), { waitUntil: "load" });
        for (const wait of [SETTLE_MS, BLANK_SETTLE_MS]) {
            await page.waitForTimeout(wait);
            const png = await page.screenshot({ type: "png", animations: "disabled" });
            if (!(await isBlank(png))) {
                return png;
            }
        }
        return undefined;
    } finally {
        // allow(silent-catch): the picture is taken or not; a context that fails to close dies with the browser.
        await context.close().catch(() => undefined);
    }
};

interface Drawn extends Kept {
    readonly pictures: ReadonlyMap<PagePictureSize, Buffer>;
}

// The page drawn now, at both sizes from the one shot. Undefined where nothing here can draw one (no browser, or no page
// to read); a page that hangs or fails to load counts as one with nothing on it, so it is not tried again until it changes.
const draw = async ({ target, roots, appearance }: PagePictureAsk): Promise<Drawn | undefined> => {
    const own = await stampOf(target);
    // allow(silent-catch): a page that cannot be read is no page to draw
    const read = await readRegularFile(target, { follow: false, roots, maxBytes: MAX_PAGE_BYTES }).catch(() => undefined);
    if (read === undefined) {
        return undefined;
    }
    const carried = await carryPage(new TextDecoder().decode(read.bytes), { baseDir: dirname(target), roots });
    const beside = [...carried.files, ...carried.missing.map((ref) => resolve(dirname(target), ref.split(/[?#]/, 1)[0] ?? ""))];
    const from: [string, string][] = [[target, own]];
    for (const path of new Set(beside)) {
        from.push([path, await stampOf(path)]);
    }
    const png = await inTurn(() =>
        withPageBrowser(async (browser) => {
            if (browser === undefined) {
                return "no browser" as const;
            }
            // allow(silent-catch): a page that cannot be drawn is shown by its glyph, which is all the caller does with it
            return shoot(browser, carried.html, appearance).catch(() => undefined);
        }),
    );
    if (png === "no browser") {
        return undefined;
    }
    const pictures = new Map<PagePictureSize, Buffer>();
    for (const size of png === undefined ? [] : SIZES) {
        const { resize, webpQuality } = SPECS[size];
        const bytes = await encodedPicture(png as Buffer, { resize: { ...resize, fit: "cover", position: "top" }, webpQuality, type: "image/webp" });
        if (bytes !== undefined) {
            pictures.set(size, bytes);
        }
    }
    return { from, drawn: pictures.size > 0, pictures };
};

const keyOf = (target: string, appearance: PageAppearance): string =>
    createHash("sha256").update(`page\n${target}\n${appearance}\n${DRAWING}`).digest("hex");
const etagOf = (key: string, size: PagePictureSize, kept: Kept): string =>
    createHash("sha256").update(`${key}\n${size}\n${JSON.stringify(kept.from)}`).digest("hex");

const isCurrent = async (kept: Kept): Promise<boolean> =>
    (await Promise.all(kept.from.map(async ([path, stamp]) => (await stampOf(path)) === stamp))).every(Boolean);

// Drawings under way, so a chat asking for one page twice draws it once.
const drawing = new SingleFlight<string, Drawn | undefined>();

/** The page's picture at `size`, or undefined where there is none to show: gone, blank, or no browser to draw it with. */
export const pagePicture = async (ask: PagePictureAsk, size: PagePictureSize): Promise<PagePicture | undefined> => {
    const dir = statePath(ask.root, ".intentic/local/cache/", "thumbnails");
    const key = keyOf(ask.target, ask.appearance);
    const record = join(dir, `${key}.json`);
    const fileAt = (at: PagePictureSize): string => join(dir, `${key}-${at}.webp`);
    const answer = (kept: Kept, bytes: Uint8Array): PagePicture => ({ bytes, type: "image/webp", etag: etagOf(key, size, kept) });

    // allow(silent-catch): a page not drawn yet, or a record that cannot be read, is what a miss here means
    const written = await readFile(record, "utf8").catch(() => undefined);
    const kept = written === undefined ? undefined : KeptSchema.safeParse(parseJsonOr(written, undefined)).data;
    if (kept !== undefined && (await isCurrent(kept))) {
        if (!kept.drawn) {
            return undefined;
        }
        // allow(silent-catch): a cache is allowed to forget, and the page is drawn again below
        const bytes = await readFile(fileAt(size)).catch(() => undefined);
        if (bytes !== undefined) {
            return answer(kept, bytes);
        }
    }

    const drawn = await drawing.run(key, async () => {
        const fresh = await draw(ask);
        if (fresh !== undefined) {
            // allow(silent-catch): a cache that cannot be written costs the next look a drawing, never this one its picture
            await mkdir(dir, { recursive: true }).catch(() => undefined);
            const files = [...fresh.pictures].map(([at, bytes]) => writeFileAtomic(fileAt(at), bytes));
            // The record last: read back, it says the pictures beside it are the ones it was written for.
            await Promise.all(files)
                .then(() => writeFileAtomic(record, JSON.stringify({ from: fresh.from, drawn: fresh.drawn } satisfies Kept)))
                // allow(silent-catch): as above
                .catch(() => undefined);
        }
        return fresh;
    });
    const bytes = drawn?.pictures.get(size);
    return drawn === undefined || bytes === undefined ? undefined : answer(drawn, bytes);
};
