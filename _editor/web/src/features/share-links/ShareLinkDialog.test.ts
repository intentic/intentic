// The Share panel's presses outlive it: a Create pressed before the sandbox said whether it can make a link waits for
// that answer in its run, so the panel closed meanwhile still makes the link and hands it to whoever asked; and a Save
// still in the air when the panel went answers its asker with the saved link (models/share-links/shareLinkAsk.ts).
// And how a thing is shared: Live from this sandbox (`public/`, a forwarded port, a link it keeps itself for a
// conversation) or a Snapshot, an app Live only.
import "@intentic/testing/dom";
import type { ShareLink, ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { answerShareLink, askAppShare, askShareLink, awaitShareLink, settleShareLink, shareLinkAsk } from "../../models/share-links/shareLinkAsk";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { forgetOperations } from "../../workbench/operations/operations";

const link = (id: string): ShareLink => ({
    id,
    title: `notes.md`,
    source: { kind: `file`, path: `notes.md` },
    access: { kind: `link` },
    url: `https://share.test/${id}`,
    state: `live`,
    createdAt: 1,
    updatedAt: 1,
    expiresAt: null,
    notify: false,
    bytes: 1,
    files: 1,
    views: 0,
    lastViewedAt: null,
    viewers: [],
});

// The sandbox asleep: its list answers only when the test says, and a link is made on the first ask.
let answerList: ((list: ShareLinksList) => void) | undefined;
const created: unknown[] = [];
const paged: unknown[] = [];
const published: unknown[] = [];
const forwarded: unknown[] = [];
const fakeRpc = fakeSandboxRpc({
    shareLinks: {
        list: () =>
            new Promise<ShareLinksList>((resolve) => {
                answerList = resolve;
            }),
        create: async (input) => {
            created.push(input);
            return { ...link(`made`), title: input.title, source: input.source, keptBy: input.keptBy };
        },
    },
    share: {
        list: async () => ({ shares: [] }),
        turns: async () => ({ turns: [] }),
        create: async (input) => {
            paged.push(input);
            return { id: `plan-1`, sharedAt: 1, messages: 2, url: `https://public.test/conversations/plan-1/`, ...input };
        },
    },
    public: {
        list: async () => ({ url: `https://public.test`, files: [] }),
        publish: async (input) => {
            published.push(input);
            return { path: `notes.md`, url: `https://public.test/notes.md` };
        },
    },
    ports: {
        list: async () => ({ ports: [] }),
        forward: async (input) => {
            forwarded.push(input);
            return { previewUrl: `https://port-5173.test` };
        },
    },
});
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the panel talks to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeRpc }));
const { default: ShareLinkHost } = await import("./ShareLinkHost.vue");

let app: App | undefined;
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 4; tick += 1) {
        await nextTick();
        await new Promise((resolve) => setTimeout(resolve));
    }
};
const mount = async (): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ShareLinkHost) });
    app.use(VueQueryPlugin, { queryClient });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    // A share made ends on a link to the list of everything shared.
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] }));
    app.mount(el);
    await settle();
};
const press = async (label: string): Promise<void> => {
    const button = [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((each) => each.textContent?.trim() === label);
    if (button === undefined) {
        throw new Error(`no ${label} on screen: ${document.body.textContent ?? ``}`);
    }
    button.click();
    await settle();
};

afterEach(() => {
    settleShareLink();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    forgetOperations();
    created.length = 0;
    paged.length = 0;
    published.length = 0;
    forwarded.length = 0;
    answerList = undefined;
});

// The sandbox has answered already: in a suite no read is let out (the sandbox is not "reachable"), so the answer is put
// where the read would have put it.
const answered = (list: ShareLinksList): void => {
    queryClient.setQueryData(rpcKey(`shareLinks.list`), list);
};

const CAN: ShareLinksList = { available: true, keepsHere: true, links: [] };

const way = (how: `live` | `snapshot`): HTMLButtonElement => {
    const row = document.body.querySelector<HTMLButtonElement>(`[data-choice="${how}"]`);
    if (row === null) {
        throw new Error(`no ${how} row on screen: ${document.body.textContent ?? ``}`);
    }
    return row;
};

describe(`how it is shared`, () => {
    it(`shares a file live once Live is picked: copied into public/, its address on screen`, async () => {
        answered(CAN);
        void askShareLink({ source: { kind: `file`, path: `docs/notes.md` } });
        await mount();
        expect(way(`snapshot`).getAttribute(`aria-checked`)).toBe(`true`);
        way(`live`).click();
        await settle();
        await press(`Share live`);
        expect(published).toEqual([{ path: `docs/notes.md` }]);
        expect(created).toEqual([]);
        expect(document.body.querySelector<HTMLInputElement>(`input[readonly]`)?.value ?? document.body.textContent).toContain(`https://public.test/notes.md`);
    });

    it(`offers Live alone where the sandbox can keep no snapshot, and never makes one`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: true, links: [] });
        void askShareLink({ source: { kind: `file`, path: `notes.md` } });
        await mount();
        expect(way(`snapshot`).disabled).toBe(true);
        expect(way(`live`).getAttribute(`aria-checked`)).toBe(`true`);
        await press(`Share live`);
        expect(published).toEqual([{ path: `notes.md` }]);
        expect(created).toEqual([]);
    });

    const CHAT = { source: { kind: `conversation`, conversationId: `c1`, detail: `messages` }, title: `Plan` } as const;

    it(`shares a conversation live as a link this sandbox keeps, asking all it can of who opens it and saying what it cannot`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: true, links: [] });
        const asked = askShareLink(CHAT);
        await mount();
        expect(way(`live`).getAttribute(`aria-checked`)).toBe(`true`);
        const invite = document.body.querySelector<HTMLButtonElement>(`[data-choice="invite"]`);
        expect(invite?.disabled).toBe(true);
        expect(invite?.textContent).toContain(`Only with a Snapshot.`);
        document.body.querySelector<HTMLButtonElement>(`[data-choice="password"]`)?.click();
        await settle();
        const field = document.body.querySelector<HTMLInputElement>(`input[type="password"]`);
        if (field === null) {
            throw new Error(`no password field on screen`);
        }
        field.value = `tulip-22`;
        field.dispatchEvent(new Event(`input`));
        await settle();
        await press(`Share live`);
        expect(created).toEqual([
            { source: CHAT.source, keptBy: `sandbox`, title: `Plan`, access: { kind: `password`, password: `tulip-22` }, expiry: `30d`, notify: false },
        ]);
        expect(document.body.textContent).toContain(`Opens only while this sandbox is on.`);
        await press(`Done`);
        expect((await asked)?.id).toBe(`made`);
    });

    it(`shares nothing where neither the platform nor this sandbox can keep the link, and says why`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: false, links: [] });
        void askShareLink(CHAT);
        await mount();
        expect(way(`live`).disabled).toBe(true);
        expect(way(`live`).textContent).toContain(`This sandbox has no public address yet.`);
        await press(`Share live`);
        expect(created).toEqual([]);
    });

    // compat(daemon<1.470.0): such a sandbox shares it as a page, open to anyone with the link.
    it(`shares a conversation live as a page on a sandbox that keeps no links, asking nothing it would not honour`, async () => {
        answered({ available: true, links: [] });
        void askShareLink(CHAT);
        await mount();
        way(`live`).click();
        await settle();
        expect(document.body.querySelector(`[data-choice="password"]`)).toBeNull();
        await press(`Share live`);
        expect(paged).toEqual([{ conversationId: `c1`, title: `Plan`, detail: `messages` }]);
        expect(created).toEqual([]);
        await press(`Done`);
    });

    it(`shares an app live only, forwarding its port`, async () => {
        answered(CAN);
        const asked = askAppShare({ title: `vite`, port: 5173 });
        await mount();
        expect(way(`snapshot`).disabled).toBe(true);
        await press(`Share live`);
        expect(forwarded).toEqual([{ port: 5173 }]);
        await press(`Done`);
        expect(await asked).toBeUndefined();
    });
});

