import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserViewServerMessage } from "@intentic/sandbox-contract/browser-wire";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import type { BrowserContext, Page } from "playwright";
import { answerView } from "../cast/browser-view.js";
import { startLiveView, type LiveView } from "../cast/live-view.js";
import { createPointer, inspectAt, type Pointer } from "./element-inspect.js";

// Point mode's half in the daemon, against a real Chromium page served on localhost: the socket's own handler
// (answerView) over a live view on the frames path, which needs no display. What it pins is what no unit can: that a
// point of the picture lands on the element drawn there, that the selector the page builds matches that element alone,
// that the accessibility tree's role and name come through, that a frame's element is placed in the page's viewport,
// and that none of it touches the page while an agent is typing into it.

const playwright = await import("playwright").catch(() => undefined);
const chromium = requires(
    playwright !== undefined && existsSync(playwright.chromium.executablePath()),
    "Playwright's Chromium (playwright install chromium)",
    { absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it" },
);

const FRAME = `<!doctype html><title>Inner</title><body style="margin:0"><button id="inside" style="margin:10px;width:120px;height:30px">Inside</button>`;

const PAGE = `<!doctype html>
<html><head><title>Storefront</title><style>
  body { margin: 0; font: 16px sans-serif; }
  .card { display: inline-block; width: 200px; height: 120px; margin: 10px; }
  #veil { position: fixed; inset: 0 0 auto auto; width: 50px; height: 50px; pointer-events: none; }
</style></head><body>
  <nav><a href="/docs">Docs</a></nav>
  <main>
    <button data-testid="buy" style="width:160px;height:40px"><span>Buy now</span></button>
    <section class="plans">
      <div class="card"><button>Start</button></div>
      <div class="card"><button id="second-start">Start</button></div>
    </section>
    <label for="email">Email</label><input id="email" type="password" placeholder="you@example.com">
    <p id="note">A paragraph of plain text.</p>
    <iframe src="/frame" style="width:300px;height:80px;border:0;display:block"></iframe>
  </main>
  <div id="veil"></div>
</body></html>`;

const startSite = async (): Promise<{ server: Server; origin: string }> => {
    const server = createServer((request, response) => {
        response.setHeader(`content-type`, `text/html`);
        response.end(request.url === `/frame` ? FRAME : PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, `127.0.0.1`, () => resolve()));
    // SAFETY: a server listening on a TCP port answers address() with its AddressInfo; only a pipe answers a string.
    const { port } = server.address() as AddressInfo;
    return { server, origin: `http://127.0.0.1:${port}` };
};

interface Rig {
    readonly context: BrowserContext;
    readonly page: Page;
    readonly view: LiveView;
    readonly pointer: Pointer;
    readonly ask: (message: Parameters<typeof answerView>[2]) => Promise<BrowserViewServerMessage>;
    readonly close: () => Promise<void>;
}

// What the page is opened at, before the view sizes it to the picture it announces (`picture`, set once it has).
const VIEWPORT = { width: 1000, height: 700 };
const picture = { width: 0, height: 0 };
const ReadySchema = z.object({ type: z.literal(`ready`), width: z.number(), height: z.number() });

const open = async (origin: string): Promise<Rig> => {
    if (playwright === undefined) {
        throw new Error(`playwright is not installed`);
    }
    const profile = mkdtempSync(join(tmpdir(), `point-test-`));
    const context = await playwright.chromium.launchPersistentContext(profile, {
        executablePath: playwright.chromium.executablePath(),
        headless: true,
        viewport: VIEWPORT,
        args: [`--no-sandbox`, `--disable-dev-shm-usage`],
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(origin);
    await page.frameLocator(`iframe`).locator(`#inside`).waitFor();
    // The frames path, the one with no display: what the socket's own view is where the browser has none. It sizes the
    // page to its own picture, which its `ready` says.
    const said: string[] = [];
    const view = await startLiveView(context, ``, { send: (data) => void (data instanceof Uint8Array || said.push(data)) }, () => undefined);
    await view.bind(page);
    const ready = ReadySchema.parse(JSON.parse(said.find((line) => line.includes(`"ready"`)) ?? `{}`));
    picture.width = ready.width;
    picture.height = ready.height;
    const pointer = createPointer(context);
    const ask = async (message: Parameters<typeof answerView>[2]): Promise<BrowserViewServerMessage> => {
        const sent: string[] = [];
        expect(await answerView(view, pointer, message, (data) => sent.push(data))).toBe(true);
        expect(sent).toHaveLength(1);
        // SAFETY: answerView sends exactly one BrowserViewServerMessage per asking frame, as JSON.
        return JSON.parse(sent[0] ?? `{}`) as BrowserViewServerMessage;
    };
    return {
        context,
        page,
        view,
        pointer,
        ask,
        close: async () => {
            await pointer.stop();
            await view.stop();
            await context.close();
            rmSync(profile, { recursive: true, force: true });
        },
    };
};

// The middle of an element as the page lays it out, in CSS px of the main frame.
const middleOf = async (page: Page, selector: string): Promise<{ x: number; y: number; box: { x: number; y: number; width: number; height: number } }> => {
    const box = await page.locator(selector).boundingBox();
    if (box === null) {
        throw new Error(`${selector} is not on screen`);
    }
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
};

const inspected = (message: BrowserViewServerMessage): Extract<BrowserViewServerMessage, { type: "inspected" }> => {
    if (message.type !== `inspected`) {
        throw new Error(`answered ${message.type}`);
    }
    return message;
};

// The picture the editor measures is the viewport at its own size here; a case below doubles it, as a 2× display does.
const PICTURE = picture;

let rig: Rig | undefined;
let site: { server: Server; origin: string } | undefined;

beforeAll(async () => {
    if (!chromium.runs) {
        return;
    }
    site = await startSite();
    rig = await open(site.origin);
});

afterAll(async () => {
    await rig?.close();
    site?.server.close();
});

const theRig = (): Rig => {
    if (rig === undefined) {
        throw new Error(`no browser`);
    }
    return rig;
};

test.skipIf(!chromium.runs)(chromium.title(`a point on a button's label names the button, by its test id, role and name, where it is drawn`), async () => {
    const { page, ask } = theRig();
    const at = await middleOf(page, `[data-testid=buy] span`);
    const answer = inspected(await ask({ type: `inspect`, id: 1, x: at.x, y: at.y, picture: PICTURE }));
    expect(answer.id).toBe(1);
    expect(answer.title).toBe(`Storefront`);
    expect(answer.url).toBe(page.url());
    expect(answer.viewport).toEqual(picture);
    const button = await middleOf(page, `[data-testid=buy]`);
    expect(answer.element).toEqual({
        tag: `button`,
        role: `button`,
        name: `Buy now`,
        text: `Buy now`,
        selector: `[data-testid="buy"]`,
        locator: `getByTestId('buy')`,
        bounds: { x: Math.round(button.box.x), y: Math.round(button.box.y), width: Math.round(button.box.width), height: Math.round(button.box.height) },
    });
});

test.skipIf(!chromium.runs)(chromium.title(`the second of two identical buttons gets a selector that matches it alone`), async () => {
    const { page, ask } = theRig();
    const at = await middleOf(page, `.card:nth-of-type(1) button`);
    const element = inspected(await ask({ type: `inspect`, id: 2, x: at.x, y: at.y, picture: PICTURE })).element;
    expect(element?.locator).toBe(`getByRole('button', { name: 'Start' })`);
    const selector = element?.selector ?? ``;
    expect(selector).toBe(`section.plans > div:nth-of-type(1) > button`);
    expect(await page.locator(selector).count()).toBe(1);
    expect(await page.locator(selector).evaluate((node) => node.parentElement?.previousElementSibling === null)).toBe(true);
    const second = await middleOf(page, `#second-start`);
    expect(inspected(await ask({ type: `inspect`, id: 3, x: second.x, y: second.y, picture: PICTURE })).element?.selector).toBe(`#second-start`);
});

test.skipIf(!chromium.runs)(chromium.title(`a password field is named by its label and never by what is typed in it`), async () => {
    const { page, ask } = theRig();
    await page.locator(`#email`).fill(`hunter2-secret`);
    const at = await middleOf(page, `#email`);
    const answer = inspected(await ask({ type: `inspect`, id: 4, x: at.x, y: at.y, picture: PICTURE }));
    expect(answer.element?.role).toBe(`textbox`);
    expect(answer.element?.name).toBe(`Email`);
    expect(answer.element?.locator).toBe(`getByRole('textbox', { name: 'Email' })`);
    expect(answer.element?.text).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain(`hunter2`);
});

test.skipIf(!chromium.runs)(chromium.title(`a point in a picture twice the viewport's size lands on the same element`), async () => {
    const { page, ask } = theRig();
    const at = await middleOf(page, `#note`);
    const doubled = { width: picture.width * 2, height: picture.height * 2 };
    const element = inspected(await ask({ type: `inspect`, id: 5, x: at.x * 2, y: at.y * 2, picture: doubled })).element;
    expect(element?.selector).toBe(`#note`);
    expect(element?.locator).toBe(`getByText('A paragraph of plain text.')`);
});

test.skipIf(!chromium.runs)(chromium.title(`an element inside a frame says which frame, and is placed in the page's viewport`), async () => {
    const { page, ask } = theRig();
    const frame = await middleOf(page, `iframe`);
    // The button sits 10 px into the frame (its margin), 120 × 30.
    const answer = inspected(await ask({ type: `inspect`, id: 6, x: frame.box.x + 30, y: frame.box.y + 20, picture: PICTURE }));
    expect(answer.element?.selector).toBe(`#inside`);
    expect(answer.element?.frame).toBe(`${site?.origin ?? ``}/frame`);
    expect(answer.element?.bounds).toEqual({ x: Math.round(frame.box.x + 10), y: Math.round(frame.box.y + 10), width: 120, height: 30 });
});

test.skipIf(!chromium.runs)(chromium.title(`a layer that takes no pointer is seen through, as a click would be`), async () => {
    const { ask } = theRig();
    const answer = inspected(await ask({ type: `inspect`, id: 7, x: picture.width - 10, y: 10, picture: PICTURE }));
    expect(answer.element?.selector).not.toBe(`#veil`);
});

test.skipIf(!chromium.runs)(chromium.title(`pointing changes nothing on a page an agent is typing into at the same time`), async () => {
    const { page, ask, context } = theRig();
    await page.locator(`#email`).fill(``);
    await page.locator(`#email`).focus();
    await page.evaluate(() => {
        const seen = { mutations: 0, scrolls: 0 };
        new MutationObserver((records) => {
            seen.mutations += records.length;
        }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        addEventListener(`scroll`, () => (seen.scrolls += 1));
        Object.assign(window, { seen });
    });
    const agent = page.locator(`#email`).pressSequentially(`typed-by-the-agent`, { delay: 5 });
    const at = await middleOf(page, `[data-testid=buy]`);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, index) => ask({ type: `inspect`, id: 100 + index, x: at.x, y: at.y, picture: PICTURE })));
    await agent;
    expect(answers.map((answer) => inspected(answer).element?.selector)).toEqual(Array.from({ length: 10 }, () => `[data-testid="buy"]`));
    expect(await page.locator(`#email`).inputValue()).toBe(`typed-by-the-agent`);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe(`email`);
    // SAFETY: the evaluate above put `seen` on the window; reading it back is all this does.
    expect(await page.evaluate(() => (window as Window & { seen?: unknown }).seen)).toEqual({ mutations: 0, scrolls: 0 });
    // The agent's own session is untouched: a fresh one still drives the page.
    expect(context.pages()).toContain(page);
});

test.skipIf(!chromium.runs)(chromium.title(`a still of part of the picture is that part of the page, as PNG`), async () => {
    const { page, ask } = theRig();
    const at = await middleOf(page, `[data-testid=buy]`);
    const answer = await ask({ type: `capture`, id: 8, rect: at.box, picture: PICTURE });
    if (answer.type !== `captured`) {
        throw new Error(`answered ${answer.type}`);
    }
    expect(answer.id).toBe(8);
    expect(answer.mime).toBe(`image/png`);
    const png = Buffer.from(answer.data ?? ``, `base64`);
    expect(png.subarray(1, 4).toString(`latin1`)).toBe(`PNG`);
    // The PNG's own header: width and height, big-endian, at bytes 16 and 20.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Math.round(at.box.width), Math.round(at.box.height)]);
});

test.skipIf(!chromium.runs)(chromium.title(`with no page to read, an inspection still answers, with no element`), async () => {
    const { pointer } = theRig();
    const sent: string[] = [];
    expect(await answerView(undefined, pointer, { type: `inspect`, id: 9, x: 1, y: 1, picture: PICTURE }, (data) => sent.push(data))).toBe(true);
    expect(JSON.parse(sent[0] ?? `{}`)).toEqual({ type: `inspected`, id: 9, url: ``, title: ``, viewport: { width: 0, height: 0 } });
    // And the reading itself is quiet about a page that went away mid-read.
    const gone = await theRig().context.newPage();
    const session = await pointer.session(gone);
    await gone.close();
    expect(session === undefined ? undefined : (await inspectAt(session, 1, 1, PICTURE)).element).toBeUndefined();
});
