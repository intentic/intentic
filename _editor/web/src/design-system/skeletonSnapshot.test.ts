// A loading placeholder drawn from its content's imprint is only worth having if the imprint is exact and the store
// keeps it apart per sandbox. Pinned here: what `takeImprint` keeps of a laid-out tree (everything a stylesheet can see
// of an element, one bar per line at its width, blocks at their size, and nothing outside the band); what
// <SkeletonSnapshot> draws from it, and when it draws its fallback instead; that `v-skeleton-source` takes the imprint
// once the element settles, never under a scope that changed while it waited, and never a half-shown one over a whole
// one; and that the store batches writes, keeps a page's own imprints over
// older ones read from disk, lends a view's look to a sandbox that has not drawn it yet, and forgets everything on
// sign-out.
import "@intentic/testing/dom";
import { SkeletonSnapshot, vSkeletonSource } from "@intentic/ui";
import { emptyImprint, type ImprintNode, type SkeletonImprint, takeImprint } from "@intentic/ui/skeleton-imprint";
import {
    adoptImprints,
    clearImprints,
    configureSkeletonSnapshots,
    imprintOf,
    lendImprints,
    loadImprintScope,
    rememberImprint,
    type SkeletonPersistence,
} from "@intentic/ui/skeleton-store";
import { type App, createApp, h, nextTick, ref, type VNode, withDirectives } from "vue";

// jsdom lays nothing out, so each element says where it sits (`data-box="top,left,width,height"`) and a text node's
// lines come from its parent's `data-lines="width,width"`, each line 16px tall from the parent's top.
// The default 16px font yields a 12.8px bar (80%); the explicit 20px name below yields 16px.
const LINE = 16;
const numbers = (raw: string | null): number[] => (raw ?? ``).split(`,`).filter(Boolean).map(Number);
const rect = (top: number, left: number, width: number, height: number): DOMRect =>
    ({ top, left, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) }) satisfies DOMRect;

const original = { box: Element.prototype.getBoundingClientRect, lines: Range.prototype.getClientRects };
beforeAll(() => {
    Element.prototype.getBoundingClientRect = function box(this: Element): DOMRect {
        const [top = 0, left = 0, width = 0, height = 0] = numbers(this.getAttribute(`data-box`));
        return rect(top, left, width, height);
    };
    Range.prototype.getClientRects = function lines(this: Range): DOMRectList {
        // A run of words is measured from before its first text node, so the range starts in the parent itself; a piece of
        // a word is measured inside its text node, as its letters' share of the lines.
        if (this.startContainer instanceof Text) {
            const within = this.startContainer.parentElement;
            const run = numbers(within?.getAttribute(`data-lines`) ?? null).reduce((sum, width) => sum + width, 0);
            const piece = [rect(0, 0, (run * (this.endOffset - this.startOffset)) / (within?.textContent.length ?? 1), LINE)];
            return Object.assign(piece, { item: (index: number) => piece[index] ?? null });
        }
        const parent = this.startContainer instanceof Element ? this.startContainer : null;
        const [top = 0, left = 0] = numbers(parent?.getAttribute(`data-box`) ?? null);
        const rects = numbers(parent?.getAttribute(`data-lines`) ?? null).map((width, index) => rect(top + index * LINE, left, width, LINE));
        return Object.assign(rects, { item: (index: number) => rects[index] ?? null });
    };
});
afterAll(() => {
    Element.prototype.getBoundingClientRect = original.box;
    Range.prototype.getClientRects = original.lines;
});

const mounted: { app: App; host: HTMLElement }[] = [];
afterEach(async () => {
    for (const { app, host } of mounted.splice(0)) {
        app.unmount();
        host.remove();
    }
    document.body.innerHTML = ``;
    await clearImprints();
    configureSkeletonSnapshots({});
});

// A list of one laid-out row, one hidden row and one far below the band; the row holds an icon, a two-line name and a
// painted button, with a status dot (painted, empty) and whitespace between.
const LIST =
    `<ul data-box="0,0,400,120" class="divide-y" data-v-abc123 style="background-image: url(x.png); gap: 4px">` +
    `<li data-box="0,0,400,40" class="flex items-center gap-2 px-4">` +
    `<svg data-box="12,16,16,16" class="shrink-0 ml-1 text-danger hover:mr-2" style="display: block"></svg> ` +
    `<span data-box="4,40,200,32" data-lines="120,64" style="font-size: 20px; display: block">A name long enough to wrap</span> ` +
    `<span data-box="16,250,8,8" class="size-2 rounded-full bg-success" style="display: block; background-color: rgb(0, 128, 0)"></span>` +
    `<button data-box="8,300,80,24" class="ml-auto rounded-md bg-primary px-2" style="display: inline-flex; background-color: rgb(0, 0, 255); border-radius: 6px">Open</button>` +
    `</li>` +
    `<li data-box="40,0,400,40" style="display: none">gone</li>` +
    `<li data-box="2000,0,400,40">below the band</li>` +
    `</ul>`;

const laidOut = (html: string): Element => {
    const host = document.createElement(`div`);
    host.innerHTML = html;
    document.body.append(host);
    const root = host.firstElementChild;
    if (root === null) {
        throw new Error(`fixture has no root`);
    }
    return root;
};

// Rules on the page, which decide what attributes an imprint keeps.
const styled = (css: string): void => {
    const sheet = document.createElement(`style`);
    sheet.textContent = css;
    document.body.append(sheet);
};