it(`makes a link pressed for before the sandbox answered, though the panel closed first, and hands it to the asker`, async () => {
    const asked = askShareLink({ source: { kind: `file`, path: `notes.md` } });
    await mount();
    await press(`Create link`);
    // Closed before the sleeping sandbox said whether it can make links.
    await press(`Cancel`);
    expect(shareLinkAsk.value).toBeUndefined();

    answerList?.(CAN);
    await settle();
    expect(created).toEqual([expect.objectContaining({ source: { kind: `file`, path: `notes.md` } })]);
    expect((await asked)?.id).toBe(`made`);
});

// compat(daemon<1.470.0)
it(`makes nothing of a conversation pressed Live before the sandbox said it only makes a page open to anyone`, async () => {
    const asked = askShareLink({ source: { kind: `conversation`, conversationId: `c1`, detail: `messages` }, title: `Plan` });
    await mount();
    way(`live`).click();
    await settle();
    await press(`Share live`);
    await press(`Cancel`);
    answerList?.({ available: true, links: [] });
    await settle();
    expect([created, paged]).toEqual([[], []]);
    expect(await asked).toBeUndefined();
});

it(`makes nothing where the sandbox answers that it cannot, and the asker hears so`, async () => {
    const asked = askShareLink({ source: { kind: `file`, path: `notes.md` } });
    await mount();
    await press(`Create link`);
    await press(`Cancel`);
    answerList?.({ available: false, unavailable: `not-offered`, keepsHere: true, links: [] });
    await settle();
    expect(created).toEqual([]);
    expect(await asked).toBeUndefined();
});

describe(`a press answers its ask`, () => {
    it(`a Save that lands after its panel closed answers the asker with the saved link`, async () => {
        const asked = askShareLink({ id: `l1` });
        const ask = shareLinkAsk.value;
        awaitShareLink(ask);
        settleShareLink();
        let heard: ShareLink | undefined | `nothing yet` = `nothing yet`;
        void asked.then((answer) => (heard = answer));
        await settle();
        expect(heard).toBe(`nothing yet`);
        answerShareLink(ask, link(`l1`), true);
        expect((await asked)?.id).toBe(`l1`);
    });

    it(`a Save that lands with its panel up puts it away with the link; one that failed leaves it up`, async () => {
        const asked = askShareLink({ id: `l1` });
        const ask = shareLinkAsk.value;
        awaitShareLink(ask);
        answerShareLink(ask, undefined, true);
        expect(shareLinkAsk.value).toBe(ask);
        awaitShareLink(ask);
        answerShareLink(ask, link(`l1`), true);
        expect(shareLinkAsk.value).toBeUndefined();
        expect((await asked)?.id).toBe(`l1`);
    });
});
