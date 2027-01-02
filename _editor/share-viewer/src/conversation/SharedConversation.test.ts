// This is the one surface an outsider touches, so "nothing here reaches back into the workspace" is checked
// against real output, not the source.
import { sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { SharePayload, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, nextTick } from "vue";
import { registerViewerCatalog } from "../i18n";
import type { ConversationHost } from "./host";
import { sharedPictures } from "./pictures";
import { recordOf } from "./record";
import SharedConversation from "./SharedConversation.vue";

// The page's own words, which main.ts registers before it mounts.
void registerViewerCatalog();

// jsdom lays nothing out: no prompt is ever clamped, or pinned.
class NeverSeen {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}
globalThis.ResizeObserver ??= NeverSeen as unknown as typeof ResizeObserver;
globalThis.IntersectionObserver ??= NeverSeen as unknown as typeof IntersectionObserver;

let app: App | undefined;

const hostOf = (files: Readonly<Record<string, string>> = {}, page: Partial<ConversationHost[`page`]> = {}): ConversationHost => ({
    pictures: {
        picture: (path) => ({ url: files[path] }),
        look: (path) => ({ plain: false, print: path }),
        download: () => {},
    },
    file: () => undefined,
    page: { src: () => undefined, loaded: () => {}, ...page },
});

const draw = (payload: SharePayload, host: ConversationHost = hostOf(), bar?: HTMLElement): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp(SharedConversation, { payload, host, bar });
    // Stubs keep the test off the real icon collections (28 KB of data irrelevant to what's asserted).
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const conversation = (messages: readonly TranscriptRow[], over: Partial<SharePayload> = {}): SharePayload => ({
    title: `Login redirect fix`,
    sharedAt: 1786372320000,
    detail: `everything`,
    read: true,
    messages: [...messages],
    ...over,
});

const WORKED: TranscriptRow = {
    role: `assistant`,
    text: `Done.`,
    tools: [
        // A card whose header is a path (no separate target): the one the app draws as a workspace button.
        { id: `t1`, name: `Read`, category: `read`, status: `completed`, locations: [{ path: `auth/guard.ts`, line: 12 }] },
        { id: `t2`, name: `Bash`, category: `execute`, status: `completed`, target: `npm test`, content: [{ type: `text`, text: `2 passed` }] },
    ],
};

const button = (element: HTMLElement, words: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === words);

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    localStorage.clear();
});

// The page's one security claim, checked rather than asserted: in the app the same card's path opens the
// workspace, its command attaches to a shell; here none of those doors exist.
it(`leaves nothing on a tool card to click: no workspace, no shell, no links out`, async () => {
    const element = draw(conversation([WORKED]));
    button(element, `Show the steps`)?.click();
    await nextTick();

    // The path is on the page: it is the record of what ran, but it is not a control.
    expect(element.textContent).toContain(`auth/guard.ts`);
    // The fold toggle is the only button a card may carry here.
    const own = new Set([`Fold the steps`, `Copy this answer`]);
    const cards = [...element.querySelectorAll(`button`)].filter((each) => !own.has(each.textContent?.trim() || (each.getAttribute(`aria-label`) ?? ``)));
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((each) => each.getAttribute(`aria-expanded`) !== null)).toBe(true);
    // Nothing navigates anywhere.
    expect(element.querySelector(`a`)).toBeNull();
});

// As in the chat, a run of calls is one band until it is asked for. The choice is the visit's: this page stores nothing.
it(`folds the agent's steps until the reader asks for them, and keeps the answer nowhere`, async () => {
    const element = draw(conversation([WORKED]));
    expect(element.textContent).not.toContain(`auth/guard.ts`);
    button(element, `Show the steps`)?.click();
    await nextTick();
    expect(element.textContent).toContain(`auth/guard.ts`);
    button(element, `Fold the steps`)?.click();
    await nextTick();
    expect(element.textContent).not.toContain(`auth/guard.ts`);
    expect(localStorage.length).toBe(0);
});

// Opened in place, a run offers the app's reader to keep every run open in every chat, which is a setting of an account.
it(`offers no setting to keep the steps open`, async () => {
    const element = draw(conversation([WORKED]));
    element.querySelector<HTMLButtonElement>(`button[aria-label^="Show 2 steps"]`)?.click();
    await nextTick();
    expect(element.textContent).toContain(`auth/guard.ts`);
    expect(element.textContent).not.toContain(`Always show steps`);
});

