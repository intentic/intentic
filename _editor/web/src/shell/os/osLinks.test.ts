import type { ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { computed, effectScope } from "vue";
import type { NotificationInput } from "../../workbench/notifications/notifications";
import { type LinkOutcome, type LinkSeams, OS_OPEN_URL_EVENT, openInDockedBrowser, openUrlOf, useOsLinks } from "./osLinks";

/* A web link on Intentic OS: in the docked sandbox's browser when it can take it, else on the app's link card, saying why
   only where it helps. */

const PAGE = `https://example.test/a?b=c#top`;
const home = { id: `home`, name: `Home` };
const apps = (more: Partial<ScreenApps> = {}): ScreenApps => ({ drawing: true, reason: null, apps: [], browser: `_browser`, ...more });

const seams = (more: Partial<LinkSeams> = {}): LinkSeams & { opened: string[] } => {
    const opened: string[] = [];
    return {
        opened,
        sandbox: () => home,
        place: async () => `here`,
        screenApps: async () => apps(),
        openUrl: async (app, url) => {
            opened.push(`${app} ${url}`);
        },
        openStreamed: () => undefined,
        ...more,
    };
};

describe(`openUrlOf`, () => {
    it(`reads the web page the app hands over, and whether it came from the card's Open in browser`, () => {
        expect(openUrlOf(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url: PAGE, fromCard: false } }))).toEqual({ url: PAGE, fromCard: false });
        expect(openUrlOf(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url: `http://localhost:5173/`, fromCard: true } }))).toEqual({
            url: `http://localhost:5173/`,
            fromCard: true,
        });
        expect(openUrlOf(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url: PAGE } }))).toEqual({ url: PAGE, fromCard: false });
    });

    it(`takes nothing that is not a web page`, () => {
        for (const url of [`mailto:a@b.test`, `file:///etc/passwd`, `javascript:alert(1)`, `intentic://shell?open=desktop`, `not a url`, ``]) {
            expect(openUrlOf(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url } }))).toBeUndefined();
        }
        expect(openUrlOf(new CustomEvent(OS_OPEN_URL_EVENT, { detail: PAGE }))).toBeUndefined();
        expect(openUrlOf(new Event(OS_OPEN_URL_EVENT))).toBeUndefined();
    });
});

describe(`openInDockedBrowser`, () => {
    it(`opens the page in the docked sandbox's browser`, async () => {
        const calls = seams();
        expect(await openInDockedBrowser(PAGE, calls)).toEqual({ to: `browser`, sandbox: `home`, app: `_browser` });
        expect(calls.opened).toEqual([`_browser ${PAGE}`]);
    });

    it(`goes to the card, saying why, whenever the sandbox cannot take it`, async () => {
        const cases: [string, Partial<LinkSeams>, LinkOutcome][] = [
            [`nothing docked`, { sandbox: () => undefined }, { to: `card`, why: `noDock` }],
            [
                `on another computer, in an app that cannot show its live picture`,
                { place: async () => `elsewhere` },
                { to: `card`, why: `elsewhere` },
            ],
            [`still not found out, in that app`, { place: async () => `finding` }, { to: `card`, why: `elsewhere` }],
            [`shared below maintainer`, { place: async () => `notYours` }, { to: `card`, why: `notYours` }],
            [`not let draw here`, { screenApps: async () => apps({ drawing: false, reason: `not allowed` }) }, { to: `card`, why: `cannotDraw` }],
            [`no browser`, { screenApps: async () => apps({ browser: null }) }, { to: `card`, why: `noBrowser` }],
            [
                `its daemon cannot be asked`,
                {
                    screenApps: async () => {
                        throw new Error(`asleep`);
                    },
                },
                { to: `card`, why: `unreachable`, detail: `asleep` },
            ],
            [
                `its browser refused`,
                {
                    openUrl: async () => {
                        throw new Error(`notBrowser`);
                    },
                },
                { to: `card`, why: `failed`, detail: `notBrowser` },
            ],
        ];
        for (const [name, more, outcome] of cases) {
            const calls = seams(more);
            expect({ name, outcome: await openInDockedBrowser(PAGE, calls) }).toEqual({ name, outcome });
            expect({ name, opened: calls.opened }).toEqual({ name, opened: [] });
        }
    });
});

