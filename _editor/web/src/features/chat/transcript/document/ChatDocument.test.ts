import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { Page } from "@intentic/sandbox-contract/events/requests";
import { appDataScript, type AppEvent, type AppNeed } from "@intentic/sandbox-contract/text/document-app";
import { documentDataScript, documentPictureTag, type TypedDocument } from "@intentic/sandbox-contract/text/typed-document";
import { FakeWorker } from "@intentic/ui/testing";
import type { WorkerCallRequest } from "@intentic/ui/worker-call";
import { h, nextTick, reactive } from "vue";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { CHAT_SURFACE, type ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { mounting } from "../../../../testing/mounting";
import type { ModuleCall } from "./app/moduleRun";

// A document an agent showed, from its filed page to what its reader sees: this app's own controls, and the plain copy
// where the parts cannot be had.

const stored = new Map<string, string>();
jest.doMock("../../../../client/sandbox/sandboxClient", () => ({
    sandboxBlob: async (path: string) => {
        const text = stored.get(new URLSearchParams(path.slice(path.indexOf(`?`) + 1)).get(`path`) ?? ``);
        if (text === undefined) {
            throw new Error(`no such file`);
        }
        return new Blob([text]);
    },
}));
jest.doMock("../pages/ChatPageFrame.vue", () => ({ default: { inheritAttrs: false, render: () => `the plain copy` } }));
// The worker an app runs in, its module a function of this file's: what a real one answers is moduleRun.test.ts's.
let handle: (event: AppEvent) => object = () => ({ parts: [{ kind: `text`, markdown: `Running.` }] });
class AppWorker extends FakeWorker<ModuleCall, string> {
    override postMessage({ id, args }: WorkerCallRequest<ModuleCall>): void {
        queueMicrotask(() => this.respond({ id, result: `event` in args ? JSON.stringify(handle(JSON.parse(args.event) as AppEvent)) : `` }));
    }
}
const sandboxRaw = jest.fn(async (_key: string, _call?: object): Promise<object> => ({ ok: true }));
jest.doMock("../../../../client/sandbox/sandboxRaw", () => ({ sandboxRaw }));
const { default: ChatDocument } = await import("./ChatDocument.vue");

const mount = mounting();
const DOT = `data:image/png;base64,iVBORw0KGgo=`;
let files = 0;
const filed = (html: string): Page => {
    const path = `pages/c1/d${++files}.r0.html`;
    stored.set(path, html);
    return { id: `d${files}`, title: `The install hunt`, path, document: true };
};
const shown = (parts: TypedDocument["parts"], message?: (text: string) => void): HTMLElement =>
    mount(ChatDocument, { page: filed(`<h1>plain</h1>${documentDataScript({ parts })}`), message });
const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll(`button`)];

it(`draws each part with a control of this app's own, no frame and no markup of the writer's`, async () => {
    const element = shown([
        { kind: `text`, markdown: `Four times **faster**. <script>alert(1)</script><iframe src="https://x.dev"></iframe>` },
        { kind: `stats`, items: [{ label: `Failed`, value: `3`, tone: `bad` }] },
        { kind: `lines`, x: [`Aug 1`, `Aug 2`], series: [{ name: `Linux`, values: [168, 41] }] },
        {
            kind: `columns`,
            columns: [
                [{ kind: `bars`, items: [{ label: `Download`, value: 24 }] }],
                [{ kind: `facts`, items: [{ name: `Lockfile`, value: `9.4 MB` }] }],
            ],
        },
        { kind: `steps`, items: [{ title: `Warm the cache`, state: `doing` }] },
        { kind: `notice`, tone: `warning`, text: `One day is missing.` },
        {
            kind: `table`,
            columns: [{ name: `Package` }, { name: `Size`, unit: ` MB` }],
            rows: [
                [`esbuild`, 9.8],
                [`electron`, 98.4],
            ],
        },
    ]);
    await waitFor(() => expect(element.querySelector(`strong`)?.textContent).toBe(`faster`));
    for (const said of [`Failed`, `Download`, `9.4 MB`, `Warm the cache`, `One day is missing.`, `98.4 MB`]) {
        expect(element.textContent).toContain(said);
    }
    expect(element.querySelector(`svg[viewBox="0 0 100 100"] path`)?.getAttribute(`d`)).toMatch(/^M0\.000 .*L100\.000/);
    expect(element.querySelector(`script, iframe`)).toBeNull();
});