it(`offers no steps where the copy holds none`, () => {
    expect(button(draw(conversation([{ role: `assistant`, text: `Done.` }], { detail: `messages` })), `Show the steps`)).toBeUndefined();
});

describe(`what a reader can do with it`, () => {
    const LONG = conversation([...[`first one`, `second one`, `third one`].map((text): TranscriptRow => ({ role: `user`, text })), { role: `user`, text: `fix the build` }, WORKED]);
    const copied: string[] = [];
    const named = (root: ParentNode, label: string): HTMLButtonElement => {
        const found = [...root.querySelectorAll<HTMLButtonElement>(`button`)].find((each) => each.getAttribute(`aria-label`) === label);
        if (found === undefined) {
            throw new Error(`no button called ${label}`);
        }
        return found;
    };
    const drawWithBar = (payload: SharePayload = LONG): { readonly element: HTMLElement; readonly bar: HTMLElement } => {
        copied.length = 0;
        Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
        const bar = document.createElement(`div`);
        document.body.append(bar);
        return { element: draw(payload, hostOf(), bar), bar };
    };

    it(`copies it whole, with the steps when they are on the page`, async () => {
        const { element, bar } = drawWithBar();
        named(bar, `Copy as Markdown`).click();
        expect(copied.at(-1)).toContain(`> fix the build\n\n## Agent\n\nDone.`);
        expect(copied.at(-1)).not.toContain(`npm test`);
        button(element, `Show the steps`)?.click();
        await nextTick();
        bar.querySelector<HTMLButtonElement>(`button[aria-label="Copied"], button[aria-label="Copy as Markdown"]`)?.click();
        expect(copied.at(-1)).toContain(`npm test`);
    });

    it(`copies one answer by itself, and a link to one message`, () => {
        const { element } = drawWithBar();
        named(element, `Copy this answer`).click();
        expect(copied.at(-1)).toBe(`Done.`);
        named(element.querySelector(`[data-place="4"]`)!, `Copy link to this message`).click();
        expect(copied.at(-1)?.endsWith(`/4`)).toBe(true);
    });

    it(`lists what was asked, and turns the steps on from the download menu`, async () => {
        const { element, bar } = drawWithBar();
        named(bar, `Contents`).click();
        await nextTick();
        const asked = [...document.querySelectorAll(`[role="menuitem"]`)].map((each) => each.textContent?.trim());
        expect(asked).toEqual([`1first one`, `2second one`, `3third one`, `4fix the build`]);
        named(bar, `Download`).click();
        await nextTick();
        expect(element.textContent).not.toContain(`auth/guard.ts`);
        document.querySelector<HTMLInputElement>(`input[role="switch"]`)?.click();
        await nextTick();
        expect(element.textContent).toContain(`auth/guard.ts`);
        expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
    });

    it(`draws the desktop margin rails with identity, scroll-synced contents, actions, steps toggle and report`, async () => {
        const reported: number[] = [];
        const element = document.createElement(`div`);
        document.body.append(element);
        app = createApp(SharedConversation, {
            payload: LONG,
            host: hostOf(),
            rails: true,
            title: `Update Blood 0.0.25 to 0.0.26`,
            sender: { name: `Artur Kurowski` },
            canReport: true,
            onReport: () => {
                reported.push(1);
            },
        });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(element);
        await nextTick();

        expect(element.textContent).toContain(`Update Blood 0.0.25 to 0.0.26`);
        expect(element.textContent).toContain(`Artur Kurowski`);
        expect(element.querySelector(`nav[aria-label="Contents"]`)).not.toBeNull();
        expect(element.querySelector(`[aria-current="location"]`)?.textContent?.trim()).toBe(`1first one`);
        expect(element.textContent).not.toContain(`auth/guard.ts`);

        element.querySelector<HTMLInputElement>(`input[role="switch"]`)?.click();
        await nextTick();
        expect(element.textContent).toContain(`auth/guard.ts`);

        named(element, `Copy as Markdown`).click();
        expect(copied.at(-1)).toContain(`npm test`);

        named(element, `Report`).click();
        expect(reported).toEqual([1]);

        expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
    });

    it(`offers no contents for a short one`, () => {
        const { bar } = drawWithBar(conversation([{ role: `user`, text: `only this` }, WORKED]));
        expect(bar.querySelector(`[aria-label="Contents"]`)).toBeNull();
    });

    // The page scrolls inside itself, so printed as it stands it is one screenful of the conversation.
    it(`gives a printer every message, whichever way printing began`, () => {
        drawWithBar();
        const sheet = (): HTMLElement | null => document.querySelector(`[data-share-paper]`);
        expect(sheet()).toBeNull();
        window.dispatchEvent(new Event(`beforeprint`));
        const text = sheet()?.shadowRoot?.querySelector(`article`)?.textContent ?? ``;
        expect([`first one`, `second one`, `third one`, `fix the build`, `Done.`].every((words) => text.includes(words))).toBe(true);
        window.dispatchEvent(new Event(`afterprint`));
        window.dispatchEvent(new Event(`beforeprint`));
        expect(document.querySelectorAll(`[data-share-paper]`)).toHaveLength(1);
        app?.unmount();
        app = undefined;
        expect(sheet()).toBeNull();
    });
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
        hostOf({ "files/1-chart.png": `blob:viewer/1` }, { src: () => `/frame.html`, loaded: (_frame, path) => framed.push(path) }),
    );

    // One picture stands over the prompt or beside it, whichever the column has room for. One the host cannot place draws
    // nothing rather than a broken image.
    expect(new Set([...element.querySelectorAll(`img`)].map((img) => img.getAttribute(`src`)))).toEqual(new Set([`blob:viewer/1`]));
    const frame = element.querySelector(`iframe`);
    expect(frame?.getAttribute(`src`)).toBe(`/frame.html`);
    expect(frame?.getAttribute(`sandbox`)).toBe(`allow-scripts`);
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

// The copy numbers its files, since two folders can hold the same name.
it(`calls a picture by the name its file had`, () => {
    const pictures = sharedPictures(new Map());
    expect([`files/3-after.png`, `files/12-2-columns.png`, `files/4.png`].map((path) => pictures.called?.(path))).toEqual([`after`, `2-columns`, `4`]);
});

describe(`a copy taken before its rows said what they are`, () => {
    const task = sandboxTaskPrompt({ label: `studio`, address: `studio.example.com`, task: `Cut the film.`, hops: 0 });
    const old: TranscriptRow[] = [
        { role: `user`, text: `ship it` },
        { role: `assistant`, text: `` },
        { role: `notice`, text: `Background job started: pnpm deploy` },
        { role: `user`, text: task },
        { role: `assistant`, text: `Cut.` },
    ];

    it(`reads another sandbox's task as that sandbox's, and leaves out what "messages only" promises to`, () => {
        const rows = recordOf(conversation(old, { detail: `messages`, read: undefined }));
        expect(rows.map(({ id, role }) => [id, role])).toEqual([
            [0, `user`],
            [3, `notice`],
            [4, `assistant`],
        ]);
        expect(rows[1]?.agentWords?.title).toBe(`studio`);
    });

    // Told to the agent as a prompt, and stored as one.
    it(`reads a job lost to memory as the sandbox's news, and a person's words as theirs`, () => {
        const killed = `Background job "pnpm build" was killed for memory by the sandbox.`;
        const rows = recordOf(conversation([{ role: `user`, text: killed }, { role: `user`, text: `why was the job killed for memory?` }], { read: undefined }));
        expect(rows.map(({ speaker }) => speaker?.kind)).toEqual([`sandbox`, undefined]);
    });

    it(`keeps the notices of a copy that came with the agent's work`, () => {
        expect(recordOf(conversation(old, { read: undefined })).map(({ id }) => id)).toEqual([0, 2, 3, 4]);
    });

    // A copy taken now has read its rows already: words a person pasted are theirs.
    it(`takes a copy that read its rows at its word`, () => {
        expect(recordOf(conversation(old, { detail: `messages` })).map(({ role }) => role)).toEqual([`user`, `user`, `assistant`]);
    });
});