describe(`openInDockedBrowser on another computer`, () => {
    const streaming = (more: Partial<LinkSeams> = {}): LinkSeams & { opened: string[]; streamed: string[] } => {
        const streamed: string[] = [];
        return {
            streamed,
            ...seams({
                place: async () => `elsewhere`,
                openStreamed: () => async (url) => {
                    streamed.push(url);
                },
                ...more,
            }),
        };
    };

    it(`opens the page in its browser as a live picture, also while where it runs is still not found out`, async () => {
        for (const place of [`elsewhere`, `finding`] as const) {
            const calls = streaming({ place: async () => place });
            expect(await openInDockedBrowser(PAGE, calls)).toEqual({ to: `stream`, sandbox: `home` });
            expect({ place, streamed: calls.streamed, opened: calls.opened }).toEqual({ place, streamed: [PAGE], opened: [] });
        }
    });

    it(`goes to the card when its tab did not open, and never streams one shared below maintainer`, async () => {
        const refused = streaming({
            openStreamed: () => async () => {
                throw new Error(`no Chromium`);
            },
        });
        expect(await openInDockedBrowser(PAGE, refused)).toEqual({ to: `card`, why: `failed`, detail: `no Chromium` });
        const shared = streaming({ place: async () => `notYours` });
        expect(await openInDockedBrowser(PAGE, shared)).toEqual({ to: `card`, why: `notYours` });
        expect(shared.streamed).toEqual([]);
    });
});

describe(`useOsLinks`, () => {
    let before: Window[`__INTENTIC_DESKTOP__`];
    beforeEach(() => {
        before = window.__INTENTIC_DESKTOP__;
        window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `install`, update: null, osShell: true };
    });
    afterEach(() => {
        window.__INTENTIC_DESKTOP__ = before;
    });

    const settle = async (): Promise<void> => {
        for (let turn = 0; turn < 5; turn += 1) {
            await Promise.resolve();
        }
    };

    it(`claims the app's link, opens it in the browser, and peeks with a notice when the sandbox cannot take it`, async () => {
        const opened: string[] = [];
        const peeked: string[] = [];
        const notices: Omit<NotificationInput, `kind`>[] = [];
        let drawing = true;
        const scope = effectScope();
        scope.run(() =>
            useOsLinks(
                {
                    box: computed(() => home),
                    placeKnown: async () => `here`,
                    screenApps: async () => apps({ drawing }),
                    openUrl: async (app, url) => {
                        opened.push(`${app} ${url}`);
                    },
                    openStreamed: computed(() => undefined),
                    addBrowser: () => undefined,
                },
                (notice) => notices.push(notice),
                (url) => peeked.push(url),
            ),
        );
        const ask = (fromCard = false): boolean =>
            window.dispatchEvent(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url: PAGE, fromCard }, cancelable: true }));

        // Claimed: the app leaves the link to the page rather than opening its card.
        expect(ask()).toBe(false);
        await settle();
        expect({ opened, peeked, notices: notices.length }).toEqual({ opened: [`_browser ${PAGE}`], peeked: [], notices: 0 });

        drawing = false;
        ask();
        await settle();
        expect(peeked).toEqual([PAGE]);
        expect(notices.map((notice) => notice.detail)).toEqual([`Let Home open windows on this screen to open links in its browser.`]);

        // A page that is not a web page is not this page's to claim.
        expect(window.dispatchEvent(new CustomEvent(OS_OPEN_URL_EVENT, { detail: { url: `mailto:a@b.test` }, cancelable: true }))).toBe(true);

        scope.stop();
        expect(ask()).toBe(true);
    });
});
