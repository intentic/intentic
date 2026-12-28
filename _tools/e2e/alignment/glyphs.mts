/* Glyph alignment: every small graphic beside words measured against the words' capitals, on every screen of the demo. */
import { spawn } from "node:child_process";
import { page as pages } from "@intentic/sandbox-contract/app-routes";
import { repoRoot } from "@intentic/constants/node";
import { chromium, type Browser, type Page } from "@playwright/test";
import { DEMO_SCREENS, demoPage, requestsOut, settled, visitDemo } from "../fixtures/demo-pages.ts";

// THE NIGHTLY'S, NOT A TURN'S (.github/workflows/nightly.yml, `alignment`). Nobody runs this while building a screen and
// nothing waits on it: a centred row is level with its words by construction (utilities.css, "GLYPHS BESIDE WORDS"), so
// what is left to find is the odd mark placed by hand, and a morning later is soon enough for that. Two things are read
// off the rendered page, since whether a glyph sits level is decided by layout and no template check can see it:
//   1. GLYPH: a small svg or image beside words has its middle on the middle of their capitals, or, beside a block (a
//      title over its sentence), on the middle of the block. Each `aria-pressed` control is measured pressed as well: a chip whose
//      mark moved only while it was lit is why (2026-12-22).
//   2. ROW: words of one face, size and leading that stand side by side in a flex row share a baseline.
//
//   pnpm -C _tools/e2e e2e:alignment                       # starts a demo of its own, about a minute once it answers
//   … --origin=http://127.0.0.1:<port>                     # a demo already running, started with INTENTIC_DEV_UNBUNDLED=1
//   … --path=s/demo/agents                                 # one screen, its address under /demo/
//   … --sizes=compact,large                                # the text sizes to measure at (useTextSize.ts)

const BASE = `/demo/`;
const OWN_PORT = 47239;
// A cold start bundles monaco, mermaid and shiki first (READY_MS in _site/demo/scripts/dev.mjs).
const START_SECONDS = 360;
// Wide enough that no column folds away at the larger text size.
const VIEWPORT = { width: 1800, height: 1100 };
// The faces leave at most 0.9px between a centred glyph and its capitals, at any size: that is the browser's rounding. A
// pixel and more is a mark somebody placed.
const TOLERANCE_PX = 1;
// Windows of the app walking the screens at once, per text size.
const WALKERS = 2;
// Toggles pressed on one screen: enough for one of each kind, since the rows of a list repeat the same one.
const PRESSES = 8;

// The Changes panel once an agent's work has landed in it: the one screen whose chips name an agent. Read in the quiet
// recording, since the full one's tree is in conflict, which puts those chips away.
const LANDED = demoPage(pages.workspace(undefined, { query: { panel: `changes` } }));
// Every other screen, in the recording with every agent, extension and state in it (_site/demo/src/mode.ts).
const SCREENS: readonly string[] = [
    `kit`,
    ...DEMO_SCREENS,
    demoPage(pages.agent(`cnv_checkout_stripe`)),
    demoPage(pages.messages()),
    demoPage(pages.browsers()),
];

interface Finding {
    readonly where: string;
    /** Signed distance in px, positive lower: a glyph from its words' capitals, a row's later words from its first. */
    readonly off: number;
}

/** What was off on a screen, and how many graphics were held against words there: a screen with none measured nothing. */
interface Reading {
    readonly measured: number;
    readonly findings: readonly Finding[];
}