// The imprint with its string-table indices read back, so an expectation names classes rather than positions.
type Readable = Record<string, unknown> | 0 | 1;
const readable = (node: ImprintNode, table: readonly string[]): Readable => {
    if (node === 0 || node === 1 || `w` in node) {
        return node === 0 || node === 1 ? node : { ...node };
    }
    if (`css` in node) {
        return { css: table[node.css] };
    }
    const { c, s: inline, a, ...rest } = node;
    return {
        ...rest,
        ...(c === undefined ? {} : { c: table[c] }),
        ...(inline === undefined ? {} : { s: table[inline] }),
        ...(a === undefined ? {} : { a: a.map((index) => table[index]) }),
        ...(`r` in node && node.r !== undefined ? { r: table[node.r] } : {}),
        ...(`k` in node && node.k !== undefined ? { k: node.k.map((child) => readable(child, table)) } : {}),
    };
};
const read = (html: string): Readable | undefined => {
    const imprint = takeImprint(laidOut(html));
    return imprint === undefined ? undefined : readable(imprint.root, imprint.t);
};

const imprintOfList = (): SkeletonImprint => {
    const imprint = takeImprint(laidOut(LIST), { now: 1_000 });
    if (imprint === undefined) {
        throw new Error(`the fixture list took no imprint`);
    }
    return imprint;
};

