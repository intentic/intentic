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

    it(`keeps a labeled ghost announced on the root while marking remembered children inert`, async () => {
        configureSkeletonSnapshots({ scope: () => `sandbox-a` });
        rememberImprint(`sandbox-a`, `list`, imprintOfList());
        const host = mount(() => h(SkeletonSnapshot, { of: `list`, label: `Loading list` }, { default: FALLBACK }));
        await nextTick();

        const ghost = host.querySelector(`[data-skeleton-snapshot]`)!;
        expect(ghost.getAttribute(`role`)).toBe(`status`);
        expect(ghost.getAttribute(`aria-busy`)).toBe(`true`);
        expect(ghost.getAttribute(`aria-label`)).toBe(`Loading list`);
        expect(ghost.hasAttribute(`inert`)).toBe(false);
        const child = ghost.querySelector(`li`)!;
        expect(child.hasAttribute(`inert`)).toBe(true);
        expect(child.getAttribute(`aria-hidden`)).toBe(`true`);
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
            withDirectives(h(`div`, { "data-box": `0,0,300,40` }, [h(`span`, { "data-box": `0,0,90,16`, "data-lines": `90` }, `ninety`)]), [
                [vSkeletonSource, name],
            ]),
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
        const { persistence } = persisting(
            new Map([
                [`list`, onDisk],
                [`other`, onDisk],
            ]),
        );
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
        const { persistence } = persisting(
            new Map([
                [`list`, onDisk],
                [`transcript:c1`, onDisk],
            ]),
        );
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
