import type { Page } from "@playwright/test";
import { homePath, insidePath, page as pages, type PageLink } from "@intentic/sandbox-contract/app-routes";

// The demo's addresses, for the suites that run against it with its base (`/demo/`) as their baseURL: each relative to
// that base, so `page.goto` resolves it under the demo, and each in the frame and sandbox it names.

/** The demo account's own sandbox, the one every demo load opens (_site/demo/src/world/account.ts `DEMO_SANDBOX`). */
export const DEMO_SANDBOX = `demo`;

/** A page of the demo's sandbox at its address inside it (`s/demo/agents`), the sandbox's landing with no page. */
export const demoPage = (link?: PageLink): string => insidePath(DEMO_SANDBOX, link).slice(1);

/** Home's frame: bare (`home`), around the demo's sandbox, or an account page (`home/account/appearance`). */
export const demoHome = (link?: PageLink, sandbox?: string): string => homePath(sandbox, link).slice(1);

const SETTINGS_TABS = [
    `usage`,
    `models`,
    `agent`,
    `environment`,
    `secrets`,
    `extensions`,
    `access`,
    `roles`,
    `map`,
    `data-protection`,
    `activity`,
] as const;
const EXTENSION_VIEWS = [`workflows`, `pipelines`, `documentation`] as const;

/** Every screen the rail, the hub and the palette reach, the settings' sections included, each inside the demo's sandbox but Home. */
export const DEMO_SCREENS: readonly string[] = [
    demoPage(pages.chat()),
    demoHome(),
    demoPage(pages.agents()),
    demoPage(pages.boardCard(`ask:ext:intentic.approvals:appr-launch-post`)),
    demoPage(pages.workspace()),
    demoPage(pages.capabilities()),
    demoPage(pages.sandboxSettings()),
    ...SETTINGS_TABS.map((tab) => demoPage(pages.sandboxSettings(tab))),
    demoPage(pages.sandboxSettings(`extensions`, { query: { view: `browse` } })),
    demoPage(pages.account()),
    demoPage(pages.account(`organisation`)),
    demoPage(pages.account(`notifications`)),
    ...EXTENSION_VIEWS.map((view) => demoPage(pages.extension(view))),
];

/** Requests a page has out, counted from this call on: a screen whose code or reads are still coming is not drawn yet. */
export const requestsOut = (page: Page): (() => number) => {
    const out = new Set<unknown>();
    page.on(`request`, (request) => out.add(request));
    page.on(`requestfinished`, (request) => out.delete(request));
    page.on(`requestfailed`, (request) => out.delete(request));
    return () => out.size;
};

/** Settled when nothing is on its way (`requestsOut`) and nothing drawn has changed for `beats` looks, 250ms apart; given up on after `most`. */
export const settled = async (page: Page, out: () => number, beats = 3, most = 60): Promise<void> => {
    let last = ``;
    for (let look = 0, same = 0; look < most && same < beats; look++) {
        await page.waitForTimeout(250);
        const now = await page.evaluate(() => `${document.querySelectorAll(`*`).length} ${document.body.innerText.length}`);
        same = now === last && out() === 0 ? same + 1 : 0;
        last = now;
    }
};

/** In-app navigation, as a press in the rail makes it: a load per screen boots the whole editor again. `base` is the demo's own path. */
export const visitDemo = (page: Page, base: string, screen: string): Promise<void> =>
    page.evaluate((path) => {
        history.pushState({}, ``, path);
        dispatchEvent(new PopStateEvent(`popstate`, { state: history.state }));
    }, `${base}${screen}`);
