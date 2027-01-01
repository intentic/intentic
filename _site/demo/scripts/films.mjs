// `preview demo --first <page>...`: pages opened for the first time, the way a reader far from their sandbox sees it, and how
// often the screen changed for one press. A picture of a settled page says nothing of how it got there: every first visit
// went through grey rows and half-drawn pages on the way (the owner, 2027-01-01), and each page was right in the end.
//
// One load, its reads answering late (`?reads=far`), and the pages opened in it one after another. What is counted is what
// the eye counts: stretches in which the screen moved, parted by ones in which it stood still. What answers the press at once
// (`data-turn-live`: the rail's plate, an index, a strip of tabs) is not one of them. The frames are read by the browser too.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { pageOf, PicturesError, picturesDir } from "./pictures.mjs";

export const FILMS_USAGE = `preview demo --first <page>...

  How often the screen changes when each page is opened for the first time, and what stood on it between the changes, on one
  sheet. One change is what it should be, two where its first answers take over half a second. More is something that arrives
  by itself: a read outside <Await>, or a page that puts itself together and does not say so (useScreenWait, @intentic/ui).`;

const SIZE = { width: 1440, height: 900 };
const LOAD_MS = 90_000;
// Past the longest a turn holds the screen being left, and what a page does by itself a while after (the board's light, put out
// and lit again); a page still arriving by then is filmed until it has.
const FILM_MS = 3_000;
const START = "contacts";
const ELSEWHERE = "agents";

