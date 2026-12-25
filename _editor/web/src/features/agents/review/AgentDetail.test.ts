// What an agent's page puts in front on each form factor: its chat or its changes, and the one press that lands.
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import * as actualUi from "@intentic/ui";
import * as actualAgentActions from "../../../models/fleet/agentActions";
import * as actualNativeApp from "../../../app/environments/nativeApp";

const knobs = { mobile: true, query: {} as Record<string, string>, inApp: false, pending: [] as string[] };
// What the page asked the router for, read by the cases about where a press goes.
const routerCalls = { push: jest.fn(), replace: jest.fn() };

// The header's back link is a real RouterLink now, which needs a router this bare mount never installs.
// Every factory below is synchronous: a jest.mock factory runs in place, and awaiting inside one that replaces a
// module already in this file's graph never returns.
jest.doMock("vue-router", () => ({
    ...actualVueRouter,
    // `query` too: the page reads `?sandbox=`, and vue-router never produces a route object without one.
    // SAFETY: the two fields the page reads of its route; vue-router's full route object is not what is under test.
    useRoute: () => ({ params: { id: `agent-1` }, query: knobs.query }) as never,
    useRouter: () => routerCalls as never,
    RouterLink: RouterLinkStub as never,
}));

// Snapshotted before the mocks below replace their modules: a namespace is a live binding, and the real one is
// spread so a name anything in the graph imports is never missing.
const realUi = { ...actualUi };
const realAgentActions = { ...actualAgentActions };
const realNativeApp = { ...actualNativeApp };

jest.doMock("@intentic/ui", () => {
    const empty = (name: string) => defineComponent({ name, render: () => null });
    return {
        ...realUi,
        ui: { iconButton: () => `` },
        Modal: empty(`Modal`),
        Notice: empty(`Notice`),
        ResponsiveOverlay: empty(`ResponsiveOverlay`),
        useDevice: () => ({ mobile: ref(knobs.mobile) }),
    };
});

jest.doMock("../../chat/panel/ChatPanel.vue", () => ({ default: { render: () => null } }));
// The review's two asks of the page around it: the chat, and the whole screen for a diff.
jest.doMock("./AgentReviewPanel.vue", () => ({
    default: defineComponent({
        emits: [`chat`, `update:reading`],
        setup:
            (_props, { emit }) =>
            () =>
                h(`div`, [
                    h(`button`, { onClick: () => emit(`chat`) }, `Watch`),
                    h(`button`, { onClick: () => emit(`update:reading`, true) }, `Read a file`),
                ]),
    }),
}));
jest.doMock("../board/session/AgentSessionMenu.vue", () => ({ default: { render: () => null } }));
jest.doMock("../board/session/SessionChip.vue", () => ({ default: { render: () => null } }));
jest.doMock("../board/session/SessionIdentity.vue", () => ({ default: { render: () => null } }));
// The phone's chats sheet hangs off the title; a header test only cares that the title is its handle.
jest.doMock("../../chat/tabs/ChatSwitcherSheet.vue", () => ({ default: { render: () => null } }));

jest.doMock("../../../models/agent-status/agentStatus-meta", () => ({
    agentStandingMeta: () => ({ icon: `spinner`, spin: true, label: `Running`, class: `text-link` }),
    keptSeparate: () => false,
}));
jest.doMock("../../../models/agent-status/agentStatus-standing", () => ({
    unregistered: () => false,
    writingNow: () => true,
    blocked: () => false,
    turnInFlight: () => false,
}));

jest.doMock("../../../models/fleet/useAgents", () => {
    const agent = { id: `agent-1`, branch: `agent/agent-1`, status: `running`, title: `An agent` };
    return {
        useAgents: () => ({
            fleet: ref([agent]),
            archived: ref([]),
            refresh: jest.fn(async () => {}),
            loadArchived: jest.fn(async () => {}),
            open: jest.fn(),
            markSeen: jest.fn(),
            agentById: () => agent,
            rename: jest.fn(async () => {}),
        }),
    };
});

jest.doMock("../../../models/conversations/run/useChat", () => {
    return {
        useChat: () => ({
            conversations: ref([
                {
                    conversationId: `agent-1`,
                    title: ref(`An agent`),
                    turn: { streaming: ref(true) },
                    peek: ref(false),
                    unsent: ref(false),
                },
            ]),
            setActive: jest.fn(),
            closeTabs: jest.fn(),
            openConversation: jest.fn(),
            active: ref({ conversationId: `agent-1` }),
        }),
    };
});
// Stubbed strip (nothing open) so this mount skips standing up the whole tab store for a header test.
jest.doMock("../../../models/conversations/panel/useChat-strip", () => ({
    chatStrip: { value: { active: undefined, panes: [], tabs: [] } },
    draftsInTransit: { value: [] },
    chatPreviews: { value: {} },
    previewOf: () => undefined,
}));