it(`orders its table by the column its reader presses`, async () => {
    const element = shown([
        {
            kind: `table`,
            columns: [{ name: `Package` }, { name: `Size` }],
            rows: [
                [`esbuild`, 9.8],
                [`electron`, 98.4],
            ],
        },
    ]);
    await waitFor(() => expect(buttons(element)).toHaveLength(2));
    buttons(element)[1]!.click();
    await nextTick();
    expect([...element.querySelectorAll(`tbody tr`)].map((row) => row.textContent?.trim())).toEqual([`electron98.4`, `esbuild9.8`]);
    expect(element.querySelectorAll(`th`)[1]?.getAttribute(`aria-sort`)).toBe(`descending`);
});

it(`puts an offered reply where its reader writes, and offers none where there is nowhere to`, async () => {
    const message = jest.fn((_text: string) => {});
    const parts: TypedDocument["parts"] = [
        { kind: `text`, markdown: `Done.` },
        { kind: `actions`, items: [{ label: `Drop them`, says: `Drop the build scripts.` }] },
    ];
    const element = shown(parts, message);
    await waitFor(() => expect(buttons(element)).toHaveLength(1));
    buttons(element)[0]!.click();
    expect(message.mock.calls).toEqual([[`Drop the build scripts.`]]);

    const alone = shown(parts);
    await waitFor(() => expect(alone.textContent).toContain(`Done.`));
    expect(buttons(alone)).toHaveLength(0);
});

it(`draws the pictures filed with it, and the words of one that was not there`, async () => {
    const document: TypedDocument = {
        parts: [
            { kind: `picture`, src: `picture:0`, alt: `Before` },
            { kind: `picture`, src: `picture:1`, alt: `After` },
        ],
    };
    const element = mount(ChatDocument, { page: filed(`${documentPictureTag(0, DOT, `Before`)}${documentDataScript(document)}`) });
    await waitFor(() => expect(element.querySelector(`img`)?.getAttribute(`src`)).toBe(DOT));
    expect(element.querySelectorAll(`img`)).toHaveLength(1);
    expect(element.textContent).toContain(`After`);
});

it(`shows the plain copy where a part is newer than this app, or the file cannot be read`, async () => {
    const newer = mount(ChatDocument, {
        page: filed(`<script type="application/json" id="intentic-document">{"parts":[{"kind":"hologram"}]}</script>`),
    });
    await waitFor(() => expect(newer.textContent).toBe(`the plain copy`));
    const missing = mount(ChatDocument, { page: { id: `gone`, title: `Gone`, path: `pages/c1/gone.r0.html`, document: true } });
    await waitFor(() => expect(missing.textContent).toBe(`the plain copy`));
});

it(`keeps the drawing before a redraw until the new one is there`, async () => {
    const props = reactive<{ page: Page }>({ page: filed(documentDataScript({ parts: [{ kind: `text`, markdown: `First.` }] })) });
    const drawn = mount({ render: () => h(ChatDocument, props) });
    await waitFor(() => expect(drawn.textContent).toContain(`First.`));
    props.page = filed(documentDataScript({ parts: [{ kind: `text`, markdown: `Second.` }] }));
    await nextTick();
    expect(drawn.textContent).toContain(`First.`);
    await waitFor(() => expect(drawn.textContent).toContain(`Second.`));
    expect(drawn.textContent).not.toContain(`First.`);
});

