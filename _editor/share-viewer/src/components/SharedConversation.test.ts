// This is the one surface an outsider touches, so "nothing here reaches back into the workspace" is checked
// against real output, not the source.
import type { TranscriptRow, SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { type App, createApp, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import SharedConversation from "./SharedConversation.vue";

let app: App | undefined;

const NO_FILES = { picture: () => undefined, page: { src: () => undefined, loaded: () => undefined } };

const draw = (payload: SharePayload, host: object = NO_FILES): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp(SharedConversation, { payload, host });
    // Stubs keep the test off the real icon collections (28 KB of data irrelevant to what's asserted).
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const conversation = (messages: readonly TranscriptRow[]): SharePayload => ({
    title: `Login redirect fix`,
    sharedAt: 1786372320000,
    detail: `everything`,
    messages: [...messages],
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// The page's one security claim, checked rather than asserted: in the app the same card's path opens the
// workspace, its command attaches to a shell; here none of those doors exist.
it(`leaves nothing on a tool card to click: no workspace, no shell, no links out`, () => {
    const element = draw(
        conversation([
            {
                role: `assistant`,
                text: `Done.`,
                tools: [
                    // A card whose header is a path (no separate target) — the one the app draws as a workspace button.
                    { id: `t1`, name: `Read`, category: `read`, status: `completed`, locations: [{ path: `auth/guard.ts`, line: 12 }] },
                    {
                        id: `t2`,
                        name: `Bash`,
                        category: `execute`,
                        status: `completed`,
                        target: `npm test`,
                        content: [{ type: `text`, text: `2 passed` }],
                    },
                ],
            },
        ]),
    );

    // The path is on the page: it is the record of what ran, but it is not a control.
    expect(element.textContent).toContain(`auth/guard.ts`);
    // The fold toggle is the only button a card may carry here.
    const buttons = [...element.querySelectorAll(`button`)];
    expect(buttons.every((button) => button.getAttribute(`aria-expanded`) !== null)).toBe(true);
    // Nothing navigates anywhere.
    expect(element.querySelector(`a`)).toBeNull();
});

// Its files are wherever the page that opened the link says: decrypted in the reader's browser, each at a blob: URL, each
// page framed by that page.
it(`draws its pictures and pages where the host says they are`, async () => {
    const framed: string[] = [];
    const element = draw(
        conversation([
            { role: `user`, text: `what does the chart say`, attachments: [`files/1-chart.png`, `files/2-gone.png`] },
            { role: `assistant`, text: `It rises.`, page: { id: `p1`, path: `files/page-1.html`, title: `Chart` } },
        ]),
        {
            picture: (path: string) => (path === `files/1-chart.png` ? `blob:viewer/1` : undefined),
            page: { src: () => `/frame.html`, loaded: (_frame: HTMLIFrameElement, path: string) => framed.push(path) },
        },
    );

    // A picture the host cannot place draws nothing rather than a broken image.
    expect([...element.querySelectorAll(`img`)].map((img) => img.getAttribute(`src`))).toEqual([`blob:viewer/1`]);
    const frame = element.querySelector(`iframe`);
    expect(frame?.getAttribute(`src`)).toBe(`/frame.html`);
    frame?.dispatchEvent(new Event(`load`));
    frame?.dispatchEvent(new Event(`load`));
    // Handed its content once, however often the frame says it loaded.
    expect(framed).toEqual([`files/page-1.html`]);
    const resize = async (origin: string) => {
        const data = { method: PAGE_BRIDGE.sizeChanged, params: { height: 215 } };
        window.dispatchEvent(new MessageEvent(`message`, { source: frame?.contentWindow ?? null, origin, data }));
        await nextTick();
    };
    await resize(`https://other.test`);
    expect(frame?.style.height).toBe(`320px`);
    await resize(`null`);
    expect(frame?.style.height).toBe(`215px`);
});
