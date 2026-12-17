/* Glyph alignment: every glyph beside words measured against the words' capitals, and words of one size on one row against each other. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { insidePath, page as pages, type PageLink } from "@intentic/sandbox-contract/app-routes";
import { chromium, type Page } from "@playwright/test";
import { DEMO_SANDBOX } from "../fixtures/demo-pages.ts";

// WHAT THE EYE CATCHES AND A TEMPLATE CHECK CANNOT. Whether a glyph sits level with its words is decided by layout:
// the box a row centres, the line a glyph is set on, the rounding the browser does to a font's ascent and descent. A
// view can be written by the rules and still render two pixels off, so this one reads the rendered page:
//   1. GLYPH: each `.ui-icon` beside words has its middle on the middle of their capitals (baseline less half the cap
//      height, read from the font the words are set in). A glyph heading a block of several lines (a row's icon beside
//      its title and description) is centred on the block by design and is not measured.
//   2. ROW: words of one size and leading that stand side by side on one line of a flex row share a baseline. This is
//      the "Next" beside its pills, standing 2px lower than the words in them (2026-12-17).
// The rule that places a glyph is `.ui-icon` in _editor/ui/src/styles/utilities.css ("GLYPHS BESIDE WORDS"); the
// template half is `_tools/checks/mark-alignment.mjs`.
//
//   node --experimental-strip-types alignment/glyphs.mts --origin=http://127.0.0.1:<port>   # a running demo (`preview demo`, or `pnpm -C _site/demo dev`)
//   … --only=kit                     surfaces whose name holds this
//   … --path=/s/demo/agents          one page of the demo instead (its address under /demo): the screen you just built
//   … --sizes=compact,large          the text-size rungs to measure at (useTextSize.ts), compact by default
//   … --json                         every finding as data
//   … --write-baseline               accept what is found now as the standing debt (alignment/standing.json)
// A finding in the baseline is reported and does not fail; a new one fails, and one the baseline holds that is no
// longer found is reported, so the file can be cut down. It never builds or starts the demo itself.

const BASE = "/demo";
const VIEWPORT = { width: 1440, height: 900 };
// Half a pixel is the browser's rounding; a pixel and more is what the owner sees. Measured from the glyph's box, not
// its ink: a glyph drawn off the middle of its own 24-unit square is a matter for the drawing (src/icons), not a view.
const TOLERANCE_PX = 1;
// An SVG larger than this on either side is a drawing, not a glyph (skeletons/fidelity.mts keeps the same line).
const DRAWING_SIDE = 64;
const SETTLE_MS = 2_000;
const BASELINE = join(import.meta.dirname, `standing.json`);

interface Surface {
    readonly name: string;
    readonly path: string;
    readonly waitFor: string;
}

const inDemo = (link: PageLink): string => insidePath(DEMO_SANDBOX, link);

// The kit first: it draws every shared component in every state, so a component that sets its glyph wrong is found
// there once rather than at each of its call sites. Then the screens people spend their day on.
const SURFACES: readonly Surface[] = [
    { name: `kit`, path: `/kit`, waitFor: `text=Design kit` },
    { name: `board`, path: inDemo(pages.agents()), waitFor: `text=Add Stripe checkout` },
    { name: `chat`, path: inDemo(pages.agent(`cnv_checkout_stripe`)), waitFor: `textarea[name="draft"]` },
    { name: `workspace`, path: inDemo(pages.workspace()), waitFor: `text=README.md` },
];

interface Finding {
    readonly kind: `glyph` | `row`;
    /** Where it is, as a person would look for it: the words, and the classes of the element that holds them. */
    readonly where: string;
    /** Signed distance in px: positive is lower. A glyph against the capitals' middle; a row's second words against its first. */
    readonly off: number;
}