describe(`takeImprint`, () => {
    it(`keeps the elements and their classes, one bar per line at its width, and blocks at their measured size`, () => {
        const imprint = imprintOfList();

        expect(imprint.at).toBe(1_000);
        expect(readable(imprint.root, imprint.t)).toEqual({
            e: `ul`,
            c: `divide-y`,
            // The background image would load; the gap is layout and stays.
            s: `gap: 4px`,
            a: [`data-v-abc123`, ``],
            k: [
                {
                    e: `li`,
                    c: `flex items-center gap-2 px-4`,
                    k: [
                        // All its classes, whatever they are for: what a colour's would paint is taken off in CSS.
                        { b: [16, 16], c: `shrink-0 ml-1 text-danger hover:mr-2`, s: `display: block`, n: 1 },
                        0,
                        // Words that wrapped: a bar a line, how narrow they press, and what they run to on one line.
                        { e: `span`, s: `font-size: 20px; display: block`, k: [{ h: 16, w: [120, 64], m: 42.462, f: 184 }] },
                        0,
                        { b: [8, 8], e: `span`, c: `size-2 rounded-full bg-success`, s: `display: block; background-color: rgb(0, 128, 0)`, n: 1 },
                        // A painted button is one block, its radius as computed, inline as it flowed, with a line in it.
                        {
                            b: [80, 24],
                            e: `button`,
                            c: `ml-auto rounded-md bg-primary px-2`,
                            s: `display: inline-flex; background-color: rgb(0, 0, 255); border-radius: 6px`,
                            r: `6px`,
                            i: 1,
                            t: 1,
                        },
                    ],
                },
                // Not displayed, and still a sibling: a rule for the last row has to miss the one before it.
                1,
            ],
        });
    });

    it(`keeps a placed element's transform but not its transition, and keeps a drawing's space without filling it`, () => {
        expect(
            read(
                `<div data-box="0,0,400,240" class="relative">` +
                    `<svg data-box="0,0,400,240" class="absolute inset-0" style="display: block"></svg>` +
                    `<div data-box="20,30,120,40" class="absolute" style="transform: translate(30px, 20px); transition: opacity 1s">` +
                    `<span data-box="20,30,90,16" data-lines="90">node</span></div>` +
                    `</div>`,
            ),
        ).toEqual({
            e: `div`,
            c: `relative`,
            k: [
                { b: [400, 240], c: `absolute inset-0`, s: `display: block`, g: 1 },
                { e: `div`, c: `absolute`, s: `transform: translate(30px, 20px)`, k: [{ e: `span`, k: [{ h: 12.8, w: [90] }] }] },
            ],
        });
    });

    // The branch graph in a repository's Git tab (2026-12-23): one small drawing to a row, a line and a dot in each, came
    // back as one solid grey column down the side of the commits.
    it(`keeps a small drawing's dots without filling its canvas, and an icon whole`, () => {
        const drawn = read(
            `<div data-box="0,0,400,28" class="flex">` +
                `<svg data-box="0,0,56,28" class="shrink-0"><line data-box="0,14,1,28"></line><circle data-box="10,10,8,8"></circle></svg>` +
                `<svg data-box="6,60,16,16" class="ui-icon"><circle data-box="8,62,8,8"></circle></svg>` +
                `</div>`,
        );
        expect(drawn).toEqual({
            e: `div`,
            c: `flex`,
            k: [
                { b: [56, 28], c: `shrink-0`, i: 1, n: 1, g: 1, u: [[10, 10, 8]] },
                { b: [16, 16], c: `ui-icon`, i: 1, n: 1 },
            ],
        });
    });

    // "+42 −12" on a card (2026-12-23): the space before the second figure was in its bar, and the two pills touched.
    it(`parts two runs of words by the space between them, on whichever side of the tag it stands`, () => {
        const figures = (first: string, second: string): Readable | undefined =>
            read(`<p data-box="0,0,90,16"><b data-lines="${first.length * 10}">${first}</b><i data-lines="${second.length * 10}">${second}</i></p>`);
        const bar = { h: 12.8, w: [30] };
        expect(figures(`+42`, ` −12`)).toEqual({
            e: `p`,
            k: [
                { e: `b`, k: [bar] },
                { e: `i`, k: [0, bar] },
            ],
        });
        expect(figures(`+42 `, `−12`)).toEqual({
            e: `p`,
            k: [
                { e: `b`, k: [bar, 0] },
                { e: `i`, k: [bar] },
            ],
        });
    });

    // A file open in the workspace (2026-12-23): its minimap was a slab, each indent guide a pill as wide as a letter, and a
    // line of one bracket a bar from the margin, though nothing on it had moved.
    it(`keeps a minimap's space, an indent guide's hairline and the spaces before a bracket`, () => {
        const line =
            `<div data-box="0,0,400,20"><i data-box="0,0,8,20" style="box-shadow: rgb(9, 9, 9) 1px 0px 0px 0px inset"></i>` +
            `<b data-box="0,20,8,8" style="border-radius: 50%; box-shadow: rgb(9, 9, 9) 0px 0px 0px 1px"></b>` +
            `<span data-box="0,40,50,16" data-lines="50">\u00A0\u00A0\u00A0\u00A0}</span><canvas data-box="0,300,64,400"></canvas></div>`;
        expect(read(line)).toMatchObject({
            k: [{ e: `i` }, { b: [8, 8] }, { e: `span`, k: [{ d: [40], w: [10] }] }, { b: [64, 400], g: 1 }],
        });
        expect(read(line)).not.toMatchObject({ k: [{ b: [8, 20] }, {}, {}, {}] });
    });

    // The two pills one under the other (2026-12-23): the kit's switch lays an invisible input over what it draws, by a
    // rule of its own, and the ghost had dropped everything that said so.
    it(`keeps a control's invisible input where its component's rule puts it, and draws nothing for it`, () => {
        styled(`.p-toggleswitch-input { position: absolute; opacity: 0 }`);
        expect(
            read(
                `<div data-box="0,0,300,40"><div data-box="8,0,40,24" class="p-toggleswitch" data-p="checked">` +
                    `<input data-box="8,0,40,24" class="p-toggleswitch-input" type="checkbox">` +
                    `<div data-box="8,0,40,24" class="p-toggleswitch-slider" style="background-color: rgb(0, 0, 255)"></div></div></div>`,
            ),
        ).toEqual({
            e: `div`,
            k: [
                {
                    e: `div`,
                    c: `p-toggleswitch`,
                    k: [
                        { b: [40, 24], c: `p-toggleswitch-input`, i: 1, g: 1 },
                        { b: [40, 24], e: `div`, c: `p-toggleswitch-slider`, s: `background-color: rgb(0, 0, 255)`, n: 1 },
                    ],
                },
            ],
        });
    });

    it(`keeps an attribute some rule tests, its value only when a rule tests for that one, and no other`, () => {
        styled(`[data-row-title] { line-height: 20px } @media (min-width: 1px) { [data-mode="tight"] { gap: 0 } } [data-path] { color: red }`);
        expect(
            read(
                `<div data-box="0,0,300,40" data-mode="tight" data-path="/home/someone/letter.txt" data-id="42" title="a letter">` +
                    `<p data-box="0,0,90,16" data-lines="90" data-row-title>ninety</p></div>`,
            ),
        ).toEqual({
            e: `div`,
            // A path is a reader's own words, so it is kept as there and never as what it says.
            a: [`data-mode`, `tight`, `data-path`, ``],
            k: [{ e: `p`, a: [`data-row-title`, ``], k: [{ h: 12.8, w: [90] }] }],
        });
    });

    it(`keeps a sheet drawn inside the region, with nothing it would load, and counts any other undrawn tag as a sibling`, () => {
        const drawn = read(
            `<article data-box="0,0,300,40">` +
                `<style>@import url("far.css");.dm b{display:block;background:url("x.png")}</style>` +
                `<template></template>` +
                `<b data-box="0,0,200,16" data-lines="90" style="display: block">Routes</b>` +
                `</article>`,
        );
        expect(drawn).toMatchObject({ k: [{ css: `.dm b{display:block;background:none}` }, 1, { e: `b` }] });

        // Nothing but rules is nothing to draw.
        expect(read(`<article data-box="0,0,300,40"><style>.dm{color:red}</style></article>`)).toBeUndefined();
    });

    it(`keeps the room a sheet's own words held open, and none of them`, () => {
        styled(`.tab::after { display: block; height: 0; --said: attr(data-name); content: var(--said) }`);
        const computed = globalThis.getComputedStyle;
        // The test's DOM lays out no generated words: a file's name in bold is 64 wide, unseen under the 60 it is drawn at.
        const spy = jest.spyOn(globalThis, `getComputedStyle`).mockImplementation((element, part) =>
            part === undefined || part === null
                ? computed(element)
                : Object.assign(document.createElement(`i`).style, part === `::after` ? { content: `"x"`, width: `64px` } : { content: `none` }),
        );
        const tab = read(`<p data-box="0,0,64,16"><span class="tab" data-name="letter.txt" data-box="0,0,64,16" data-lines="60">letter.txt</span></p>`);
        spy.mockRestore();
        expect(tab).toEqual({
            e: `p`,
            k: [{ e: `span`, c: `tab`, k: [{ h: 12.8, w: [60] }, { b: [64, 0], g: 1 }] }],
        });
    });

    it(`takes the words between two elements as one run, whatever markers a framework left in it`, () => {
        const root = laidOut(`<p data-box="0,0,120,16" data-lines="120" class="flex"></p>`);
        root.append(``, `two`, document.createComment(`v-if`), ` words`, ``);
        const imprint = takeImprint(root);
        expect(imprint?.root.k).toEqual([{ h: 12.8, w: [120], m: 66.667 }]);
    });

    it(`presses a line of words to its longest unbroken piece, as the page would`, () => {
        // Ten pixels a letter, spaces included.
        const pressedTo = (words: string): unknown => read(`<p data-box="0,0,400,16" data-lines="${words.length * 10}">${words}</p>`);
        // After a dash, a question mark or an ellipsis a line may break; after a slash or a dot it may not.
        expect(pressedTo(`git worktree-checkout now`)).toMatchObject({ k: [{ m: 90 }] });
        expect(pressedTo(`see github.com/acme here`)).toMatchObject({ k: [{ m: 150 }] });
        expect(pressedTo(`漢字 ab`)).toMatchObject({ k: [{ m: 20 }] });
    });

    it(`keeps how far a strip was scrolled sideways, and draws what opens on its end from there`, async () => {
        const root = laidOut(
            `<div data-box="0,0,300,40"><div data-box="0,0,300,20" class="strip"><p data-box="0,0,600,16" data-lines="600">Tabs</p></div><div data-box="20,0,300,20" class="talk" data-opens-at-end><p data-box="20,0,300,16" data-lines="300">Last</p></div></div>`,
        );
        const [strip, talk] = root.children;
        Object.assign(strip ?? {}, { scrollLeft: 120 });
        Object.assign(talk ?? {}, { scrollTop: 900 });
        const imprint = takeImprint(root);
        expect(imprint?.root.k).toMatchObject([{ p: 120 }, { z: 1, k: [{ e: `p` }] }]);
    });

    // Each of these came back wrong on a phone alone, where a row has no room to spare (2026-12-23).
    it(`gives words that wrapped in a flex row the width they would run to, though something stands before them`, () => {
        const row = read(
            `<button data-box="0,0,97,52" data-lines="37,56,33" style="display: flex"><i data-box="0,0,12,12"></i>Add a published port</button>`,
        );
        expect(row).toMatchObject({ k: [{}, { w: [37, 56, 33], f: 126 }] });
    });

    it(`keeps a column as wide as an icon below the band that holds it open`, () => {
        const row = read(
            `<div data-box="0,0,300,4000"><span data-box="0,0,20,4000"><svg data-box="2500,0,20,20"></svg></span><p data-box="0,20,280,16" data-lines="200">Words</p></div>`,
        );
        expect(row).toMatchObject({ k: [{ e: `span`, k: [{ b: [20, 20], g: 1 }] }, { e: `p` }] });
    });

    it(`draws no bar for the comma that closed another thing's line`, () => {
        const line = read(
            `<p data-box="0,0,300,32" data-lines="3,150"><code data-box="0,0,290,16" data-lines="290">a/path</code>, outside every repository.</p>`,
        );
        expect(line).toMatchObject({ k: [{ e: `code` }, { w: [0, 150] }] });
    });

    it(`draws a button that took its row's spare room at the size that came to`, () => {
        const button = `<button data-box="0,0,160,28" style="flex-grow: 1; flex-basis: auto; background-color: rgb(9, 9, 9)">Review</button>`;
        expect(read(`<div data-box="0,0,330,28">${button}</div>`)).toMatchObject({ k: [{ b: [160, 28], y: 1 }] });
    });

    // The page picked in Connections, Apps, Asks and four more was one grey slab in a menu of glyphs and names (2026-12-23).
    it(`keeps the page picked in a side menu as a row, and draws a button of its size whole`, () => {
        const picked = (style: string): string =>
            `<nav data-box="0,0,260,40"><button data-box="0,0,260,40" style="display: flex; background-color: rgb(9, 9, 9); ${style}">` +
            `<span data-box="10,40,80,16" data-lines="80">Connected</span></button></nav>`;
        expect(read(picked(`text-align: left`))).toMatchObject({ k: [{ e: `button`, k: [{ e: `span`, k: [{ w: [80] }] }] }] });
        expect(read(picked(`justify-content: center; text-align: center`))).toMatchObject({ k: [{ b: [260, 40] }] });
        // The open file in the tree is a row as low as a badge, and a pill of a dot and a word is still a pill.
        const low = picked(`text-align: left`).replaceAll(`,260,40"`, `,260,26"`);
        expect(read(low)).toMatchObject({ k: [{ e: `button`, k: [{ e: `span`, k: [{ w: [80] }] }] }] });
        expect(read(low.replaceAll(`button`, `div`))).toMatchObject({ k: [{ b: [260, 26] }] });
        // A folder's tile is no button by its tag, and is a row all the same.
        const tile = picked(`text-align: start`).replaceAll(`button`, `div`).replace(`<div`, `<div role="option"`);
        expect(read(tile)).toMatchObject({ k: [{ e: `div`, k: [{ e: `span` }] }] });
    });

    it(`draws a bar of filled shares, and no chart of the same width`, () => {
        const drawing = (height: number, of: string): string => `<svg data-box="0,0,500,${height}" style="display: block">${of}</svg>`;
        expect(read(`<div data-box="0,0,500,200">${drawing(8, `<rect></rect><rect></rect>`)}</div>`)).toMatchObject({ k: [{ b: [500, 8] }] });
        expect(read(`<div data-box="0,0,500,200">${drawing(8, `<rect></rect>`)}</div>`)).not.toMatchObject({ k: [{ g: 1 }] });
        expect(read(`<div data-box="0,0,500,200">${drawing(120, `<rect></rect>`)}</div>`)).toMatchObject({ k: [{ g: 1 }] });
        expect(read(`<div data-box="0,0,500,200">${drawing(12, `<path></path>`)}</div>`)).toMatchObject({ k: [{ g: 1 }] });
    });

    // An app's orange plate and a failing build's red one stood in full colour among the bars (2026-12-23).
    it(`draws a fill that says something in the bar's ink, and leaves a tint what it is`, () => {
        const { getContext } = HTMLCanvasElement.prototype;
        const palette = { fillStyle: ``, fillRect: () => {}, getImageData: () => ({ data: numbers(palette.fillStyle.replace(/[^\d,]/g, ``)) }) };
        HTMLCanvasElement.prototype.getContext = (() => palette) as unknown as typeof getContext;
        try {
            const plate = (color: string): Readable | undefined =>
                read(`<div data-box="0,0,300,44"><div data-box="0,0,200,44" style="background-color: ${color}"><p data-box="0,0,90,16" data-lines="90">Words</p></div></div>`);
            expect(plate(`rgb(255, 112, 48)`)).toMatchObject({ k: [{ e: `div`, v: 1 }] });
            expect(plate(`rgb(255, 226, 222)`)).not.toMatchObject({ k: [{ v: 1 }] });
        } finally {
            HTMLCanvasElement.prototype.getContext = getContext;
        }
    });

    it(`draws a colour a mask cuts to a glyph, and the disc a face stands on, as neutral marks`, () => {
        const mark = (style: string): string => `<span data-box="0,0,48,48" style="display: flex; background-color: rgb(9, 9, 9); ${style}"></span>`;
        const face = mark(`border-radius: 9999px`).replace(`></span>`, `>AS</span>`);
        expect(read(`<div data-box="0,0,300,48">${mark(`mask-image: url(mark.svg)`)}${face}</div>`)).toMatchObject({
            k: [{ b: [48, 48] }, { b: [48, 48] }],
        });
        const track = `<div data-box="0,0,500,4" style="background-color: rgb(250, 210, 205)"><i data-box="0,200,2,4"></i></div>`;
        expect(read(`<div data-box="0,0,500,48">${track}</div>`)).toMatchObject({ k: [{ e: `div`, v: 1 }] });
        // A plate stays, neutral, for what stands on it to be drawn there.
        expect(read(`<div data-box="0,0,300,48">${mark(`border-radius: 8px`)}</div>`)).toMatchObject({ k: [{ e: `span`, v: 1 }] });
    });

    it(`draws a strip of tabs as its tabs, not as one slab over them`, () => {
        const tab = (left: number) => `<button data-box="0,${left},90,28" data-lines="60" role="tab">A tab</button>`;
        const strip = read(
            `<div data-box="0,0,300,40"><div data-box="0,0,300,28" class="flex" style="background-color: rgb(9, 9, 9)">${tab(0)}${tab(90)}</div></div>`,
        );
        expect(strip).toMatchObject({ k: [{ e: `div`, c: `flex`, k: [{ e: `button` }, { e: `button` }] }] });
    });

    it(`takes a boxless run of grid items by the boxes of its children`, () => {
        const imprint = takeImprint(
            laidOut(
                `<div style="display: contents">` +
                    `<div data-box="0,0,200,80" class="rounded-xl bg-card"><p data-box="16,16,120,16" data-lines="120">one</p></div>` +
                    `<div data-box="0,212,200,80" class="rounded-xl bg-card"><p data-box="16,228,90,16" data-lines="90">two</p></div>` +
                    `</div>`,
            ),
        );
        expect(imprint?.root.k?.map((tile) => readable(tile, imprint.t))).toEqual([
            { e: `div`, c: `rounded-xl bg-card`, k: [{ e: `p`, k: [{ h: 12.8, w: [120] }] }] },
            { e: `div`, c: `rounded-xl bg-card`, k: [{ e: `p`, k: [{ h: 12.8, w: [90] }] }] },
        ]);
    });

    // <Await>'s shape: its root and the wrapper that hides the answer while it holds are both boxless.
    it(`takes a root boxless through more than one layer by the boxes laid out inside it`, () => {
        const imprint = takeImprint(
            laidOut(
                `<div style="display: contents"><div style="display: contents">` +
                    `<section data-box="0,0,400,80" class="flex flex-col gap-2"><p data-box="0,0,200,16" data-lines="200">rows</p></section>` +
                    `</div></div>`,
            ),
        );
        expect(imprint?.root.k?.map((wrapper) => readable(wrapper, imprint.t))).toEqual([
            {
                e: `div`,
                s: `display: contents`,
                k: [
                    {
                        e: `section`,
                        c: `flex flex-col gap-2`,
                        k: [{ e: `p`, k: [{ h: 12.8, w: [200] }] }],
                    },
                ],
            },
        ]);
    });

    it(`takes nothing from a tree the DOM never laid out`, () => {
        expect(takeImprint(laidOut(`<div><p>no box anywhere</p></div>`))).toBeUndefined();
    });

    it(`takes nothing from a root with nothing measurable inside it`, () => {
        expect(takeImprint(laidOut(`<div data-box="0,0,200,40"><p style="display: none">hidden</p></div>`))).toBeUndefined();
    });
});

