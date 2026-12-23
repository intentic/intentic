/* Skeleton replay: each page's remembered look, drawn over the page it was taken from, and everything that moved. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { type Browser, chromium, type Page } from "@playwright/test";
import { DEMO_SURFACES, type DemoSurface } from "./surfaces.mts";

// WHAT A SECOND VISIT DRAWS WHILE IT WAITS, HELD TO THE PAGE ITSELF. A remembered look is taken from the live page
// (@intentic/ui lib/skeleton), which was long read as "it cannot drift". It can: until 2026-12-23 a switch came back as
// two pills, one hanging under the other, on every page that has one, since the imprint left out what a component's own
// rule placed. So this takes each region's imprint, draws the ghost in the region's place, and compares every line of words
// and everything painted with what it was kept from. A thing off by more than TOLERANCE_PX, a block drawn where nothing
// stood, or one missing, is named with what it was:
//   pnpm e2e:skeletons:replay --origin=http://127.0.0.1:<port>   (a running demo dev server: it reads the kit's source)
//   … --only=hub-agent,workspace                                 surfaces whose name holds one of these
//   … --width=390 --height=844 --scheme=dark                     a phone, a look
//   … --shots=/tmp/replay                                        the page and its ghost, side by side by name
// One boot serves many pages, so the whole list takes about five minutes.

const BASE = `/demo`;
const TOLERANCE_PX = 2;
const WORKERS = 3;
// Where the app stops being a phone's.
const WIDE_PX = 768;
const UI = join(repoRoot(import.meta.url), `_editor/ui/src/lib/skeleton`);

interface Fault {
    /**
     * How it differs: a thing `missing`, a `phantom` nobody saw, another `size`, `moved`, words on other `lines`, or a
     * `loud` colour still there, as if the page had loaded.
     */
    readonly kind: `missing` | `phantom` | `size` | `moved` | `lines` | `loud`;
    /** What it was kept from, by its tag and first classes, in its parent. */
    readonly of: string;
    readonly by: string;
}

interface Replayed {
    readonly surface: string;
    readonly things: number;
    readonly faults: readonly Fault[];
    readonly error?: string;
}

