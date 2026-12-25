import type { IntenticApi } from "@intentic/extension-api";
import { page } from "@intentic/sandbox-contract/app-routes";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { OpenResult } from "./contract.js";
import { CHANNEL, type PageMessage } from "./protocol.js";
import { bindHost } from "./host.js";
import { WAIT_MS } from "./slot.js";

// The real viewer and EditorSlot, with only the host's backend and the UI kit stood in. An open is asserted at the
// backend boundary, and the document's surrounding chrome is asserted in the DOM, not through a mode helper.
const control = defineComponent({
    setup:
        (_, { attrs, slots }) =>
        () =>
            h(`button`, attrs, slots[`default`]?.()),
});
const hidden = defineComponent({ setup: () => () => null });
jest.doMock("@intentic/extension-ui", () => ({
    activeLocale: ref(`en`),
    appLink: (href: string) => ({ href }),
    Button: control,
    Checkbox: hidden,
    ConfirmDialog: hidden,
    formatDateTime: String,
    Icon: hidden,
    Notice: hidden,
    ProgressRing: hidden,
    ui: { textButton: (classes: string) => classes },
}));
jest.doMock("./i18n.js", () => ({ t: (key: string) => key }));
const { default: OnlyOfficeViewer } = await import("./OnlyOfficeViewer.vue");

const settings = new Map<string, ReturnType<IntenticApi[`settings`][`get`]>>();
const asked: { path: string; body: unknown }[] = [];
type Role = ReturnType<IntenticApi[`sandbox`][`role`]>;
let role: Role;
let result: OpenResult;
let kept = false;
let app: App | undefined;

beforeEach(() => {
    settings.clear();
    settings.set(`engine`, `browser`);
    asked.length = 0;
    role = `owner`;
    kept = false;
    result = { url: `https://office.example/editor?s=one`, session: `one`, engine: `browser` };
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            settings: unstubbed<IntenticApi[`settings`]>(`host.settings`, {
                get: (key) => settings.get(key),
                onDidChange: () => ({ dispose: () => undefined }),
            }),
            sandbox: unstubbed<IntenticApi[`sandbox`]>(`host.sandbox`, {
                role: () => role,
                previewAddress: async (url) => url,
            }),
            backend: unstubbed<IntenticApi[`backend`]>(`host.backend`, {
                request: async (path, init) => {
                    asked.push({ path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
                    const body = path === `open` ? result : { kept };
                    return new Response(JSON.stringify(`status` in body ? body.status : body), { status: `status` in body ? 409 : 200 });
                },
            }),
            links: page,
            // Only drawn, never read here: the links' own addresses are the host's to make.
            href: () => ``,
            navigate: () => undefined,
        }),
    );
});

const waits = { ...WAIT_MS };

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    Object.assign(WAIT_MS, waits);
});

const mount = (props: { path: string; agent?: string; readOnly?: boolean } = { path: `brief.docx` }): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp(OnlyOfficeViewer, props);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};
const framed = (element: HTMLElement): Promise<void> =>
    waitFor(async () => {
        expect(element.querySelectorAll(`iframe`)).toHaveLength(1);
        await nextTick();
    });
const opens = () => asked.filter((request) => request.path === `open`).map((request) => request.body);
// What the editor page in the viewer's frame says, from its own window and origin.
const pageSays = (element: HTMLElement, message: PageMessage): void => {
    window.dispatchEvent(
        new MessageEvent(`message`, { data: message, origin: `https://office.example`, source: element.querySelector(`iframe`)?.contentWindow ?? null }),
    );
};
// The wait laid over the frame, or in its place: the one element that says what the reader is waiting for.
const wait = (element: HTMLElement): Element | null => element.querySelector(`[role="status"]`);
const opening = { path: `brief.docx`, mode: `edit`, theme: `light`, engine: `browser`, lang: `en`, origin: window.location.origin };