const mount = (render: () => VNode): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({ render });
    app.mount(host);
    mounted.push({ app, host });
    return host;
};

const FALLBACK = () => h(`p`, { class: `fallback` }, `hand-drawn`);

describe(`<SkeletonSnapshot>`, () => {
    it.each([`content`, `wide`, `full`])(`keeps the %s page width on root and nested page shells`, async (width) => {
        styled(`.ui-page[data-width="${width}"] { max-width: 10px }`);
        const imprint = takeImprint(
            laidOut(
                `<div data-box="0,0,1280,120" class="ui-page" data-width="${width}" data-private="not layout">` +
                    `<div data-box="0,0,1200,80" class="ui-page" data-width="${width}">` +
                    `<p data-box="0,0,200,16" data-lines="120">page content</p></div></div>`,
            ),
        );
        if (imprint === undefined) {
            throw new Error(`page fixture has no imprint`);
        }
        rememberImprint(`default`, `page`, imprint);
        const host = mount(() => h(SkeletonSnapshot, { of: `page` }));
        await nextTick();

        expect([...host.querySelectorAll(`.ui-page`)].map((page) => page.getAttribute(`data-width`))).toEqual([width, width]);
        expect(host.querySelector(`[data-private]`)).toBeNull();
    });

    it(`draws back the rules a region brought with it`, async () => {
        const imprint = takeImprint(
            laidOut(`<article data-box="0,0,300,40"><style>.dm{gap:4px}</style><p data-box="0,0,200,16" data-lines="90" class="dm">Routes</p></article>`),
        );
        if (imprint === undefined) {
            throw new Error(`the fixture took no imprint`);
        }
        rememberImprint(`default`, `map`, imprint);
        const host = mount(() => h(SkeletonSnapshot, { of: `map` }));
        await nextTick();
        expect([...(host.querySelector(`[data-skeleton-snapshot]`)?.children ?? [])].map((child) => child.outerHTML.slice(0, 26))).toEqual([
            `<style>.dm{gap:4px}</style`,
            `<p class="dm"><skeleton-li`,
        ]);
    });

    it(`draws its fallback until the name has an imprint in the current scope, then the imprint`, async () => {
        const scope = ref(`sandbox-a`);
        configureSkeletonSnapshots({ scope: () => scope.value });
        const host = mount(() => h(SkeletonSnapshot, { of: `list` }, { default: FALLBACK }));
        expect(host.querySelector(`.fallback`)?.textContent).toBe(`hand-drawn`);

        rememberImprint(`sandbox-a`, `list`, imprintOfList());
        await nextTick();

        const ghost = host.querySelector(`[data-skeleton-snapshot]`);
        expect(ghost?.tagName).toBe(`UL`);
        expect(ghost?.className).toBe(`divide-y skeleton-snapshot`);
        expect(ghost?.getAttribute(`aria-hidden`)).toBe(`true`);
        expect(ghost?.hasAttribute(`inert`)).toBe(true);
        expect(ghost?.hasAttribute(`data-v-abc123`)).toBe(true);
        expect(host.querySelector(`.fallback`)).toBeNull();
        // The name's two lines, one bar each, broken between, each as wide as its line and no narrower than its longest word.
        const name = host.querySelector(`li > span[style*="font-size"]`);
        expect([...(name?.querySelectorAll<HTMLElement>(`.skeleton`) ?? [])].map((bar) => bar.style.gridTemplateColumns)).toEqual([
            `minmax(42.462px, 120px)`,
            `minmax(42.462px, 64px)`,
        ]);
        expect(name?.querySelectorAll(`br`)).toHaveLength(1);
        // No word of the content reaches the ghost: only the mark of no width that gives a button its baseline.
        expect(ghost?.textContent?.replaceAll(`\u200B`, ``).trim()).toBe(``);
        // And no `span` the page had not: a rule on the page's own would lay it out as one.
        expect(ghost?.querySelectorAll(`span`)).toHaveLength(2);

        // Another sandbox has no imprint of its own under the name.
        scope.value = `sandbox-b`;
        await nextTick();
        expect(host.querySelector(`[data-skeleton-snapshot]`)).toBeNull();
        expect(host.querySelector(`.fallback`)).not.toBeNull();
    });

    it(`announces the wait when given a label, instead of hiding itself`, async () => {
        rememberImprint(`default`, `list`, imprintOfList());
        const host = mount(() => h(SkeletonSnapshot, { of: `list`, label: `Reading the list` }, { default: FALLBACK }));
        await nextTick();
        const ghost = host.querySelector(`[data-skeleton-snapshot]`);
        expect(ghost?.getAttribute(`role`)).toBe(`status`);
        expect(ghost?.getAttribute(`aria-label`)).toBe(`Reading the list`);
        expect(ghost?.hasAttribute(`aria-hidden`)).toBe(false);
    });

    it(`lets a saved wide control shrink even if its live layout kept it rigid`, () => {
        rememberImprint(`default`, `controls`, {
            ...imprintOfList(),
            t: [`shrink-0`],
            root: {
                e: `div`,
                k: [{ b: [20, 20], n: 1 }, { b: [280, 24], c: 0 }],
            },
        });
        const host = mount(() => h(SkeletonSnapshot, { of: `controls` }));
        const [icon, control] = host.querySelectorAll<HTMLElement>(`.skeleton`);

        expect(icon?.style.minInlineSize).toBe(`min(20px, 100%)`);
        expect(icon?.style.flexShrink).toBe(`0`);
        expect(control?.style.width).toBe(`280px`);
        expect(control?.style.flexShrink).toBe(`1`);
    });
});

