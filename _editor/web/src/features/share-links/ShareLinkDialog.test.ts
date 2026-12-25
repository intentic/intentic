// The Share panel's presses outlive it: a Create pressed before the sandbox said whether it can make a link waits for
// that answer in its run, so the panel closed meanwhile still makes the link and hands it to whoever asked; and a Save
// still in the air when the panel went answers its asker with the saved link (models/share-links/shareLinkAsk.ts).
// And how a thing is shared: Live from this sandbox (`public/`, a forwarded port, a link it keeps itself for a
// conversation) or a Snapshot, an app Live only.
import "@intentic/testing/dom";
import type { ShareLink, ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { answerShareLink, askAppShare, askShareLink, awaitShareLink, settleShareLink, shareLinkAsk } from "../../models/share-links/shareLinkAsk";
import { mounting } from "../../testing/mounting";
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
const made: { created: unknown[]; paged: unknown[]; published: unknown[]; forwarded: unknown[] } = { created: [], paged: [], published: [], forwarded: [] };
const NOTHING = structuredClone(made);
const fakeRpc = fakeSandboxRpc({
    shareLinks: {
        list: () =>
            new Promise<ShareLinksList>((resolve) => {
                answerList = resolve;
            }),
        create: async (input) => {
            made.created.push(input);
            return { ...link(`made`), title: input.title, source: input.source, keptBy: input.keptBy };
        },
    },
    share: {
        list: async () => ({ shares: [] }),
        turns: async () => ({ turns: [] }),
        create: async (input) => {
            made.paged.push(input);
            return { id: `plan-1`, sharedAt: 1, messages: 2, url: `https://public.test/conversations/plan-1/`, ...input };
        },
    },
    public: {
        list: async () => ({ url: `https://public.test`, files: [] }),
        publish: async (input) => {
            made.published.push(input);
            return { path: `notes.md`, url: `https://public.test/notes.md` };
        },
    },
    ports: {
        list: async () => ({ ports: [] }),
        forward: async (input) => {
            made.forwarded.push(input);
            return { previewUrl: `https://port-5173.test` };
        },
    },
});
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the panel talks to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeRpc }));
const { default: ShareLinkHost } = await import("./ShareLinkHost.vue");

const mounted = mounting();
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 4; tick += 1) {
        await nextTick();
        await new Promise((resolve) => setTimeout(resolve));
    }
};
const mount = async (): Promise<void> => {
    // A share made ends on a link to the list of everything shared.
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] });
    mounted(ShareLinkHost, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient }).use(PrimeVue).use(router)] });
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
    queryClient.clear();
    forgetOperations();
    Object.assign(made, structuredClone(NOTHING));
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
        way(`live`).click();
        await settle();
        await press(`Share live`);
        expect(made).toEqual({ ...NOTHING, published: [{ path: `docs/notes.md` }] });
        expect(document.body.querySelector<HTMLInputElement>(`input[readonly]`)?.value ?? document.body.textContent).toContain(`https://public.test/notes.md`);
    });

    it(`offers Live alone where the sandbox can keep no snapshot`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: true, links: [] });
        void askShareLink({ source: { kind: `file`, path: `notes.md` } });
        await mount();
        expect(way(`snapshot`).disabled).toBe(true);
        expect(way(`live`).getAttribute(`aria-checked`)).toBe(`true`);
    });

    const CHAT = { source: { kind: `conversation`, conversationId: `c1`, detail: `messages` }, title: `Plan` } as const;

    it(`shares a conversation live as a link this sandbox keeps, behind the password asked for`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: true, links: [] });
        const asked = askShareLink(CHAT);
        await mount();
        expect(document.body.querySelector<HTMLButtonElement>(`[data-choice="invite"]`)?.disabled).toBe(true);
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
        const access = { kind: `password`, password: `tulip-22` };
        expect(made).toEqual({ ...NOTHING, created: [{ source: CHAT.source, keptBy: `sandbox`, title: `Plan`, access, expiry: `30d`, notify: false }] });
        await press(`Done`);
        expect((await asked)?.id).toBe(`made`);
    });

    it(`shares nothing where neither the platform nor this sandbox can keep the link`, async () => {
        answered({ available: false, unavailable: `no-platform`, keepsHere: false, links: [] });
        void askShareLink(CHAT);
        await mount();
        expect(way(`live`).disabled).toBe(true);
        await press(`Share live`);
        expect(made).toEqual(NOTHING);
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
        expect(made).toEqual({ ...NOTHING, paged: [{ conversationId: `c1`, title: `Plan`, detail: `messages` }] });
    });

    it(`shares an app live only, forwarding its port`, async () => {
        answered(CAN);
        const asked = askAppShare({ title: `vite`, port: 5173 });
        await mount();
        expect(way(`snapshot`).disabled).toBe(true);
        await press(`Share live`);
        expect(made).toEqual({ ...NOTHING, forwarded: [{ port: 5173 }] });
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
    expect(made).toEqual({ ...NOTHING, created: [expect.objectContaining({ source: { kind: `file`, path: `notes.md` } })] });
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
    expect(made).toEqual(NOTHING);
    expect(await asked).toBeUndefined();
});

it(`answers the asker of a Save only once it lands, whether its panel closed first or a try failed`, async () => {
    const closed = askShareLink({ id: `l1` });
    const first = shareLinkAsk.value;
    awaitShareLink(first);
    settleShareLink();
    let heard = false;
    void closed.then(() => (heard = true));
    await settle();
    expect(heard).toBe(false);
    answerShareLink(first, link(`l1`), true);
    expect((await closed)?.id).toBe(`l1`);

    const open = askShareLink({ id: `l2` });
    const second = shareLinkAsk.value;
    awaitShareLink(second);
    answerShareLink(second, undefined, true);
    expect(shareLinkAsk.value).toBe(second);
    awaitShareLink(second);
    answerShareLink(second, link(`l2`), true);
    expect(shareLinkAsk.value).toBeUndefined();
    expect((await open)?.id).toBe(`l2`);
});