describe(`while the editor loads`, () => {
    it(`offers a fresh start once the wait is long, and starts one`, async () => {
        WAIT_MS.text = 60_000;
        WAIT_MS.slow = 10;
        const element = mount();
        await framed(element);
        const first = element.querySelector(`iframe`);
        await waitFor(() => expect(wait(element)?.textContent).toContain(`onlyOfficeViewer.slowToOpen`));
        const retry = [...element.querySelectorAll(`button`)].find((button) => button.textContent === `onlyOfficeViewer.tryAgain`);
        WAIT_MS.slow = 60_000;
        retry?.click();
        await waitFor(() => expect(opens()).toHaveLength(2));
        await framed(element);
        expect(element.querySelector(`iframe`)).not.toBe(first);
        expect(first?.isConnected).toBe(false);
        expect(wait(element)?.textContent).not.toContain(`onlyOfficeViewer.slowToOpen`);
    });

    it(`says the document could not be opened, in place of the editor that failed, with a fresh start`, async () => {
        WAIT_MS.text = 60_000;
        const element = mount();
        await framed(element);
        pageSays(element, { channel: CHANNEL, type: `open-failed`, detail: `Conversion failed with code 89` });
        await waitFor(() => expect(wait(element)?.textContent).toContain(`onlyOfficeViewer.couldNotOpen`));
        expect(wait(element)?.textContent).toContain(`Conversion failed with code 89`);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent === `onlyOfficeViewer.tryAgain`)?.click();
        await waitFor(() => expect(opens()).toHaveLength(2));
        await waitFor(() => expect(wait(element)?.textContent).not.toContain(`onlyOfficeViewer.couldNotOpen`));
    });
});

it.each<[string, Role, Parameters<typeof mount>[0], object]>([
    [`the owner's document opens for editing`, `owner`, { path: `brief.docx` }, opening],
    [`and a maintainer's`, `maintainer`, { path: `brief.docx` }, opening],
    ...([`writer`, `collaborator`, `viewer`, `guest`] as const).map((who): [string, Role, { path: string }, object] => [`a ${who}'s is read-only`, who, { path: `brief.docx` }, { ...opening, mode: `view` }]),
    [`the host's protected file is read-only`, `owner`, { path: `brief.docx`, readOnly: true }, { ...opening, mode: `view` }],
    [`an agent's checkout is read-only`, `owner`, { path: `brief.docx`, agent: `agent-one` }, { ...opening, mode: `view`, agent: `agent-one` }],
])(`%s`, async (_what, as, props, asks) => {
    role = as;
    await framed(mount(props));
    expect(opens()).toEqual([asks]);
});

it(`reopens the next document directly for editing, with no remembered choice`, async () => {
    const props = ref({ path: `brief.docx`, readOnly: false });
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ setup: () => () => h(OnlyOfficeViewer, props.value) });
    app.directive(`tooltip`, {});
    app.mount(element);
    await framed(element);
    props.value = { path: `next.docx`, readOnly: false };
    await waitFor(() => expect(opens()).toHaveLength(2));
    await framed(element);
    expect(opens()).toEqual([opening, { ...opening, path: `next.docx` }]);
    props.value = { path: `next.docx`, readOnly: true };
    await waitFor(() => expect(opens()).toHaveLength(3));
    expect(opens()).toEqual([opening, { ...opening, path: `next.docx` }, { ...opening, path: `next.docx`, mode: `view` }]);
});

it(`offers original recovery only after a save actually kept an original`, async () => {
    const element = mount();
    await framed(element);
    pageSays(element, { channel: CHANNEL, type: `ready` });
    kept = true;
    const frame = element.querySelector(`iframe`);
    window.dispatchEvent(
        new MessageEvent(`message`, {
            data: { channel: CHANNEL, type: `saved`, path: `brief.docx` },
            origin: `https://office.example`,
            source: frame?.contentWindow,
        }),
    );
    await waitFor(() => expect(element.textContent).toContain(`onlyOfficeViewer.originalKept`));
    expect([...element.querySelectorAll(`button`)].map((button) => button.textContent)).toEqual([`onlyOfficeViewer.restoreOriginal`]);
    expect(asked.map((request) => request.path)).toEqual([`open`, `original?path=brief.docx`]);
});