describe(`v-skeleton-source`, () => {
    // Reports once on observe, as a browser's observer reports an element's first size.
    class ReportingObserver implements ResizeObserver {
        constructor(private readonly report: ResizeObserverCallback) {}
        static watched: Element[] = [];
        observe(target: Element): void {
            ReportingObserver.watched.push(target);
            const entry = {
                target,
                contentRect: rect(0, 0, 0, 0),
                borderBoxSize: [],
                contentBoxSize: [],
                devicePixelContentBoxSize: [],
            } satisfies ResizeObserverEntry;
            this.report([entry], this);
        }
        unobserve(): void {}
        disconnect(): void {}
    }
    const { ResizeObserver: realObserver, requestAnimationFrame: realFrame } = globalThis;
    // Which box a source is watched by is looked up in the next animation frame; frames run when a case says so.
    const frames: FrameRequestCallback[] = [];
    beforeEach(() => {
        jest.useFakeTimers();
        globalThis.ResizeObserver = ReportingObserver;
        globalThis.requestAnimationFrame = (callback) => frames.push(callback);
    });
    afterEach(() => {
        jest.useRealTimers();
        globalThis.ResizeObserver = realObserver;
        globalThis.requestAnimationFrame = realFrame;
        frames.length = 0;
        ReportingObserver.watched = [];
    });

    // Mounts a source and lets the frame after its mount run, as a browser does before anything settles.
    const source = (name: string): void => {
        mount(() =>
            withDirectives(
                h(`div`, { "data-box": `0,0,300,40` }, [h(`span`, { "data-box": `0,0,90,16`, "data-lines": `90` }, `ninety`)]),
                [[vSkeletonSource, name]],
            ),
        );
        for (const frame of frames.splice(0)) {
            frame(performance.now());
        }
    };

    it(`takes the element's imprint once it has settled`, async () => {
        const scope = ref(`sandbox-a`);
        configureSkeletonSnapshots({ scope: () => scope.value });
        source(`row`);
        await nextTick();
        expect(imprintOf(`row`)).toBeUndefined();

        jest.advanceTimersByTime(500);
        expect(imprintOf(`row`)?.root.k).toEqual([{ e: `span`, k: [{ h: 12.8, w: [90] }] }]);

        // Content arriving inside a box that keeps its size (an editor filling its pane) is taken again once quiet.
        const late = document.createElement(`span`);
        late.setAttribute(`data-box`, `20,0,40,16`);
        late.setAttribute(`data-lines`, `40`);
        late.textContent = `late`;
        document.querySelector(`[data-box="0,0,300,40"]`)?.append(late);
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        expect(imprintOf(`row`)?.root.k).toEqual([
            { e: `span`, k: [{ h: 12.8, w: [90] }] },
            { e: `span`, k: [{ h: 12.8, w: [40] }] },
        ]);
    });

    // What is on screen is not always what the next visit opens on. Each of these took the look's place until 2026-12-23,
    // and the next wait drew half a page, or a list of the one row that matched.
    it(`keeps the look it holds while part of the page is a placeholder, or the reader is filtering it`, async () => {
        source(`row`);
        await nextTick();
        jest.advanceTimersByTime(500);
        const held = imprintOf(`row`);
        const root = document.querySelector(`[data-box="0,0,300,40"]`);
        const settleWith = async (html: string): Promise<void> => {
            root?.insertAdjacentHTML(`beforeend`, html);
            await Promise.resolve();
            jest.advanceTimersByTime(500);
        };

        await settleWith(`<i data-box="20,0,40,8" class="skeleton"></i>`);
        expect(imprintOf(`row`)).toBe(held);
        root?.querySelector(`i`)?.remove();

        const filter = document.createElement(`input`);
        filter.value = `nin`;
        filter.setAttribute(`data-box`, `20,0,90,16`);
        root?.append(filter);
        filter.focus();
        await settleWith(``);
        expect(imprintOf(`row`)).toBe(held);
        filter.blur();

        await settleWith(`<span data-box="20,0,40,16" data-lines="40">late</span>`);
        expect(imprintOf(`row`)?.root.k).toHaveLength(3);
    });

    it(`walks a page the clock cut short once more, and lets no cut look take a whole one's place`, async () => {
        // Every reading of the clock is a second on, so any walk past the first hundred nodes runs out.
        const clock = jest.spyOn(performance, `now`);
        source(`row`);
        await nextTick();
        jest.advanceTimersByTime(500);
        const held = imprintOf(`row`);

        let seconds = 0;
        let walks = 0;
        const createRange = jest.spyOn(document, `createRange`);
        clock.mockImplementation(() => (seconds += 1_000));
        createRange.mockImplementation(() => {
            walks += 1;
            // The first walk ends before anything is remembered in its place.
            if (walks === 2) {
                expect(imprintOf(`row`)).toBe(held);
            }
            return new Range();
        });
        const rows = Array.from({ length: 150 }, (_, row) => `<p data-box="${row},0,40,1" data-lines="40">row</p>`).join(``);
        document.querySelector(`[data-box="0,0,300,40"]`)?.insertAdjacentHTML(`beforeend`, rows);
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        clock.mockRestore();
        createRange.mockRestore();

        expect(walks).toBe(2);
        expect(imprintOf(`row`)).not.toBe(held);
    });

    it(`takes a page that opens on its end from there, and any other from its top`, async () => {
        const rows = [0, 1, 2, 3, 4, 5].map((row) => h(`p`, { "data-box": `${row * 1_000},0,300,16`, "data-lines": `${row + 1}0` }, `row`));
        const tall = (name: string, modifiers: Record<string, true>): void => {
            mount(() =>
                withDirectives(
                    h(
                        `div`,
                        { "data-box": `0,0,300,6000` },
                        rows.map((row) => h(row)),
                    ),
                    [[vSkeletonSource, name, ``, modifiers]],
                ),
            );
        };
        tall(`page`, {});
        tall(`transcript:c1`, { end: true });
        for (const frame of frames.splice(0)) {
            frame(performance.now());
        }
        await nextTick();
        jest.advanceTimersByTime(500);

        const widths = (name: string) => imprintOf(name)?.root.k?.flatMap((row) => (typeof row === `object` && `k` in row ? (row.k ?? []) : []));
        expect(widths(`page`)?.[0]).toMatchObject({ w: [10] });
        expect(widths(`transcript:c1`)?.at(-1)).toMatchObject({ w: [60] });
        expect(widths(`transcript:c1`)).not.toContainEqual({ h: 12.8, w: [10] });
    });

    // Mount reads no style (it would recompute everything just inserted): the box is looked up in the next frame, once
    // for every source mounted since the last, and a source with none of its own (`display: contents`) is watched
    // through its parent.
    it(`looks up which box to watch in the frame after mount, its parent's for a source with none`, async () => {
        mount(() =>
            h(`section`, { "data-box": `0,0,300,40` }, [
                withDirectives(h(`div`, { style: `display: contents` }, [h(`span`, { "data-box": `0,0,90,16`, "data-lines": `90` }, `ninety`)]), [
                    [vSkeletonSource, `answer`],
                ]),
                withDirectives(h(`div`, { "data-box": `0,0,300,40` }), [[vSkeletonSource, `row`]]),
            ]),
        );
        expect(ReportingObserver.watched).toEqual([]);
        expect(frames).toHaveLength(1);

        frames.splice(0)[0]?.(performance.now());
        expect(ReportingObserver.watched.map((element) => element.tagName)).toEqual([`SECTION`, `DIV`]);
    });

    it(`never watches a source gone before its frame`, async () => {
        const shown = ref(true);
        mount(() => (shown.value ? withDirectives(h(`div`, { "data-box": `0,0,300,40` }), [[vSkeletonSource, `row`]]) : h(`p`)));
        shown.value = false;
        await nextTick();

        frames.splice(0)[0]?.(performance.now());
        expect(ReportingObserver.watched).toEqual([]);
    });

    it(`drops a capture whose scope changed while it waited`, async () => {
        const scope = ref(`sandbox-a`);
        configureSkeletonSnapshots({ scope: () => scope.value });
        source(`row`);
        await nextTick();

        scope.value = `sandbox-b`;
        jest.advanceTimersByTime(500);
        expect(imprintOf(`row`)).toBeUndefined();
        scope.value = `sandbox-a`;
        expect(imprintOf(`row`)).toBeUndefined();
    });
});