/* Every measurement in one evaluation, so each sees one layout. Self-contained: it is serialised into the page. */
const measure = (page: Page, tolerancePx: number, drawingPx: number): Promise<Finding[]> =>
    page.evaluate(
        ({ tolerance, drawingSide }) => {
            const findings: { kind: `glyph` | `row`; where: string; off: number }[] = [];
            const canvas = document.createElement(`canvas`).getContext(`2d`);
            if (canvas === null) {
                return findings;
            }
            // The words' metrics as the browser lays them out: the ascent at their own size (rounded there as layout
            // rounds it, which is where the baseline lands), and the cap height from the face at a size where rounding
            // is lost in the noise.
            const faces = new Map<string, { ascent: number; cap: number }>();
            const faceOf = (el: Element): { ascent: number; cap: number } => {
                const style = getComputedStyle(el);
                const key = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                let face = faces.get(key);
                if (face === undefined) {
                    canvas.font = key;
                    const ascent = canvas.measureText(`H`).fontBoundingBoxAscent;
                    canvas.font = `${style.fontStyle} ${style.fontWeight} 1000px ${style.fontFamily}`;
                    const cap = (canvas.measureText(`H`).actualBoundingBoxAscent / 1000) * Number.parseFloat(style.fontSize);
                    face = { ascent, cap };
                    faces.set(key, face);
                }
                return face;
            };
            const shown = (el: Element): boolean =>
                el.closest(`.invisible, [hidden], [inert], .sr-only`) === null && getComputedStyle(el).visibility !== `hidden`;
            const linesOf = (node: Text): DOMRect[] => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
            };
            // A box taken out of the flow (a count pinned to a tile's corner, a badge over an avatar) shares no line
            // with what it floats over.
            const floats = (el: Element, scope: Node): boolean => {
                for (let at: Element | null = el; at !== null && at !== scope; at = at.parentElement) {
                    const position = getComputedStyle(at).position;
                    if (position === `absolute` || position === `fixed`) {
                        return true;
                    }
                }
                return false;
            };
            const wordsIn = (scope: Node): Text[] => {
                const found: Text[] = [];
                const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                    const holder = node.parentElement;
                    if (node.textContent?.trim() && holder !== null && holder.closest(`svg`) === null && shown(holder) && !floats(holder, scope)) {
                        // SAFETY: the walker is filtered to SHOW_TEXT, so every node it yields is a Text.
                        found.push(node as Text);
                    }
                }
                return found;
            };
            const name = (el: Element, words: string): string => {
                const classes = [...el.classList].slice(0, 5).join(`.`);
                return `${el.tagName.toLowerCase()}${classes === `` ? `` : `.${classes}`} “${words.replace(/\s+/g, ` `).trim().slice(0, 40)}”`;
            };
            const capMiddle = (line: DOMRect, holder: Element): number => {
                const face = faceOf(holder);
                return line.top + face.ascent - face.cap / 2;
            };
            const round = (value: number): number => Math.round(value * 100) / 100;

            // 1. GLYPH. The words a glyph labels are the nearest ones on its line, within a gap's reach, in one scope: the
            // glyph's holder or one of the two boxes above it, the first that has any. Two lines of words beside one
            // glyph mean it heads them both, and is centred on them by design: `block`.
            const wordsBeside = (box: DOMRect, scope: Element): { nearest?: { line: DOMRect; node: Text; gap: number }; block: boolean } => {
                let nearest: { line: DOMRect; node: Text; gap: number } | undefined;
                const tops: number[] = [];
                for (const node of wordsIn(scope)) {
                    for (const line of linesOf(node).filter((each) => each.bottom > box.top && each.top < box.bottom)) {
                        const gap = line.left >= box.right ? line.left - box.right : box.left >= line.right ? box.left - line.right : 0;
                        if (gap <= 24) {
                            tops.push(line.top);
                            nearest = nearest === undefined || gap < nearest.gap ? { line, node, gap } : nearest;
                        }
                    }
                }
                return { nearest, block: tops.some((top) => tops.some((other) => Math.abs(top - other) > box.height / 2)) };
            };
            for (const glyph of document.querySelectorAll(`svg.ui-icon, .ui-icon > svg`)) {
                const box = glyph.getBoundingClientRect();
                if (box.width === 0 || box.width > drawingSide || box.height > drawingSide || !shown(glyph) || glyph.closest(`.ui-press-spinner`) || floats(glyph, document.body)) {
                    continue;
                }
                // A glyph that is a control's whole face (an icon button, an info mark that opens a card) labels no words:
                // it is centred on its own box, and the title beside that box is not its words.
                const control = glyph.closest(`button, a, [role="button"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])`);
                if (control !== null && wordsIn(control).length === 0) {
                    continue;
                }
                let beside: ReturnType<typeof wordsBeside> = { block: false };
                let scope: Element | null = glyph.closest(`.ui-icon`)?.parentElement ?? null;
                for (let depth = 0; scope !== null && depth < 3 && beside.nearest === undefined; depth++, scope = scope.parentElement) {
                    beside = wordsBeside(box, scope);
                }
                const holder = beside.nearest?.node.parentElement;
                if (beside.nearest === undefined || beside.block || holder == null) {
                    continue;
                }
                const off = round(box.top + box.height / 2 - capMiddle(beside.nearest.line, holder));
                if (Math.abs(off) > tolerance) {
                    findings.push({ kind: `glyph`, where: name(glyph.closest(`.ui-icon`)?.parentElement ?? glyph, beside.nearest.node.textContent ?? ``), off });
                }
            }

            // 2. ROW. Each item of a row brings its first words, when they fit on one line; words of one face, size and
            // leading that share the row's line share a baseline, and so the same line top.
            for (const row of document.querySelectorAll(`*`)) {
                const style = getComputedStyle(row);
                if (!style.display.endsWith(`flex`) || !style.flexDirection.startsWith(`row`) || !shown(row)) {
                    continue;
                }
                const items: { line: DOMRect; key: string; words: string }[] = [];
                for (const item of row.childNodes) {
                    // SAFETY: a node whose nodeType is TEXT_NODE is a Text.
                    const first = item.nodeType === Node.TEXT_NODE ? (item.textContent?.trim() ? (item as Text) : undefined) : wordsIn(item)[0];
                    const holder = first?.parentElement;
                    if (first === undefined || holder == null) {
                        continue;
                    }
                    const lines = linesOf(first);
                    if (lines.length !== 1 || lines[0] === undefined) {
                        continue;
                    }
                    const face = getComputedStyle(holder);
                    items.push({ line: lines[0], key: `${face.fontFamily}|${face.fontSize}|${face.lineHeight}`, words: first.textContent ?? `` });
                }
                items.forEach((one, at) => {
                    for (const other of items.slice(at + 1)) {
                        if (other.key !== one.key || other.line.bottom <= one.line.top || other.line.top >= one.line.bottom) {
                            continue;
                        }
                        const off = round(other.line.top - one.line.top);
                        if (Math.abs(off) > tolerance) {
                            findings.push({ kind: `row`, where: `${name(row, one.words)} beside “${other.words.trim().slice(0, 40)}”`, off });
                        }
                    }
                });
            }
            return findings;
        },
        { tolerance: tolerancePx, drawingSide: drawingPx },
    );