/* What the measurements share, installed once per page. Self-contained: it is serialised into the page. */
const installProbe = (): void => {
    const middles = new Map<string, number>();
    const canvas = document.createElement(`canvas`).getContext(`2d`);
    const probe = {
        // Where layout puts the letters: how far down its line box a face's capitals have their middle, from the ascent and
        // descent as the browser rounds them and the face's cap height. A share of the box, so a zoomed graph reads true.
        capMiddle(line: DOMRect, holder: Element): number {
            const style = getComputedStyle(holder);
            const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            let share = middles.get(font);
            if (share === undefined && canvas !== null) {
                const ruler = document.createElement(`span`);
                ruler.style.cssText = `position:fixed;visibility:hidden;width:0;height:1cap`;
                ruler.style.font = font;
                document.body.append(ruler);
                canvas.font = font;
                const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = canvas.measureText(`H`);
                share = (ascent - ruler.getBoundingClientRect().height / 2) / (ascent + descent);
                ruler.remove();
                middles.set(font, share);
            }
            return line.top + line.height * (share ?? 0.5);
        },
        shown: (el: Element): boolean =>
            el.closest(`.invisible, [hidden], [inert], .sr-only, .skeleton-snapshot`) === null && getComputedStyle(el).visibility !== `hidden`,
        positioned: (el: Element | null): boolean => el !== null && [`absolute`, `fixed`].includes(getComputedStyle(el).position),
        // The words in a box, line by line, leaving out what floats over it (a count pinned to a corner).
        linesIn(scope: Element): { line: DOMRect; holder: Element; words: string }[] {
            const found: { line: DOMRect; holder: Element; words: string }[] = [];
            const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                const holder = node.parentElement;
                if (holder === null || !node.textContent?.trim() || holder.closest(`svg`) !== null || !probe.shown(holder)) {
                    continue;
                }
                let at: Element | null = holder;
                while (at !== null && at !== scope && !probe.positioned(at)) {
                    at = at.parentElement;
                }
                if (at !== null && at !== scope) {
                    continue;
                }
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const line of range.getClientRects()) {
                    if (line.width > 0 && line.height > 0) {
                        found.push({ line, holder, words: node.textContent.replace(/\s+/g, ` `).trim() });
                    }
                }
            }
            return found;
        },
        name: (el: Element, words: string): string =>
            `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 6).join(`.`)} “${words.slice(0, 32)}”`,
    };
    Object.assign(globalThis, { alignmentProbe: probe });
};
type Probe = {
    capMiddle: (line: DOMRect, holder: Element) => number;
    shown: (el: Element) => boolean;
    positioned: (el: Element | null) => boolean;
    linesIn: (scope: Element) => { line: DOMRect; holder: Element; words: string }[];
    name: (el: Element, words: string) => string;
};

/* 1. GLYPH, inside `within` (the whole page, or the one control just pressed). */
const glyphsOff = (page: Page, within = `body`): Promise<Reading> =>
    page.evaluate(
        ({ tolerance, within: selector }) => {
            // SAFETY: installProbe puts it there before any screen is measured.
            const probe = (globalThis as unknown as { alignmentProbe: Probe }).alignmentProbe;
            const CONTROL = `button, a, [role="button"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])`;
            const REACH = 24;
            const GLYPH = { least: 5, most: 40 };
            const gapTo = (box: DOMRect, line: DOMRect): number => Math.max(line.left - box.right, box.left - line.right, 0);
            const findings: { where: string; off: number }[] = [];
            let measured = 0;
            for (const glyph of document.querySelectorAll(`${selector} svg, ${selector} img`)) {
                const box = glyph.getBoundingClientRect();
                const outer = glyph.closest(`.ui-icon`) ?? glyph;
                const sized = Math.min(box.width, box.height) >= GLYPH.least && Math.max(box.width, box.height) <= GLYPH.most;
                // Inside another drawing, a badge pinned over something, or a control's whole face: it labels no words.
                const control = glyph.closest(CONTROL);
                const apart =
                    glyph.parentElement?.closest(`svg`) != null ||
                    probe.positioned(outer) ||
                    probe.positioned(outer.parentElement) ||
                    (control !== null && probe.linesIn(control).length === 0);
                if (!sized || apart || !probe.shown(glyph)) {
                    continue;
                }
                const beside = (line: DOMRect): boolean => line.bottom > box.top && line.top < box.bottom && gapTo(box, line) <= REACH;
                // The words it labels: the nearest on its line, in the first box up from it that has any. A box laid over the
                // page ends the climb, for what lies under it is not its row.
                let scope = outer.parentElement;
                let near: ReturnType<Probe[`linesIn`]> = [];
                for (let up = 0; scope !== null && up < 4 && near.length === 0; up++) {
                    near = probe.linesIn(scope).filter(({ line }) => beside(line));
                    if (near.length === 0) {
                        scope = probe.positioned(scope) ? null : scope.parentElement;
                    }
                }
                const nearest = near.toSorted((one, other) => gapTo(box, one.line) - gapTo(box, other.line))[0];
                if (nearest === undefined || scope === null) {
                    continue;
                }
                measured++;
                const middle = box.top + box.height / 2;
                const off = middle - probe.capMiddle(nearest.line, nearest.holder);
                // Beside a block (a title over its sentence), the middle of the block is level too: the words' own item there.
                let item: Element = nearest.holder;
                while (item !== scope && item.parentElement !== null && item.parentElement !== scope) {
                    item = item.parentElement;
                }
                const block = item.getBoundingClientRect();
                const fromBlock = block.height > nearest.line.height * 1.5 ? middle - (block.top + block.height / 2) : off;
                const least = Math.abs(fromBlock) < Math.abs(off) ? fromBlock : off;
                if (Math.abs(least) > tolerance) {
                    findings.push({ where: probe.name(outer.parentElement ?? outer, nearest.words), off: Math.round(least * 100) / 100 });
                }
            }
            return { measured, findings };
        },
        { tolerance: TOLERANCE_PX, within },
    );