/* Every <Await>'s answer on the page, replaced by its ghost and compared. Browser realm. */
const replayPage = (page: Page): Promise<{ things: number; faults: Fault[] }> =>
    page.evaluate(
        async ({ files, tolerance, CUT_ROW_PX, LOUD_CHROMA }) => {
            // What this reads of an imprint's node (imprintModel.ts); the page imports the real thing by address.
            interface Kept {
                readonly k?: readonly (Kept | 0 | 1)[];
                readonly w?: readonly number[];
                readonly b?: readonly [number, number];
            }
            interface Seen {
                readonly source: Element | Text;
                readonly lines: DOMRect[];
                readonly boxless: boolean;
                readonly painted: boolean;
                readonly shown: boolean;
            }
            type Trace = (node: Kept, source: Element | Text) => void;
            const { takeImprint } = (await import(`${files}/skeletonImprint.ts`)) as {
                takeImprint: (root: Element, options: { budgetMs: number; traced: Trace }) => { root: Kept } | undefined;
            };
            const ghostFile = `${files}/skeletonGhost.ts`;
            const { SkeletonGhost } = (await import(ghostFile)) as { SkeletonGhost: unknown };
            // The very Vue the ghost was compiled against: a second copy would not render its nodes.
            const vueFile = /from "([^"]*vue[^"]*)"/u.exec(await (await fetch(ghostFile)).text())?.[1] ?? ``;
            const { h, render } = (await import(vueFile)) as {
                h: (of: unknown, props: object) => unknown;
                render: (node: unknown, into: { insertBefore: (ghost: Element) => void }) => void;
            };

            const shown = (element: Element): boolean =>
                getComputedStyle(element).display === `contents` || element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
            // A box nobody sees is told by what stands in it: only its words, its glyphs and its painted boxes are compared.
            const paints = (style: CSSStyleDeclaration): boolean =>
                !/^(?:transparent|rgba\(.*, 0\)|.*\/ 0\))$/u.test(style.backgroundColor) ||
                style.backgroundImage !== `none` ||
                style.boxShadow !== `none` ||
                [style.borderTopWidth, style.borderLeftWidth].some((width) => Number.parseFloat(width) > 0);
            const nameOf = (source: Element | Text): string => {
                if (source instanceof Text) {
                    return `“${source.data.trim().slice(0, 30)}”`;
                }
                return [source.localName, ...[...source.classList].slice(0, 6)].join(`.`);
            };
            // The lines a run of words fills, joined where several rects share one, through whatever markers stand in it.
            const linesOf = (first: Text): DOMRect[] => {
                const range = document.createRange();
                let end = first;
                for (let next = first.nextSibling; next !== null && !(next instanceof Element); next = next.nextSibling) {
                    end = next instanceof Text && /\S/u.test(next.data) ? next : end;
                }
                // Letter to letter: the spaces around words are no part of their bar.
                range.setStart(first, Math.max(0, first.data.search(/\S/u)));
                range.setEnd(end, end.data.trimEnd().length);
                const lines: DOMRect[] = [];
                for (const rect of range.getClientRects()) {
                    const last = lines.at(-1);
                    if (last !== undefined && Math.abs(rect.top - last.top) < rect.height / 2) {
                        const left = Math.min(last.left, rect.left);
                        lines[lines.length - 1] = new DOMRect(left, last.top, Math.max(last.right, rect.right) - left, last.height);
                    } else if (rect.width >= 0.5) {
                        lines.push(rect);
                    }
                }
                return lines;
            };
            const see = (source: Element | Text): Seen => {
                if (source instanceof Text) {
                    return {
                        source,
                        lines: linesOf(source),
                        boxless: false,
                        painted: true,
                        shown: source.parentElement !== null && shown(source.parentElement),
                    };
                }
                const { display } = getComputedStyle(source);
                const box = source.getBoundingClientRect();
                const drawn = display === `contents` || (box.width >= 1 && box.height >= 1);
                return {
                    source,
                    lines: [box],
                    boxless: display === `contents`,
                    painted: paints(getComputedStyle(source)),
                    shown: drawn && shown(source),
                };
            };

            const faults: Fault[] = [];
            let things = 0;
            // By eye, not by box: a brand's mark that lost its mask was the right size, and a bright green square.
            const palette = document.createElement(`canvas`).getContext(`2d`, { willReadFrequently: true });
            const loud = (color: string): boolean => {
                if (palette === null) {
                    return false;
                }
                palette.clearRect(0, 0, 1, 1);
                palette.fillStyle = color;
                palette.fillRect(0, 0, 1, 1);
                const [red = 0, green = 0, blue = 0, alpha = 0] = palette.getImageData(0, 0, 1, 1).data;
                return alpha > 127 && Math.max(red, green, blue) - Math.min(red, green, blue) > LOUD_CHROMA;
            };
            const off = (left: number, right = 0): boolean => Math.abs(left - right) > tolerance;

            const compare = (root: Kept, ghostRoot: Element, seen: ReadonlyMap<Kept, Seen>, foot: number): void => {
                const fault = (kind: Fault[`kind`], { source }: Seen, by: string): void => {
                    faults.push({ kind, of: `${nameOf(source)} in ${source.parentElement === null ? `` : nameOf(source.parentElement)}`, by });
                };
                const words = (was: Seen, ghost: Element, at: { x: number; y: number }): boolean => {
                    const bars = [...ghost.querySelectorAll(`.skeleton`)].map((bar) => bar.getBoundingClientRect());
                    if (bars.length > was.lines.length) {
                        fault(`lines`, was, `${was.lines.length} drawn as ${bars.length}`);
                        return true;
                    }
                    const clipped = was.source.parentElement?.closest(`.truncate, .overflow-hidden, [class*="line-clamp"]`) != null;
                    for (const [index, bar] of bars.entries()) {
                        const line = was.lines[index];
                        if (line === undefined || line.bottom > foot) {
                            break;
                        }
                        // A comma that closed another thing's line is kept as nothing (imprintText.ts `closes`).
                        if (bar.width === 0) {
                            continue;
                        }
                        const [x, y] = [bar.x - line.x - at.x, bar.y + bar.height / 2 - line.y - line.height / 2 - at.y];
                        const narrower = !clipped && off(bar.width, line.width);
                        if (off(x) || off(y) || narrower) {
                            fault(narrower ? `size` : `moved`, was, `${x.toFixed(1)},${y.toFixed(1)}, ${(bar.width - line.width).toFixed(1)} wide`);
                            return true;
                        }
                    }
                    return false;
                };
                // Only the first thing off in a row is named: everything after it is pushed by it. `at` is how far the parent
                // itself moved, already said of the parent. Answers whether anything inside was off.
                const walk = (node: Kept, ghost: Element, at: { x: number; y: number }): boolean => {
                    const drawn = [...ghost.childNodes].filter(
                        (child) => !(child instanceof Comment) && !(child instanceof Text && child.data === ``),
                    );
                    let pushed = false;
                    let wrong = false;
                    for (const [index, kid] of (node.k ?? []).entries()) {
                        const mine = drawn[index];
                        const was = typeof kid === `object` ? seen.get(kid) : undefined;
                        if (typeof kid !== `object` || !(mine instanceof Element) || was === undefined) {
                            continue;
                        }
                        things += 1;
                        if (kid.w !== undefined) {
                            const bad = was.shown && !pushed && words(was, mine, at);
                            wrong ||= bad;
                            continue;
                        }
                        const block = kid.b !== undefined;
                        if (was.boxless || (!block && !was.painted)) {
                            const bad = walk(kid, mine, at);
                            wrong ||= bad;
                            pushed ||= bad;
                            continue;
                        }
                        const now = mine.getBoundingClientRect();
                        const seenNow = shown(mine) && now.width >= 1 && now.height >= 1;
                        if (block && seenNow !== was.shown) {
                            fault(was.shown ? `missing` : `phantom`, was, `${Math.round(now.width)}×${Math.round(now.height)}`);
                            [wrong, pushed] = [true, true];
                            continue;
                        }
                        const [box] = was.lines;
                        if (box === undefined || (!was.shown && !seenNow)) {
                            continue;
                        }
                        const to = { x: now.x - box.x, y: now.y - box.y };
                        // What runs past the band an imprint keeps is cut there on purpose, so its height says nothing.
                        const past = box.bottom > foot;
                        const inside = !block && walk(kid, mine, to);
                        const resized = !past && (off(now.width, box.width) || off(now.height, box.height));
                        const moved = !past && (off(to.x, at.x) || off(to.y, at.y));
                        if (resized && !inside) {
                            fault(
                                `size`,
                                was,
                                `${Math.round(box.width)}×${Math.round(box.height)} drawn ${Math.round(now.width)}×${Math.round(now.height)}`,
                            );
                        } else if (moved && !resized && !pushed) {
                            fault(`moved`, was, `${(to.x - at.x).toFixed(1)},${(to.y - at.y).toFixed(1)}`);
                        }
                        wrong ||= resized || inside;
                        pushed ||= resized || moved;
                    }
                    return wrong;
                };
                walk(root, ghostRoot, { x: 0, y: 0 });
            };

            // <Await> holds its answer in two boxless wrappers; only the outermost regions, since each holds those inside it.
            const wrappers = [...document.querySelectorAll(`div.contents`)].filter(
                (element) => element.childNodes.length === 1 && element.firstElementChild?.matches(`div.contents`) === true,
            );
            for (const region of wrappers.filter((element) => !wrappers.some((other) => other !== element && other.contains(element)))) {
                const seen = new Map<Kept, Seen>();
                const imprint = takeImprint(region, {
                    budgetMs: Number.POSITIVE_INFINITY,
                    traced: (node, source) => void seen.set(node, see(source)),
                });
                if (imprint === undefined) {
                    continue;
                }
                const tops = [...seen.values()]
                    .flatMap(({ lines, boxless }) => (boxless ? [] : lines))
                    .filter((box) => box.height >= 1 && box.width >= 1);
                // An imprint keeps two screens; the row it ends in is cut through the middle, so the last of it says nothing.
                const foot = Math.min(...tops.map((box) => box.top)) + innerHeight * 2 - CUT_ROW_PX;
                region.firstElementChild?.setAttribute(`class`, `hidden`);
                // A sheet the region brought with it is gone while it waits, and so are its rules.
                for (const sheet of region.querySelectorAll(`style`)) {
                    sheet.disabled = true;
                }
                // Drawn straight into the region's place, with no wrapper for a sheet to see, so it is laid out as it mounts
                // and can be scrolled to where its content stood.
                render(h(SkeletonGhost, { imprint }), { insertBefore: (ghost: Element) => region.before(ghost) });
                const ghost = region.previousElementSibling;
                if (ghost !== null) {
                    compare(imprint.root, ghost, seen, foot);
                    for (const element of ghost.querySelectorAll(`*`)) {
                        const { backgroundColor } = getComputedStyle(element);
                        if (loud(backgroundColor) && shown(element)) {
                            faults.push({ kind: `loud`, of: nameOf(element), by: backgroundColor });
                        }
                    }
                }
            }
            return { things, faults };
        },
        { files: `${BASE}/@fs${UI}`, tolerance: TOLERANCE_PX, CUT_ROW_PX: 120, LOUD_CHROMA: 90 },
    );