const argument = (flag: string): string | undefined =>
    process.argv.find((arg) => arg.startsWith(`--${flag}=`))?.slice(flag.length + 3);
const origin = argument(`origin`)?.replace(/\/$/u, ``);
if (origin === undefined) {
    console.error(`alignment: --origin=<a running demo> is required (\`preview demo\`, or \`pnpm -C _site/demo dev\`)`);
    process.exit(2);
}
const only = argument(`only`);
const path = argument(`path`);
const surfaces: readonly Surface[] =
    path === undefined ? SURFACES.filter((each) => only === undefined || each.name.includes(only)) : [{ name: path, path, waitFor: `body` }];
const sizes = (argument(`sizes`) ?? `compact`).split(`,`);
const json = process.argv.includes(`--json`);
const writeBaseline = process.argv.includes(`--write-baseline`);

// One line per finding, stable across runs: what a baseline entry is matched by. The distance is left out, so a pixel
// more or less on an accepted finding is still that finding.
const keyOf = (surface: string, size: string, finding: Finding): string => `${surface} @${size} ${finding.kind}: ${finding.where}`;

const browser = await chromium.launch();
const found = new Map<string, Finding>();
try {
    for (const size of sizes) {
        const context = await browser.newContext({ viewport: VIEWPORT });
        // The demo's text size is a stored preference, read once as the page loads.
        await context.addInitScript((rung) => localStorage.setItem(`ui-text-size`, rung), size);
        const page = await context.newPage();
        for (const surface of surfaces) {
            await page.goto(`${origin}${BASE}${surface.path}`, { waitUntil: `load` });
            await page.waitForSelector(surface.waitFor, { timeout: 30_000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(SETTLE_MS);
            for (const finding of await measure(page, TOLERANCE_PX, DRAWING_SIDE)) {
                found.set(keyOf(surface.name, size, finding), finding);
            }
        }
        await context.close();
    }
} finally {
    await browser.close();
}

if (writeBaseline) {
    writeFileSync(BASELINE, `${JSON.stringify([...found.keys()].sort(), null, 4)}\n`);
    console.log(`alignment: ${found.size} finding(s) written to alignment/standing.json`);
    process.exit(0);
}

// SAFETY: the baseline is this script's own output (--write-baseline): a sorted array of keys.
const accepted = new Set<string>(JSON.parse(readFileSync(BASELINE, `utf8`)) as string[]);
const fresh = [...found].filter(([key]) => !accepted.has(key));
const standing = [...found].filter(([key]) => accepted.has(key));
// Only what this run measured can be gone: a surface or a size left out says nothing about its entries.
const measured = surfaces.flatMap((surface) => sizes.map((size) => `${surface.name} @${size} `));
const gone = [...accepted].filter((key) => !found.has(key) && measured.some((prefix) => key.startsWith(prefix)));

if (json) {
    console.log(JSON.stringify({ fresh: Object.fromEntries(fresh), standing: Object.fromEntries(standing), gone }, null, 2));
    process.exit(fresh.length > 0 ? 1 : 0);
}
const say = ([key, finding]: [string, Finding]): string => `${key}  ${finding.off > 0 ? `+` : ``}${finding.off}px`;
if (standing.length > 0) {
    console.log(`Standing (alignment/standing.json):\n${standing.map(say).join(`\n`)}\n`);
}
if (gone.length > 0) {
    console.log(`No longer found, cut from alignment/standing.json:\n${gone.join(`\n`)}\n`);
}
if (fresh.length > 0) {
    console.error(`New:\n${fresh.map(say).join(`\n`)}\n`);
    console.error(
        `${fresh.length} new misalignment(s) over ${TOLERANCE_PX}px. A glyph beside words goes in a baseline row (\`flex items-baseline\`) or on the words' own line; ` +
            `words beside a control share its type and leading. The rule is \`.ui-icon\` in _editor/ui/src/styles/utilities.css ("GLYPHS BESIDE WORDS").`,
    );
    process.exit(1);
}
console.log(`alignment: ${found.size} finding(s) over ${TOLERANCE_PX}px on ${surfaces.length} surface(s) at ${sizes.join(`, `)}, none new`);