describe(`that is an app`, () => {
    const SURFACE: ChatSurface = { imageUrl: () => undefined, resultConversation: () => `c1`, files: () => ({ agent: `c1` }) };
    const NEEDS: readonly AppNeed[] = [{ write: `reports/install.txt` }, { site: `https://api.example.com` }];
    const appPage = (needs: readonly AppNeed[]): Page =>
        filed(`${documentDataScript({ parts: [{ kind: `text`, markdown: `First.` }] })}${appDataScript({ module: `AGFzbQ==`, needs: [...needs] })}`);
    const open = (page: Page, props: object = {}, surface = SURFACE): HTMLElement =>
        mount(ChatDocument, { page, ...props }, { provides: [{ key: CHAT_SURFACE, value: surface }] });
    const pressed = (element: HTMLElement, label: string): void =>
        buttons(element)
            .find(({ textContent }) => textContent?.trim() === label)!
            .click();
    const { Worker } = globalThis;
    beforeAll(() => {
        Object.assign(globalThis, { Worker: AppWorker });
        activeSandboxId.value = `sbx_1`;
    });
    afterAll(() => {
        Object.assign(globalThis, { Worker });
        activeSandboxId.value = undefined;
    });

    it(`asks for each thing it needs before it starts, gets the ones left ticked, and is not asked about again`, async () => {
        const told: AppEvent[] = [];
        handle = (event) => {
            told.push(event);
            return {
                parts: [
                    { kind: `buttons`, items: [{ id: `save`, label: `Save` }] },
                    { kind: `text`, markdown: event.event },
                ],
                ...(event.event === `press`
                    ? {
                          asks: [
                              { id: `a`, write: `reports/install.txt`, text: `41` },
                              { id: `b`, get: `https://api.example.com/` },
                          ],
                          keep: `41`,
                      }
                    : {}),
            };
        };
        const page = appPage(NEEDS);
        const element = open(page);
        await waitFor(() => expect(element.querySelectorAll(`input[type=checkbox]`)).toHaveLength(2));
        expect(element.textContent).toContain(`reports/install.txt`);
        expect(element.textContent).toContain(`First.`);
        expect(told).toHaveLength(0);

        element.querySelectorAll<HTMLInputElement>(`input[type=checkbox]`)[1]!.click();
        await nextTick();
        element.querySelector(`form`)!.dispatchEvent(new Event(`submit`, { cancelable: true }));
        await waitFor(() => expect(element.textContent).toContain(`start`));
        pressed(element, `Save`);
        await waitFor(() => expect(told).toHaveLength(4));
        expect(sandboxRaw).toHaveBeenCalledTimes(1);
        expect(told.map(({ now: _now, ...event }) => event)).toEqual([
            { event: `start`, allowed: [NEEDS[0]!], kept: null },
            { event: `press`, id: `save` },
            expect.objectContaining({ id: `b`, why: `not-allowed` }),
            { event: `answer`, id: `a`, text: `` },
        ]);

        mount.unmount();
        const again = open(page);
        await waitFor(() => expect(told).toHaveLength(5));
        expect(told[4]).toMatchObject({ event: `start`, allowed: [NEEDS[0]], kept: `41` });
        expect(again.querySelector(`form`)).toBeNull();
    });

    it(`keeps what is being typed until the app has answered it`, async () => {
        handle = (event) => ({
            parts: [
                {
                    kind: `fields`,
                    items: [{ type: `text`, id: `name`, label: `Name`, value: event.event === `change` ? String(event.value).toUpperCase() : `` }],
                },
            ],
        });
        const element = open(appPage([]));
        const field = await waitFor(() => element.querySelector<HTMLInputElement>(`input[type=text]`) ?? Promise.reject(new Error(`no field`)));
        await waitFor(() => expect(field.disabled).toBe(false));
        field.value = `ab`;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
        expect(field.value).toBe(`ab`);
        await waitFor(() => expect(field.value).toBe(`AB`));
    });

    it(`leaves a number as it is typed until its field is left`, async () => {
        handle = (event) => ({
            parts: [
                {
                    kind: `fields`,
                    items: [{ type: `number`, id: `runs`, label: `Runs`, value: event.event === `change` ? Number(event.value) : 212 }],
                },
            ],
        });
        const element = open(appPage([]));
        const field = await waitFor(() => element.querySelector<HTMLInputElement>(`input[type=number]`) ?? Promise.reject(new Error(`no field`)));
        field.value = ``;
        field.dispatchEvent(new Event(`input`));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(field.value).toBe(``);
        field.dispatchEvent(new Event(`blur`));
        await waitFor(() => expect(field.value).toBe(`0`));
    });

    it(`says it stopped, starts again, and hands its writer the reason`, async () => {
        handle = () => ({ parts: [{ kind: `picture`, src: `https://evil.dev/?said=secret`, alt: `A chart` }] });
        const message = jest.fn((_text: string) => {});
        const element = open(appPage([]), { message });
        await waitFor(() => expect(element.querySelector(`[role=alert]`)?.textContent ?? ``).toContain(`data:image`));
        expect(element.querySelector(`img`)).toBeNull();
        pressed(element, `Ask to fix`);
        expect(message.mock.calls[0]?.[0]).toContain(`not a picture given whole`);
        handle = () => ({ parts: [{ kind: `text`, markdown: `Running.` }] });
        pressed(element, `Start again`);
        await waitFor(() => expect(element.textContent).toContain(`Running.`));
        expect(element.querySelector(`[role=alert]`)).toBeNull();
    });

    it(`only shows its first screen where its reader has no workspace`, async () => {
        const start = jest.fn(() => ({ parts: [] }));
        handle = start;
        const element = open(appPage(NEEDS), {}, { imageUrl: () => undefined });
        await waitFor(() => expect(element.textContent?.trim()).toBe(`First.`));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(start).not.toHaveBeenCalled();
        expect(element.querySelector(`form`)).toBeNull();
    });
});