/* The page as it was before `replayPage`, for the next one. Browser realm. */
const restore = (page: Page): Promise<void> =>
    page.evaluate(() => {
        for (const ghost of document.querySelectorAll(`[data-skeleton-snapshot]`)) {
            const region = ghost.nextElementSibling;
            region?.firstElementChild?.setAttribute(`class`, `contents`);
            for (const sheet of region?.querySelectorAll(`style`) ?? []) {
                sheet.disabled = false;
            }
            ghost.remove();
        }
    });

// Nothing waits any more, and the page has been the same for a second.
const settle = async (page: Page): Promise<void> => {
    let last = ``;
    for (let look = 0, same = 0; look < 60 && same < 4; look++) {
        await page.waitForTimeout(250);
        const now = await page.evaluate(() => {
            const waiting = document.querySelectorAll(`[aria-busy="true"], [data-skeleton-snapshot]`).length;
            return waiting > 0 ? `` : `${document.querySelectorAll(`*`).length} ${document.body.innerText.length} ${location.pathname}`;
        });
        same = now !== `` && now === last ? same + 1 : 0;
        last = now;
    }
    // An entrance still playing is measured where it is, not where it ends.
    await page.evaluate(async () => {
        // One that never ends (a pulse) is measured at rest, or a dot is a pixel bigger by the time its ghost is drawn.
        for (const animation of document.getAnimations()) {
            if (animation.effect?.getComputedTiming().endTime === Number.POSITIVE_INFINITY) {
                animation.cancel();
            }
        }
        const ending = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY);
        await Promise.race([Promise.allSettled(ending.map((animation) => animation.finished)), new Promise((done) => setTimeout(done, 3_000))]);
    });
};