describe(`the imprint store`, () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const persisting = (stored: ReadonlyMap<string, SkeletonImprint> = new Map()) => {
        const saves: [string, string[]][] = [];
        let cleared = 0;
        const persistence: SkeletonPersistence = {
            load: () => Promise.resolve(stored),
            save: (scope, imprints) => {
                saves.push([scope, [...imprints.keys()]]);
                return Promise.resolve();
            },
            clear: () => {
                cleared += 1;
                return Promise.resolve();
            },
        };
        return { persistence, saves, cleared: () => cleared };
    };

    it(`fills a scope from disk without overwriting an imprint this page already took`, async () => {
        const onDisk = { ...imprintOfList(), at: 1 };
        const fresh = { ...imprintOfList(), at: 2 };
        const { persistence } = persisting(new Map([[`list`, onDisk], [`other`, onDisk]]));
        configureSkeletonSnapshots({ scope: () => `sandbox-a`, persistence });
        rememberImprint(`sandbox-a`, `list`, fresh);

        await loadImprintScope(`sandbox-a`);
        expect(imprintOf(`list`)?.at).toBe(2);
        expect(imprintOf(`other`)?.at).toBe(1);
    });

    // Another sandbox's views are handed over at boot, its variants left on disk until it is drawn: a partial hand-over
    // must not count as the scope's load, or what was left behind would never be read.
    it(`still reads from disk what a partial hand-over left behind, the first time the scope is drawn`, async () => {
        const onDisk = { ...imprintOfList(), at: 1 };
        const { persistence } = persisting(new Map([[`list`, onDisk], [`transcript:c1`, onDisk]]));
        configureSkeletonSnapshots({ scope: () => `sandbox-b`, persistence });
        adoptImprints(`sandbox-b`, new Map([[`list`, { ...imprintOfList(), at: 2 }]]), true);

        expect(imprintOf(`list`)?.at).toBe(2);
        await loadImprintScope(`sandbox-b`);
        expect(imprintOf(`transcript:c1`)?.at).toBe(1);
        expect(imprintOf(`list`)?.at).toBe(2);
    });

    it(`batches writes into one save per scope, and skips an imprint that did not change`, () => {
        const { persistence, saves } = persisting();
        configureSkeletonSnapshots({ scope: () => `sandbox-a`, persistence });
        rememberImprint(`sandbox-a`, `list`, imprintOfList());
        rememberImprint(`sandbox-a`, `rail`, imprintOfList());
        expect(saves).toEqual([]);

        jest.advanceTimersByTime(2_000);
        // The idle hop is a 0 ms timer set from inside the window's own, due a millisecond on since Bun 1.5: run it.
        jest.runOnlyPendingTimers();
        expect(saves).toEqual([[`sandbox-a`, [`list`, `rail`]]]);

        // Taken again a minute later, the same: nothing to write.
        rememberImprint(`sandbox-a`, `list`, { ...imprintOfList(), at: 61_000 });
        jest.advanceTimersByTime(2_000);
        jest.runOnlyPendingTimers();
        expect(saves).toHaveLength(1);
    });

    // A sandbox opened for the first time draws its pages while they wait as the account last saw them in any sandbox,
    // under names that carry the sandbox where the route does; never another conversation's turns or another file's diff.
    describe(`lending between sandboxes`, () => {
        const lends = (name: string): boolean => !name.includes(`:`) || name.startsWith(`route:`);
        const scope = ref(`sandbox-b`);
        beforeEach(async () => {
            await clearImprints();
            scope.value = `sandbox-b`;
            configureSkeletonSnapshots({ scope: () => scope.value, lends });
        });

        it(`draws the newest look another sandbox has of a view or a page this one has never drawn`, () => {
            rememberImprint(`sandbox-a`, `sandbox.secrets`, { ...imprintOfList(), at: 1 });
            rememberImprint(`sandbox-c`, `sandbox.secrets`, { ...imprintOfList(), at: 2 });
            lendImprints(`sandbox-a`, new Map([[`route:/s/sandbox-a/settings/secrets`, { ...imprintOfList(), at: 3 }]]));

            expect(imprintOf(`sandbox.secrets`)?.at).toBe(2);
            expect(imprintOf(`route:/s/sandbox-b/settings/secrets`)?.at).toBe(3);
        });

        it(`draws this sandbox's own look over any it is lent`, () => {
            rememberImprint(`sandbox-a`, `sandbox.secrets`, { ...imprintOfList(), at: 5 });
            rememberImprint(`sandbox-b`, `sandbox.secrets`, { ...imprintOfList(), at: 1 });

            expect(imprintOf(`sandbox.secrets`)?.at).toBe(1);
        });

        it(`lends neither one item's look nor a look of nothing`, () => {
            rememberImprint(`sandbox-a`, `diff:src/app.ts`, imprintOfList());
            rememberImprint(`sandbox-a`, `sandbox.roles`, emptyImprint(1));

            expect(imprintOf(`diff:src/app.ts`)).toBeUndefined();
            expect(imprintOf(`sandbox.roles`)).toBeUndefined();
        });

        it(`forgets what it lends on sign-out`, async () => {
            rememberImprint(`sandbox-a`, `sandbox.secrets`, imprintOfList());
            await clearImprints();

            expect(imprintOf(`sandbox.secrets`)).toBeUndefined();
        });
    });

    it(`forgets every scope, in memory and on disk, on sign-out`, async () => {
        const { persistence, cleared } = persisting();
        configureSkeletonSnapshots({ scope: () => `sandbox-a`, persistence });
        rememberImprint(`sandbox-a`, `list`, imprintOfList());

        await clearImprints();
        expect(cleared()).toBe(1);
        expect(imprintOf(`list`)).toBeUndefined();
    });
});
