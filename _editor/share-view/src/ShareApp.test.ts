// jsdom, since every claim here is about what the published page renders — including what it does not render.
// This is the one surface an outsider touches, so "nothing here reaches back into the workspace" is checked
// against real output, not the source.
import type { TranscriptRow, SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { type App, createApp, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { formatDate } from "@intentic/ui/format";

const { default: ShareApp } = await import("./ShareApp.vue");
const { ELEMENT_ID } = await import("./payload");

// The page's own boot registers these; a component whose catalog nobody registered draws `share.shareApp.…` at the
// reader, which is exactly what an assertion about the page's words must be able to catch.
const { registerCatalog } = await import("@intentic/ui/i18n");
const { appCatalog } = await import("@intentic/web/app/i18n");
const { registerShareCatalog } = await import("./i18n");
await Promise.all([registerShareCatalog(), registerCatalog(appCatalog)]);

let app: App | undefined;

// Put a conversation in the document the way the daemon does, then boot the page over it.
const publish = (payload: SharePayload | null): HTMLElement => {
    const data = document.createElement(`script`);
    data.id = ELEMENT_ID;
    data.type = `application/json`;
    data.textContent = JSON.stringify(payload);
    document.head.append(data);

    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp(ShareApp);
    // Stubs keep the test off the real icon collections (28 KB of data irrelevant to what's asserted).
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const conversation = (messages: readonly TranscriptRow[], detail: SharePayload["detail"] = `everything`): SharePayload => ({
    title: `Login redirect fix`,
    sharedAt: 1786372320000,
    detail,
    messages: [...messages],
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    document.head.innerHTML = ``;
});

it(`draws the conversation it was published with: the prompt, the answer's prose, and the work behind it`, () => {
    const element = publish(
        conversation([
            { role: `user`, text: `fix the login redirect loop`, sentAt: 1786372320000 },
            {
                role: `assistant`,
                text: `Found it — the guard **re-ran** on every hop.`,
                tools: [{ id: `t1`, name: `Edit`, category: `edit`, status: `completed`, target: `auth/guard.ts` }],
            },
        ]),
    );

    expect(element.textContent).toContain(`Login redirect fix`);
    expect(element.textContent).toContain(`fix the login redirect loop`);
    // Prose goes through the shared markdown engine, so emphasis is rendered rather than printed.
    expect(element.querySelector(`.chat-markdown strong`)?.textContent).toBe(`re-ran`);
    // The agent's work is drawn by the app's own tool card: the file it edited is on the page.
    expect(element.textContent).toContain(`auth/guard.ts`);
});

// The page's one security claim, checked rather than asserted: in the app the same card's path opens the
// workspace, its command attaches to a shell; here none of those doors exist.
it(`leaves nothing on a tool card to click: no workspace, no shell, no links out`, () => {
    const element = publish(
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
    // Nothing navigates anywhere except the one attribution link in the footer.
    const links = [...element.querySelectorAll(`a`)].map((anchor) => anchor.getAttribute(`href`));
    expect(links).toEqual([`https://intentic.dev`]);
});

it(`says what it is showing, so a messages-only share does not read as an agent that did nothing`, () => {
    const element = publish(conversation([{ role: `user`, text: `hi` }], `messages`));
    expect(element.textContent).toContain(`messages`);
    expect(element.textContent).toContain(`hi`);
});

it(`renders a page with no conversation in it as a page with nothing to show, not a broken one`, () => {
    const element = publish(null);
    expect(element.querySelector(`.chat-markdown`)).toBeNull();
    expect(element.textContent?.trim().length ?? 0).toBeGreaterThan(0);
});

// The subtitle comes from the catalog, plural forms included, not a string built in English on a translated page.
it(`counts its messages in the page's language, singular and plural`, () => {
    const day = formatDate(1786372320000);
    const one = publish(conversation([{ role: `user`, text: `hi` }]));
    expect(one.querySelector(`header p span`)?.textContent).toBe(`1 message · shared ${day}`);
    app?.unmount();
    document.body.innerHTML = ``;
    document.head.innerHTML = ``;

    const two = publish(conversation([{ role: `user`, text: `hi` }, { role: `assistant`, text: `hello` }]));
    expect(two.querySelector(`header p span`)?.textContent).toBe(`2 messages · shared ${day}`);
});

// Same rule as the app's transcript (dayMarksOf): a day is named above the turn first sent on it, and a later turn on
// that day gets no second marker, nor does an answer stamped after midnight.
it(`names a day above the first turn sent on it and nowhere else`, () => {
    const monday = Date.UTC(2026, 8, 7, 12);
    const tuesday = Date.UTC(2026, 8, 8, 12);
    const element = publish(
        conversation([
            { role: `user`, text: `first`, sentAt: monday },
            { role: `assistant`, text: `one`, sentAt: tuesday },
            { role: `user`, text: `second`, sentAt: monday + 60_000 },
            { role: `assistant`, text: `two` },
            { role: `user`, text: `third`, sentAt: tuesday },
        ]),
    );
    const marks = [...element.querySelectorAll(`main > div.items-center:not(.justify-center)`)].map((mark) => mark.textContent?.trim());
    expect(marks).toEqual([formatDate(monday), formatDate(tuesday)]);
});

// Mounted by a shared link's page (mount.ts), the conversation arrives parsed and its files are wherever that page
// says: decrypted in the reader's browser, each at a blob: URL, each page framed by the host.
it(`draws a conversation it was handed, with its pictures and pages where the host says they are`, async () => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const framed: string[] = [];
    app = createApp(ShareApp, {
        payload: conversation([
            { role: `user`, text: `what does the chart say`, attachments: [`files/1-chart.png`, `files/2-gone.png`] },
            { role: `assistant`, text: `It rises.`, page: { id: `p1`, path: `files/page-1.html`, title: `Chart` } },
        ]),
        host: {
            picture: (path: string) => (path === `files/1-chart.png` ? `blob:viewer/1` : undefined),
            page: { src: () => `/frame.html`, loaded: (_frame: HTMLIFrameElement, path: string) => framed.push(path) },
            footer: false,
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);

    expect(element.textContent).toContain(`what does the chart say`);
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
    // The host page carries its own attribution.
    expect(element.querySelector(`footer`)).toBeNull();
});