/* 2. ROW: each item of a flex row brings its first words, when they fit on one line. */
const rowsOff = (page: Page): Promise<Finding[]> =>
    page.evaluate((tolerance) => {
        // SAFETY: as above.
        const probe = (globalThis as unknown as { alignmentProbe: Probe }).alignmentProbe;
        const findings: { where: string; off: number }[] = [];
        for (const row of document.querySelectorAll(`body *`)) {
            const style = getComputedStyle(row);
            if (!style.display.endsWith(`flex`) || !style.flexDirection.startsWith(`row`) || !probe.shown(row)) {
                continue;
            }
            const firsts = [...row.children].flatMap((item) => {
                const lines = probe.positioned(item) ? [] : probe.linesIn(item);
                const first = lines[0];
                if (first === undefined || lines.some(({ holder, line }) => holder === first.holder && line.top !== first.line.top)) {
                    return [];
                }
                const face = getComputedStyle(first.holder);
                return [{ ...first, key: `${face.fontFamily}|${face.fontSize}|${face.lineHeight}` }];
            });
            for (const [at, one] of firsts.entries()) {
                const other = firsts
                    .slice(at + 1)
                    .find((later) => later.key === one.key && later.line.bottom > one.line.top && later.line.top < one.line.bottom);
                const off = other === undefined ? 0 : other.line.top - one.line.top;
                if (other !== undefined && Math.abs(off) > tolerance) {
                    findings.push({ where: `${probe.name(row, one.words)} beside “${other.words.slice(0, 32)}”`, off: Math.round(off * 100) / 100 });
                }
            }
        }
        return findings;
    }, TOLERANCE_PX);

/* Each kind of toggle on the screen, pressed, measured and let go. */
const pressedOff = async (page: Page): Promise<Finding[]> => {
    const marks = await page.evaluate((most) => {
        const kinds = new Set<string>();
        return [...document.querySelectorAll(`button[aria-pressed="false"]:not(:disabled)`)].flatMap((toggle, at) => {
            const kind = toggle.className;
            if (kinds.has(kind) || kinds.size >= most || toggle.querySelector(`svg, img`) === null || toggle.getBoundingClientRect().width === 0) {
                return [];
            }
            kinds.add(kind);
            toggle.setAttribute(`data-alignment-press`, String(at));
            return [String(at)];
        });
    }, PRESSES);
    const findings: Finding[] = [];
    for (const mark of marks) {
        const selector = `[data-alignment-press="${mark}"]`;
        const press = (): Promise<void> => page.evaluate((target) => document.querySelector<HTMLElement>(target)?.click(), selector);
        await press();
        await page.waitForTimeout(200);
        findings.push(...(await glyphsOff(page, selector)).findings.map((finding) => ({ ...finding, where: `pressed ${finding.where}` })));
        await press();
    }
    return findings;
};

/* An agent's work lands in the tree, by the demo's own daemon: its modules are the page's, on a dev server. */
const landWork = async (page: Page): Promise<void> => {
    await page.evaluate(
        (path) => import(path).then((cards: { land: (id: string) => unknown }) => cards.land(`cnv_soft_deletes`)),
        `${BASE}src/daemon/board/cards.ts`,
    );
    await page.waitForSelector(`button.ui-chip[aria-pressed] svg`);
};

const measure = async (page: Page, out: () => number, screen: string): Promise<Reading> => {
    await visitDemo(page, BASE, screen);
    await settled(page, out);
    if (screen === LANDED) {
        await landWork(page);
        await settled(page, out);
    }
    const { measured, findings } = await glyphsOff(page);
    return { measured, findings: [...findings, ...(await rowsOff(page)), ...(await pressedOff(page))] };
};

const argument = (flag: string): string | undefined => process.argv.find((arg) => arg.startsWith(`--${flag}=`))?.slice(flag.length + 3);