const filmed = async (page, cdp, path) => {
    const frames = [];
    const onFrame = ({ data, metadata, sessionId }) => {
        frames.push({ at: metadata.timestamp * 1000, data });
        // the browser may be gone by then.
        cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
    };
    cdp.on("Page.screencastFrame", onFrame);
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: SIZE.width, maxHeight: SIZE.height });
    await page.waitForTimeout(150);
    const { pressedAt, live } = await page.evaluate((to) => {
        const boxes = [...document.querySelectorAll("[data-turn-live]")].map((el) => el.getBoundingClientRect().toJSON());
        const now = performance.timeOrigin + performance.now();
        window.filmLanded = window.intenticPage.visit(to);
        return { pressedAt: now, live: boxes };
    }, path);
    await Promise.all([page.waitForTimeout(FILM_MS), page.evaluate(() => window.intenticPage.settled())]);
    const turned = await page.evaluate(() => window.filmTurns.splice(0).length > 0);
    const landed = (await page.evaluate(() => window.filmLanded)).split("?")[0];
    await cdp.send("Page.stopScreencast");
    cdp.off("Page.screencastFrame", onFrame);
    return {
        live,
        turned,
        elsewhere: landed === path.split(/[?#]/u)[0] ? undefined : landed,
        frames: frames.toSorted((a, b) => a.at - b.at).map(({ at, data }) => ({ at: Math.round(at - pressedAt), data })),
    };
};

// In a blank page of the same browser: the changes, and the frames the screen stood on before, between and after them.
const read = ({ frames, live, size }) => {
    // Small enough that the edges of letters are lost: the browser's picture of a screen draws them a little differently.
    const [W, H] = [240, Math.round((240 * size.height) / size.width)];
    const scale = W / size.width;
    // A pixel has changed past this, of 255; a frame has where this share of it has; the screen stood still for this long.
    const [SEEN, SHARE, STILL_MS] = [7, 0.004, 160];
    const canvas = new OffscreenCanvas(W, H);
    const c = canvas.getContext("2d", { willReadFrequently: true });
    c.imageSmoothingQuality = "high";
    const pixelsOf = async ({ data }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
        c.drawImage(image, 0, 0, W, H);
        c.fillStyle = "black";
        live.forEach(({ x, y, width, height }) => c.fillRect(x * scale - 2, y * scale - 2, width * scale + 4, height * scale + 4));
        return c.getImageData(0, 0, W, H).data;
    };
    const share = (a, b) => {
        let changed = 0;
        for (let at = 0; at < a.length; at += 4) {
            changed += Math.abs(a[at] - b[at]) + Math.abs(a[at + 1] - b[at + 1]) + Math.abs(a[at + 2] - b[at + 2]) > SEEN * 3 ? 1 : 0;
        }
        return changed / (W * H);
    };
    return (async () => {
        const changes = [];
        const stood = [frames[0]?.data];
        let before = frames[0] === undefined ? undefined : await pixelsOf(frames[0]);
        for (const frame of frames.slice(1)) {
            const now = await pixelsOf(frame);
            if (frame.at > 0 && share(before, now) > SHARE) {
                const last = changes.at(-1);
                if (last !== undefined && frame.at - last.to < STILL_MS) {
                    last.to = frame.at;
                } else {
                    changes.push({ from: frame.at, to: frame.at });
                }
                // Against the last frame that differed, not the one before it: a slow fade is in no single step.
                before = now;
            }
            stood[changes.length] = frame.data;
        }
        return { changes, stood };
    })();
};

const sheet = async (desk, file, rows) => {
    await desk.setContent(
        `<style>body{margin:8px;font:12px monospace;display:grid;gap:10px;width:max-content}section{display:flex;gap:6px}figure{margin:0}img{width:460px;display:block}</style>${rows
            .map(
                ({ label, changes, stood }) =>
                    `<section>${stood.map((data, index) => `<figure>${index === 0 ? label : `${String(changes[index - 1].from)} ms`}<img src="data:image/jpeg;base64,${data}"></figure>`).join("")}</section>`,
            )
            .join("")}`,
    );
    await desk.screenshot({ path: file, fullPage: true });
};

/** Films "args"' pages in the demo at "base()", prints how often each changed, and answers the exit code. */
export const films = async (args, { owner, base, say }) => {
    const pages = args.filter((arg) => arg !== "--first").map(pageOf);
    if (pages.length === 0 || args.some((arg) => arg.startsWith("--") && arg !== "--first")) {
        throw new PicturesError("--first takes pages and nothing else");
    }
    // They are all opened in one load, and a state is what a load starts from.
    const stated = pages.find(({ states }) => states !== "run=at-once");
    if (stated !== undefined) {
        throw new PicturesError(`--first opens every page in one load of the demo as it is: not "${stated.label}"`);
    }
    const start = pageOf(pages[0].label.startsWith(START) ? ELSEWHERE : START);
    const at = await base();
    const dir = picturesDir(owner);
    mkdirSync(dir, { recursive: true });
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({ viewport: SIZE, reducedMotion: "no-preference" });
        const page = await context.newPage();
        await page.addInitScript(() => {
            window.filmTurns = [];
            const turned = document.startViewTransition.bind(document);
            document.startViewTransition = (change) => {
                window.filmTurns.push(change);
                return turned(change);
            };
            // A page takes its turn on a stage (motion/stage.ts), which keeps the one being left on it.
            new MutationObserver(() => document.querySelector("[data-stage-left]") !== null && window.filmTurns.push("stage")).observe(document, {
                subtree: true,
                attributes: true,
                attributeFilter: ["data-stage-left"],
            });
        });
        await page.goto(`${at.replace(/\/$/u, "")}${start.path}?reads=far&run=at-once`, { timeout: LOAD_MS });
        await page.waitForFunction(() => window.intenticPage !== undefined, undefined, { timeout: LOAD_MS });
        await page.evaluate(() => window.intenticPage.settled());
        const cdp = await context.newCDPSession(page);
        const desk = await browser.newPage();
        const rows = [];
        for (const { label, path } of pages) {
            const film = await filmed(page, cdp, path);
            rows.push({
                label,
                turned: film.turned,
                elsewhere: film.elsewhere,
                ...(await desk.evaluate(read, { frames: film.frames, live: film.live, size: SIZE })),
            });
        }
        const file = join(dir, "first-visits.png");
        await sheet(desk, file, rows);
        say(file);
        for (const { label, changes, turned, elsewhere } of rows) {
            const when = changes.length === 0 ? "" : `  at ${changes.map(({ from }) => String(from)).join(", ")} ms`;
            // Of what still turns the whole window (motion/turn.ts), screens are put up at once for a while on a machine slow at it.
            const slow = turned ? "" : "  (not turned: this machine was too slow just now; film it again)";
            const note = elsewhere === undefined ? slow : `  (went elsewhere: it opened ${elsewhere})`;
            say(`${String(changes.length)} change${changes.length === 1 ? "" : "s"}  ${label}${when}${note}`);
        }
        return 0;
    } finally {
        await browser.close();
    }
};