/* Adds a service through the app's own client, as the Connections page does, and has the app read its list again. */
const connect = async (page: Page, provider: string): Promise<void> => {
    await page.evaluate(
        async ({ app, service }) => {
            // SAFETY: the app's own client and query cache, by the addresses the running page loaded them from.
            const { sandboxRpc } = (await import(`${app}/client/sandbox/sandboxRpc.ts`)) as {
                sandboxRpc: { capabilities: { add: (capability: object) => Promise<AsyncIterable<unknown>> } };
            };
            const { queryClient } = (await import(`${app}/lib/queryPersistence.ts`)) as {
                queryClient: { invalidateQueries: () => Promise<void> };
            };
            const lines = await sandboxRpc.capabilities.add({ id: service, kind: `cli`, config: { provider: service } });
            // Its lines end once it is connected.
            for await (const line of lines) {
                void line;
            }
            await queryClient.invalidateQueries();
        },
        { app: `${BASE}/@fs${join(repoRoot(import.meta.url), `_editor/web/src`)}`, service: provider },
    );
    await settle(page);
};

/* A tab or a button by its name or its words, whatever count follows. Some stand only under the pointer: not waited on. */
const press = async (page: Page, name: string): Promise<void> => {
    const words = new RegExp(`^\\s*${name}\\s*\\d*\\s*$`, `u`);
    const pressable = page.locator(`button, [role="tab"], [role="radio"]`);
    await pressable
        .filter({ hasText: words })
        .or(pressable.and(page.getByLabel(words)))
        .first()
        .dispatchEvent(`click`, {}, { timeout: 30_000 })
        .catch((error: unknown) => {
            throw new Error(`not checked: nothing named "${name}" to press`, { cause: error });
        });
};

const argument = (name: string): string | undefined => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const width = Number(argument(`width`) ?? 1440);