/* A demo of its own, answering before it is handed over; `stop` ends it and everything it started. */
const ownDemo = async (): Promise<{ origin: string; stop: () => void }> => {
    const origin = `http://127.0.0.1:${OWN_PORT}`;
    const server = spawn(`corepack`, [`pnpm`, `-C`, `_site/demo`, `dev`, `--port`, String(OWN_PORT), `--strictPort`], {
        cwd: repoRoot(import.meta.url),
        // Module by module: `landWork` asks for one of the page's own modules, and a bundle has none to give.
        env: { ...process.env, INTENTIC_PREVIEW_DIRECT: `1`, INTENTIC_DEV_UNBUNDLED: `1` },
        stdio: `ignore`,
        detached: true,
    });
    const stop = (): void => {
        if (server.pid !== undefined) {
            process.kill(-server.pid);
        }
    };
    for (let second = 0; second < START_SECONDS; second++) {
        const up = await fetch(`${origin}${BASE}`).then(
            (answer) => answer.ok,
            () => false,
        );
        if (up) {
            return { origin, stop };
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    stop();
    throw new Error(`the demo did not answer on ${origin} within ${START_SECONDS} seconds`);
};

interface Tally {
    measured: number;
    readonly found: Map<string, number>;
}

/** One window's part: the screens it takes off a queue it may share, at one text size, in one recording. */
interface Walk {
    readonly size: string;
    readonly mode: `full` | `minimal`;
    readonly screens: string[];
}

/** Opens the board and waits until it has words on it; the shell before it has next to none. */
const boot = async (page: Page, origin: string, mode: Walk[`mode`]): Promise<void> => {
    const timeout = START_SECONDS * 1_000;
    await page.goto(`${origin}${BASE}${demoPage(pages.agents())}?mode=${mode}`, { waitUntil: `load`, timeout });
    await page.waitForFunction(() => document.body.innerText.length > 250, undefined, { timeout });
};

/* One window alone, before the walks: a demo that answers has compiled nothing yet, and every window opened on it cold
   asks for the whole editor at once. On a busy runner six of them were still waiting after two minutes (2026-12-22). */
const warmed = async (browser: Browser, origin: string): Promise<void> => {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await boot(page, origin, `full`);
    await page.close();
};

const walk = async (browser: Browser, origin: string, { size, mode, screens }: Walk, tally: Tally): Promise<void> => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    // The demo's text size is a stored preference, read once as the page loads.
    await context.addInitScript((rung) => localStorage.setItem(`ui-text-size`, rung), size);
    const page = await context.newPage();
    const out = requestsOut(page);
    await boot(page, origin, mode);
    await page.evaluate(installProbe);
    for (let screen = screens.shift(); screen !== undefined; screen = screens.shift()) {
        const { measured, findings } = await measure(page, out, screen);
        tally.measured += measured;
        for (const { where, off } of findings) {
            tally.found.set(`${screen} @${size}  ${where}`, off);
        }
    }
    await context.close();
};

const given = argument(`origin`)?.replace(/\/$/u, ``);
const demo = given === undefined ? await ownDemo() : { origin: given, stop: () => undefined };
const path = argument(`path`);
const asked = [...SCREENS, LANDED].filter((screen) => path === undefined || screen === path);
const sizes = (argument(`sizes`) ?? `compact,large`).split(`,`);
const tally: Tally = { measured: 0, found: new Map() };
// The whole browser: Playwright's default, the headless shell, ends a page that asks for on-device speech recognition, as the
// editor does when the microphone is pressed ("No binder found", 2026-12-23).
const browser = await chromium.launch({ channel: `chromium` });
try {
    const walks = sizes.flatMap((size): Walk[] => {
        const screens = path === undefined || asked.length > 0 ? asked.filter((screen) => screen !== LANDED) : [path];
        const landed: Walk[] = asked.includes(LANDED) ? [{ size, mode: `minimal`, screens: [LANDED] }] : [];
        return [...Array.from({ length: Math.min(WALKERS, screens.length) }, (): Walk => ({ size, mode: `full`, screens })), ...landed];
    });
    await warmed(browser, demo.origin);
    await Promise.all(walks.map((each) => walk(browser, demo.origin, each, tally)));
} finally {
    await browser.close();
    demo.stop();
}

for (const [where, off] of [...tally.found].toSorted()) {
    console.error(`${off > 0 ? `+` : ``}${off}px  ${where}`);
}
if (tally.measured === 0) {
    throw new Error(`no graphic was found beside any words: the demo did not draw its screens`);
}
if (tally.found.size > 0) {
    console.error(
        `\n${tally.found.size} graphic(s) or words more than ${TOLERANCE_PX}px off their line (+ is low). A glyph beside words goes straight into a \`flex items-center\` row with no offset of its own: ` +
            `_editor/ui/src/styles/utilities.css, "GLYPHS BESIDE WORDS".`,
    );
    process.exit(1);
}
console.log(`alignment: ${tally.measured} graphics level with their words, on ${Math.max(asked.length, 1)} screen(s) at ${sizes.join(`, `)}`);