jest.doMock("./useAgentChanges", () => {
    return {
        useAgentChanges: () => ({
            actionBusy: ref(false),
            actionError: ref(undefined),
            fixable: ref(0),
            pending: ref(knobs.pending),
            count: ref(0),
            loading: ref(false),
            land: jest.fn(),
            discard: jest.fn(),
            refresh: jest.fn(),
        }),
    };
});

jest.doMock("../../../models/fleet/agentActions", () => ({ ...realAgentActions, requestLandAgent: jest.fn(async () => {}), startAgent: jest.fn() }));
jest.doMock("../../../client/sandbox/useTier", () => ({ useTier: () => ({ canDrive: ref(true), canReview: ref(true), canShip: ref(true) }) }));
// Whether the page is the Android app's WebView, which the page reads once as it is set up.
jest.doMock("../../../app/environments/nativeApp", () => ({ ...realNativeApp, embedded: () => knobs.inApp }));

const { default: AgentDetail } = await import("./AgentDetail.vue");

let app: App | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    knobs.mobile = true;
    knobs.query = {};
    knobs.inApp = false;
    knobs.pending = [];
    routerCalls.push.mockClear();
    routerCalls.replace.mockClear();
});

const mountDetail = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(AgentDetail);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();
    return el;
};

// In the header on a desktop, under the review on a phone.
it(`draws the land press once on either form factor`, async () => {
    const presses = (within: Element | null): number =>
        [...(within?.querySelectorAll(`button`) ?? [])].filter((button) => button.textContent?.trim() === `Land now`).length;
    knobs.pending = [`src/a.ts`];
    knobs.mobile = false;
    const desktop = await mountDetail();
    expect(presses(desktop)).toBe(1);
    expect(presses(desktop.querySelector(`.view-header`))).toBe(1);
    app?.unmount();
    document.body.innerHTML = ``;

    knobs.mobile = true;
    knobs.query = { view: `changes` };
    const phone = await mountDetail();
    expect(presses(phone)).toBe(1);
    expect(presses(phone.querySelector(`.view-header`))).toBe(0);
});

// Which of a phone's two pages is in front: the one out of view is inert (SwipePages).
const pageInFront = (el: HTMLElement): string | undefined =>
    [...el.querySelectorAll<HTMLElement>(`[role="tabpanel"]`)].find((page) => !page.hasAttribute(`inert`))?.dataset[`page`];

// `?view=changes` names the review: a link to an agent's changes, and the Android app's way to show them alone.
it(`opens a phone on the agent's Changes when the address asks for them, and on its chat otherwise`, async () => {
    knobs.query = { view: `changes` };
    expect(pageInFront(await mountDetail())).toBe(`changes`);
    app?.unmount();
    knobs.query = {};
    expect(pageInFront(await mountDetail())).toBe(`chat`);
});

const pressed = async (el: HTMLElement, words: string): Promise<void> => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === words)!.click();
    await nextTick();
};

// Inside the Android app the conversation is the app's own screen, which this one stands over: there is no page of it to
// turn to and no way back drawn here. The review asking for the chat (a conflict being fixed there) asks the router,
// which hands it to the app (router/nativeHandoff.ts). Asked in the sandbox open, as the page names no frame here.
it(`inside the Android app, shows the changes alone, and leaves for the chat only when the review asks`, async () => {
    knobs.inApp = true;
    knobs.query = { view: `changes` };
    activeSandboxId.value = `sbx-1`;
    const el = await mountDetail();
    expect(pageInFront(el)).toBe(`changes`);
    expect(el.querySelector(`[aria-label="Back to agents"]`)).toBeNull();

    expect(el.querySelectorAll(`[role="tab"], [role="tabpanel"]`)).toHaveLength(1);

    await pressed(el, `Watch`);
    expect(routerCalls.push.mock.calls).toEqual([[`/s/sbx-1/agents/agent-1`]]);
    expect(pageInFront(el)).toBe(`changes`);
});

it(`gives a phone's open diff the whole screen, header and land press aside`, async () => {
    knobs.query = { view: `changes` };
    knobs.pending = [`src/a.ts`];
    const el = await mountDetail();
    await pressed(el, `Read a file`);
    expect(el.querySelector<HTMLElement>(`.view-header`)?.style.display).toBe(`none`);
    expect(el.textContent).not.toContain(`Land now`);
});

it(`outside the app keeps its way back to the board and turns to the chat in place`, async () => {
    knobs.query = { view: `changes` };
    const el = await mountDetail();
    expect(el.querySelector(`[aria-label="Back to agents"]`)).not.toBeNull();

    [...el.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)].find((tab) => tab.getAttribute(`aria-label`) === `Chat`)!.click();
    await nextTick();

    expect(routerCalls.push).not.toHaveBeenCalled();
    expect(pageInFront(el)).toBe(`chat`);
});
