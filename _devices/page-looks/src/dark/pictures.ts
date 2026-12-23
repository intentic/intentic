import { toLch } from "./colour.js";
import { drawnBy } from "./contrast.js";

// PICTURES THAT WERE DRAWN FOR WHITE PAPER: a logo in black ink with nothing behind it is gone on a dark page. A picture is
// looked at once, small, and turned light only where most of it is dark, colourless and stands on nothing. A photograph
// never is.

export type Ink = `dark` | `other`;

const SIDE = 40;
/** Rendered larger than this it is a picture of something, not a mark. */
const LARGEST = 160_000;
const LARGEST_LAID = 10_000;
/** Turned over and its hue turned back: black is white, and a coloured dot in it keeps its colour. */
const LIGHTENED = `{filter:invert(.92) hue-rotate(180deg)!important}`;

const BINS = 20;

/** What `pixels` (red, green, blue, opacity, over and over) are a picture of. Pure. */
export const inkOf = (pixels: Uint8ClampedArray): Ink => {
    let [clear, drawn, dark, light] = [0, 0, 0, 0];
    const shades = Array.from({ length: BINS + 1 }, () => 0);
    for (let at = 0; at < pixels.length; at += 4) {
        const alpha = (pixels[at + 3] ?? 0) / 255;
        if (alpha < 0.1) {
            clear += 1;
        } else if (alpha > 0.5) {
            drawn += 1;
            const { l, c } = toLch({ r: (pixels[at] ?? 0) / 255, g: (pixels[at + 1] ?? 0) / 255, b: (pixels[at + 2] ?? 0) / 255, a: 1 });
            light += l > 0.8 ? 1 : 0;
            // Grey counts: on a dark page it is as lost as black.
            if (l < 0.6 && c < 0.09) {
                dark += 1;
                shades[Math.round(l * BINS)] = (shades[Math.round(l * BINS)] ?? 0) + 1;
            }
        }
    }
    // Ink is of one shade. A black shoe cut out of its photograph is of many, and turned over it is a ghost of one.
    const flat = Math.max(...shades.map((share, at) => share + (shades[at + 1] ?? 0))) / dark;
    const mostly = dark / drawn;
    return clear / (pixels.length / 4) > 0.2 && light / drawn < 0.12 && (mostly > 0.85 || (mostly > 0.35 && flat > 0.7)) ? `dark` : `other`;
};

export class Pictures {
    readonly sheet = new CSSStyleSheet();
    /** The selectors of rules that lay a picture on what they draw. */
    readonly laid = new Set<string>();
    private readonly seen = new Set<string>();
    private readonly inks = new Map<string, Promise<Ink>>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly fetchPicture: (url: string) => Promise<Blob | undefined>) {}

    soon(roots: Iterable<Document | ShadowRoot>): void {
        clearTimeout(this.timer);
        const all = [...roots];
        this.timer = setTimeout(() => {
            for (const root of all) {
                for (const picture of root.querySelectorAll(`img`)) {
                    void this.look(picture);
                }
            }
            for (const [element, box] of drawnBy(this.laid, all)) {
                void this.lookLaid(element, box);
            }
        }, 100);
    }

    /** An icon laid on an element with nothing else in it, which can be turned light whole. */
    private async lookLaid(element: Element, box: string): Promise<void> {
        const make = element.classList.length === 0 ? undefined : [...element.classList].map((name) => `.${CSS.escape(name)}`).join(``) + box;
        if (
            make === undefined ||
            this.seen.has(make) ||
            (box === `` && (element.childElementCount > 0 || (element.textContent ?? ``).trim() !== ``))
        ) {
            return;
        }
        const { width, height } = element.getBoundingClientRect();
        const { backgroundImage, backgroundColor, filter } = getComputedStyle(element, box);
        const [, url] = /^url\("([^"]+)"\)$/.exec(backgroundImage) ?? [];
        if (url === undefined || width * height === 0 || width * height > LARGEST_LAID || filter !== `none` || !backgroundColor.endsWith(`, 0)`)) {
            return;
        }
        this.seen.add(make);
        const ink = this.inks.get(url) ?? this.fetchPicture(url).then((blob) => (blob === undefined ? `other` : this.fetched(blob)));
        this.inks.set(url, ink);
        if ((await ink) === `dark`) {
            this.sheet.insertRule(make + LIGHTENED, this.sheet.cssRules.length);
        }
    }

    private async look(picture: HTMLImageElement): Promise<void> {
        const source = picture.getAttribute(`src`);
        if (source === null || this.seen.has(source)) {
            return;
        }
        if (!picture.complete) {
            picture.addEventListener(`load`, () => void this.look(picture), { once: true });
            return;
        }
        const { width, height } = picture.getBoundingClientRect();
        if (width * height === 0 || width * height > LARGEST || picture.naturalWidth === 0) {
            return;
        }
        this.seen.add(source);
        if ((await this.ink(picture)) === `dark`) {
            const said = source.replaceAll(`\\`, `\\\\`).replaceAll(`"`, `\\"`).replaceAll(`\n`, `\\a `);
            this.sheet.insertRule(`img[src="${said}"]${LIGHTENED}`, this.sheet.cssRules.length);
        }
    }

    private async ink(picture: HTMLImageElement): Promise<Ink> {
        try {
            return this.read(picture);
        } catch {
            // allow(silent-catch): another site's picture, which a page may show and not read: fetched again to be looked at.
            const blob = await this.fetchPicture(picture.currentSrc);
            return blob === undefined ? `other` : this.fetched(blob);
        }
    }

    private async fetched(blob: Blob): Promise<Ink> {
        const image = new Image();
        const address = URL.createObjectURL(blob);
        try {
            image.src = address;
            await image.decode();
            return this.read(image);
        } catch {
            // allow(silent-catch): nothing that can be drawn is nothing to turn light.
            return `other`;
        } finally {
            URL.revokeObjectURL(address);
        }
    }

    private read(image: HTMLImageElement): Ink {
        const pen = new OffscreenCanvas(SIDE, SIDE).getContext(`2d`);
        if (pen === null) {
            return `other`;
        }
        pen.drawImage(image, 0, 0, SIDE, SIDE);
        return inkOf(pen.getImageData(0, 0, SIDE, SIDE).data);
    }
}
