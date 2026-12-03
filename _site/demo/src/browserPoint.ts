import type { BrowserViewServerMessage, InspectedElement, PictureRect, PictureSize } from "@intentic/sandbox-contract/browser-wire";
import type { DemoSocket } from "./transport";

// Point mode on the demo's browser sockets (browser.ts): the daemon reads the element at a point off the real page over
// CDP; the demo's pages are SVG drawings (fixture/storefront.ts), so the element is the smallest box drawn under the
// point, named by the text drawn inside it, and a still is the drawing cut to the part asked for. Plausible, not exact:
// a filled box with white text reads as a button, an outlined white one as a field labelled by the text just above it.

// What the socket shows now: the drawing in front, and the page it stands for.
export interface ShownPage {
    readonly svg: string;
    readonly url: string;
    readonly title: string;
}

// The demo's pictures are the drawings at their own size, a CSS pixel each.
const VIEWPORT: PictureSize = { width: 1280, height: 800 };

interface Box extends PictureRect {
    readonly fill: string;
    readonly stroke: string;
}

interface Words extends PictureRect {
    readonly body: string;
    readonly fill: string;
}

const number = (element: Element, name: string): number => Number(element.getAttribute(name) ?? 0);

const boxesOf = (svg: Document): Box[] =>
    Array.from(svg.querySelectorAll(`rect`)).map((rect) => ({
        x: number(rect, `x`),
        y: number(rect, `y`),
        width: number(rect, `width`),
        height: number(rect, `height`),
        fill: rect.getAttribute(`fill`) ?? ``,
        stroke: rect.getAttribute(`stroke`) ?? `none`,
    }));

// Each text's box, from its anchor and size: about half an em per character.
const wordsOf = (svg: Document): Words[] =>
    Array.from(svg.querySelectorAll(`text`)).map((text) => {
        const size = number(text, `font-size`) || 16;
        const body = text.textContent ?? ``;
        const width = body.length * size * 0.55;
        const anchor = text.getAttribute(`text-anchor`);
        const x = number(text, `x`) - (anchor === `middle` ? width / 2 : anchor === `end` ? width : 0);
        return { x, y: number(text, `y`) - size, width, height: size * 1.25, body, fill: text.getAttribute(`fill`) ?? `` };
    });

const inside = (rect: PictureRect, x: number, y: number): boolean => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height;
const holds = (outer: PictureRect, inner: PictureRect): boolean => inside(outer, inner.x + inner.width / 2, inner.y + inner.height / 2);
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/gu, `-`).replace(/^-|-$/gu, ``);
// A single-quoted JS string literal: the backslash escaped before the quote, or `\'` in the text would close it.
const literal = (text: string): string => `'${text.replace(/[\\']/gu, (char) => `\\${char}`)}'`;
const light = (fill: string): boolean => fill === `#ffffff` || fill === `#fff` || fill.startsWith(`#f`);

// The element a box stands for, by how it is drawn.
const asElement = (box: Box, words: readonly Words[]): InspectedElement => {
    const within = words.filter((text) => holds(box, text));
    const said = within.map((text) => text.body).join(` `);
    const bounds = { x: box.x, y: box.y, width: box.width, height: box.height };
    if (said !== `` && !light(box.fill) && within.every((text) => light(text.fill))) {
        return { tag: `button`, role: `button`, name: said, text: said, selector: `[data-testid="${slug(said)}"]`, locator: `getByTestId(${literal(slug(said))})`, bounds };
    }
    if (box.stroke !== `none` && light(box.fill) && box.height <= 60) {
        const label = words.find((text) => text.y + text.height <= box.y + 2 && text.y + text.height >= box.y - 30 && Math.abs(text.x - box.x) < 8)?.body ?? said;
        const name = slug(label);
        return { tag: `input`, role: `textbox`, name: label, selector: `input[name="${name}"]`, locator: `getByRole('textbox', { name: ${literal(label)} })`, bounds };
    }
    const card: InspectedElement = { tag: `div`, selector: `main > div.card:nth-of-type(${Math.round(box.y / 120) + 1})`, locator: `locator('main > div.card')`, bounds };
    if (said !== ``) {
        card.text = said;
        card.locator = `getByText(${literal(said)})`;
    }
    return card;
};

// The smallest drawn box under the point, never the page's own background or a hairline; failing that, a line of text.
const elementAt = (svg: string, x: number, y: number): InspectedElement | undefined => {
    const drawing = new DOMParser().parseFromString(svg, `image/svg+xml`);
    const words = wordsOf(drawing);
    const box = boxesOf(drawing)
        .filter((candidate) => candidate.width > 2 && candidate.height > 2 && candidate.width * candidate.height < VIEWPORT.width * VIEWPORT.height * 0.4)
        .filter((candidate) => inside(candidate, x, y))
        .toSorted((left, right) => left.width * left.height - right.width * right.height)[0];
    if (box !== undefined) {
        return asElement(box, words);
    }
    const line = words.find((text) => inside(text, x, y));
    return line === undefined
        ? undefined
        : { tag: `p`, role: `paragraph`, text: line.body, selector: `p:nth-of-type(1)`, locator: `getByText(${literal(line.body)})`, bounds: { x: line.x, y: line.y, width: line.width, height: line.height } };
};

// The drawing cut to `rect`, as a PNG in base64; undefined where the browser will not draw it.
const stillOf = async (svg: string, rect: PictureRect): Promise<string | undefined> => {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    // allow(silent-catch): a drawing this browser will not decode is a pick with no still, which its answer says.
    const decoded = await image.decode().then(() => true, () => false);
    const canvas = document.createElement(`canvas`);
    canvas.width = Math.max(1, Math.round(rect.width));
    canvas.height = Math.max(1, Math.round(rect.height));
    const context = canvas.getContext(`2d`);
    if (!decoded || context === null) {
        return undefined;
    }
    context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(`image/png`).slice(`data:image/png;base64,`.length);
};

interface PointQuestion {
    readonly type?: string;
    readonly id?: number;
    readonly x?: number;
    readonly y?: number;
    readonly rect?: PictureRect;
    readonly picture?: PictureSize;
}

/** Answers an `inspect` or a `capture` the view asked about `shown`; false for any other message. */
export const answerPoint = (socket: DemoSocket, message: PointQuestion, shown: () => ShownPage): boolean => {
    const picture = message.picture ?? VIEWPORT;
    const scale = { x: VIEWPORT.width / picture.width, y: VIEWPORT.height / picture.height };
    if (message.type === `inspect` && message.id !== undefined) {
        const page = shown();
        const element = elementAt(page.svg, (message.x ?? 0) * scale.x, (message.y ?? 0) * scale.y);
        const answer: BrowserViewServerMessage = { type: `inspected`, id: message.id, url: page.url, title: page.title, viewport: VIEWPORT };
        socket.emit(JSON.stringify(element === undefined ? answer : { ...answer, element }));
        return true;
    }
    if (message.type === `capture` && message.id !== undefined && message.rect !== undefined) {
        const { id, rect } = message;
        void stillOf(shown().svg, { x: rect.x * scale.x, y: rect.y * scale.y, width: rect.width * scale.x, height: rect.height * scale.y }).then((data) =>
            socket.emit(JSON.stringify(data === undefined ? { type: `captured`, id } : { type: `captured`, id, mime: `image/png`, data })),
        );
        return true;
    }
    return false;
};