const replayAll = async (browser: Browser, origin: string, surfaces: readonly DemoSurface[], shots: string | undefined): Promise<Replayed[]> => {
    const queue = [...surfaces];
    const results: Replayed[] = [];
    const viewport = { width, height: Number(argument(`height`) ?? 900) };
    const work = async (): Promise<void> => {
        const context = await browser.newContext({ viewport, colorScheme: argument(`scheme`) === `dark` ? `dark` : `light` });
        const page = await context.newPage();
        await page.goto(`${origin}${BASE}${DEMO_SURFACES[0]?.path}?mode=full`, { waitUntil: `domcontentloaded`, timeout: 120_000 });
        await page.waitForFunction(() => document.body.innerText.length > 50, undefined, { timeout: 120_000 });
        await page.addStyleTag({ content: `#demo-switcher { display: none !important; }` });
        for (let surface = queue.shift(); surface !== undefined; surface = queue.shift()) {
            try {
                if (surface.connect !== undefined) {
                    await connect(page, surface.connect);
                }
                await page.evaluate((to) => {
                    history.pushState({}, ``, to);
                    dispatchEvent(new PopStateEvent(`popstate`, { state: history.state }));
                }, `${BASE}${surface.path}`);
                await settle(page);
                // An address the demo has no page for sends the reader on, and that other page was counted as this one:
                // five views no demo carries read as clean until 2026-12-23.
                const landed = await page.evaluate(() => location.pathname);
                if (landed !== new URL(`${BASE}${surface.path}`, origin).pathname) {
                    results.push({ surface: surface.name, things: 0, faults: [], error: `not checked: its address opens ${landed}` });
                    continue;
                }
                for (const name of surface.press ?? []) {
                    await press(page, name);
                    await settle(page);
                }
                if (shots !== undefined) {
                    await page.screenshot({ path: join(shots, `${surface.name}-1-page.png`) });
                }
                let replayed = await replayPage(page);
                // A cold server still compiling a page looks as still as one with nothing on it: asked a second time.
                if (replayed.things === 0) {
                    await settle(page);
                    replayed = await replayPage(page);
                }
                if (shots !== undefined) {
                    await page.screenshot({ path: join(shots, `${surface.name}-2-ghost.png`) });
                }
                await restore(page);
                results.push({ surface: surface.name, ...replayed });
            } catch (error) {
                results.push({ surface: surface.name, things: 0, faults: [], error: String(error).split(`\n`)[0] ?? `` });
                if (shots !== undefined) {
                    await page.screenshot({ path: join(shots, `${surface.name}-stopped.png`) });
                }
            }
        }
        await context.close();
    };
    await Promise.all(Array.from({ length: Math.min(WORKERS, surfaces.length) }, work));
    return surfaces.flatMap(({ name }) => results.find(({ surface }) => surface === name) ?? []);
};

const run = async (): Promise<void> => {
    const origin = argument(`origin`);
    if (origin === undefined) {
        throw new Error(`Name a running demo dev server: --origin=http://127.0.0.1:<port> (\`preview demo\`, or \`pnpm -C _site/demo dev\`)`);
    }
    const only = argument(`only`)?.split(`,`);
    const shots = argument(`shots`);
    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
    }
    const browser = await chromium.launch({ channel: `chromium` });
    const results = await replayAll(
        browser,
        origin,
        DEMO_SURFACES.filter(
            ({ name, wide }) => (only === undefined || only.some((part) => name.includes(part))) && (wide !== true || width >= WIDE_PX),
        ),
        shots,
    ).finally(() => browser.close());
    for (const { surface, things, faults, error } of results) {
        console.log(
            `${error === undefined && faults.length === 0 ? `✓` : `✗`} ${surface.padEnd(28)} ${error ?? `${things} things, ${faults.length} off`}`,
        );
        for (const { kind, of, by } of faults.slice(0, 12)) {
            console.log(`    ${kind.padEnd(8)} ${of}  (${by})`);
        }
    }
    const failed = results.filter(({ error, faults }) => error !== undefined || faults.length > 0);
    if (failed.length > 0) {
        console.error(
            `\n${failed.length} of ${results.length} pages come back unlike themselves: ${failed.map(({ surface }) => surface).join(`, `)}`,
        );
        process.exitCode = 1;
    }
};

await run();
