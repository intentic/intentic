// The Share panel's presses outlive it: a Create pressed before the sandbox said whether it can make a link waits for
// that answer in its run, so the panel closed meanwhile still makes the link and hands it to whoever asked; and a Save
// still in the air when the panel went answers its asker with the saved link (models/share-links/shareLinkAsk.ts).
import "@intentic/testing/dom";
import type { ShareLink, ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { activeSandboxScope, SANDBOX_SCOPE, type SandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../lib/queryPersistence";
import { answerShareLink, askShareLink, awaitShareLink, settleShareLink, shareLinkAsk } from "../../models/share-links/shareLinkAsk";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { forgetOperations } from "../../workbench/operations/operations";
import ShareLinkHost from "./ShareLinkHost.vue";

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
const scope: SandboxScope = {
    ...activeSandboxScope,
    rpc: fakeSandboxRpc({
        shareLinks: {
            list: () =>
                new Promise<ShareLinksList>((resolve) => {
                    answerList = resolve;
                }),
            create: async (input) => {
                created.push(input);
                return link(`made`);
            },
        },
        share: { list: async () => ({ shares: [] }) },
    }),
};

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
    app.provide(SANDBOX_SCOPE, scope);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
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
    answerList = undefined;
});

it(`makes a link pressed for before the sandbox answered, though the panel closed first, and hands it to the asker`, async () => {
    const asked = askShareLink({ source: { kind: `file`, path: `notes.md` } });
    await mount();
    await press(`Create link`);
    // Closed before the sleeping sandbox said whether it can make links.
    await press(`Cancel`);
    expect(shareLinkAsk.value).toBeUndefined();

    answerList?.({ available: true, links: [] });
    await settle();
    expect(created).toEqual([expect.objectContaining({ source: { kind: `file`, path: `notes.md` } })]);
    expect((await asked)?.id).toBe(`made`);
});

it(`makes nothing where the sandbox answers that it cannot, and the asker hears so`, async () => {
    const asked = askShareLink({ source: { kind: `file`, path: `notes.md` } });
    await mount();
    await press(`Create link`);
    await press(`Cancel`);
    answerList?.({ available: false, unavailable: `not-offered`, links: [] });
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
