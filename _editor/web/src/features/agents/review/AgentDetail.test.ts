// jsdom pins what the header row is allowed to hold, per two measured failures: a longer status word squeezed the
// title (fixed by hiding words below @md), and at 390px a worded Chat | Changes switch left no room for the title. The
// switch rides the header again only as two glyphs of fixed width, never words. Asserted structurally, not just as
// "present somewhere".
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
// The threshold the review's wait line waits for, read from where it's defined rather than restated as a number here.
import { REVEAL_DELAY_MS } from "@intentic/ui/loading-reveal";
import * as actualVueRouter from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { adoptSandboxMode } from "../../../app/useAudience";
import * as actualUi from "@intentic/ui";
import * as actualAgentActions from "../../../models/fleet/agentActions";
import * as actualNativeApp from "../../../app/environments/nativeApp";

// What the second test turns: the form factor (a desktop page is the review, where a phone's is the chat) and whether
// either half of the fleet has answered for this id yet. Defaults are the first test's world, restored after each.
const { knobs } = { knobs: { mobile: true, known: true, query: {} as Record<string, string>, inApp: false, pending: [] as string[] } };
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
jest.doMock("./AgentReviewPanel.vue", () => ({ default: { render: () => null } }));
jest.doMock("../board/session/AgentSessionMenu.vue", () => ({ default: { render: () => null } }));
jest.doMock("../board/session/SessionChip.vue", () => ({ default: { render: () => null } }));
jest.doMock("../board/session/SessionIdentity.vue", () => ({ default: { render: () => null } }));
// The phone's chats sheet hangs off the title; a header test only cares that the title is its handle.
jest.doMock("../../chat/tabs/ChatSwitcherSheet.vue", () => ({ default: { render: () => null } }));

jest.doMock("../../../models/agent-status/agentStatus-meta", () => ({
    agentStatusMeta: () => ({ icon: `spinner`, spin: true, label: `Running`, class: `text-link` }),
}));
jest.doMock("../../../models/agent-status/agentStatus-standing", () => ({
    unregistered: () => false,
    writingNow: () => true,
    blocked: () => false,
    turnInFlight: () => false,
}));

jest.doMock("../../../models/fleet/useAgents", () => {
    const agent = { id: `agent-1`, branch: `agent/agent-1`, status: `running`, title: `Readable mobile title` };
    return {
        useAgents: () => ({
            fleet: ref(knobs.known ? [agent] : []),
            archived: ref([]),
            // An unknown id is asked about once and the page waits on the answer, so this read is the one left hanging.
            refresh: jest.fn(() => (knobs.known ? Promise.resolve() : new Promise<void>(() => {}))),
            loadArchived: jest.fn(async () => {}),
            open: jest.fn(),
            markSeen: jest.fn(),
            agentById: () => (knobs.known ? agent : undefined),
            rename: jest.fn(async () => {}),
        }),
    };
});

jest.doMock("../../../models/conversations/run/useChat", () => {
    return {
        useChat: () => ({
            // `peek`/`unsent` are what the phone's focus-leave sweep checks (AgentDetail.sweepPeek); this agent is one
            // the
            // reader walked into, not merely glanced at.
            // Empty for an id nothing has answered for: a tab would name the agent the header is still waiting on.
            conversations: ref(
                knobs.known
                    ? [
                          {
                              conversationId: `agent-1`,
                              title: ref(`Readable mobile title`),
                              streaming: ref(true),
                              // What the review reads of the chat beside it (AgentDetail `streaming`), drawn once it is in front.
                              turn: { streaming: ref(true) },
                              peek: ref(false),
                              unsent: ref(false),
                          },
                      ]
                    : [],
            ),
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
    knobs.known = true;
    knobs.query = {};
    knobs.inApp = false;
    knobs.pending = [];
    adoptSandboxMode(undefined);
    routerCalls.push.mockClear();
    routerCalls.replace.mockClear();
    // Only the wait test fakes them; left on, they would freeze every timer after it.
    jest.useRealTimers();
});

it(`keeps a mobile running agent's title slot: the view switch is two glyphs, and only the status words compact`, async () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(AgentDetail);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();

    const header = el.querySelector<HTMLElement>(`.view-header`)!;
    // On a phone the title is the chats sheet's handle: a button taking the row's leftover width, the name truncating inside it.
    const title = header.querySelector<HTMLElement>(`button[aria-expanded]`)!;
    const name = title.querySelector<HTMLElement>(`span.truncate`)!;
    const status = header.querySelector<HTMLElement>(`[aria-label="Running"]`)!;
    const words = [...status.querySelectorAll(`span`)].find((node) => node.textContent === `Running`)!;

    // The switch rides the header at a fixed width, glyphs only (nothing to land here, so no count either): no word in it
    // can grow and take the title's room. The row of tabs it replaced is gone.
    const views = header.querySelector<HTMLElement>(`[role="tablist"]`)!;
    expect(views.classList).toContain(`shrink-0`);
    expect([...views.querySelectorAll(`[role="tab"]`)].map((tab) => tab.getAttribute(`aria-label`))).toEqual([`Chat`, `Changes`]);
    expect(views.textContent?.trim()).toBe(``);
    expect(el.querySelectorAll(`[role="tablist"]`)).toHaveLength(1);
    expect(name.textContent).toBe(`Readable mobile title`);
    expect(title.classList).toContain(`flex-1`);
    // Rename and the session chip left the row for the session menu; nothing but the title, its status and the menu remain.
    expect(header.querySelector(`[aria-label="Rename agent"]`)).toBeNull();
    expect(words.classList).toContain(`hidden`);
    expect(words.classList).toContain(`@md:inline`);
    expect(status.getAttribute(`aria-label`)).toBe(`Running`);
});

// Opening a review by URL (a bookmark, a reload, a link from another sandbox) reaches this page before the roster has
// answered for the id. That used to be a header reading "Agent" over an empty pane, which is what a real agent that
// changed nothing looks like; now the page holds the shape of what it is about to show.
it(`holds the header's places and the review's shape while the fleet is still being asked about the id`, async () => {
    knobs.mobile = false;
    knobs.known = false;
    jest.useFakeTimers();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(AgentDetail);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();

    // The header keeps a bar where the name and the status will be from the first frame, and never prints the word
    // "Agent" as a stand-in. Under the reveal delay the review below still reads as immediate, so it draws nothing.
    const header = el.querySelector<HTMLElement>(`.view-header`)!;
    expect(header.querySelectorAll(`.skeleton`).length).toBe(2);
    expect(header.textContent).not.toContain(`Agent`);
    expect(el.querySelector(`[role="status"]`)).toBeNull();

    jest.advanceTimersByTime(REVEAL_DELAY_MS);
    await nextTick();

    // And the pane below is the review's frame with one line in it, instead of the empty screen it used to be, and
    // instead of the last review seen replayed as bars: another agent's files say nothing about this one's.
    const status = el.querySelector(`[role="status"]`)!;
    expect(status.textContent).toContain(`Opening this agent's review…`);
    expect(status.closest(`aside`)).not.toBeNull();
    expect(el.querySelectorAll(`.skeleton`)).toHaveLength(2);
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

// The review is the same page however the sandbox runs, its press included: in the header on a desktop, under the review
// on a phone.
it.each([
    [`hands-on`, `Land now`],
    [`hands-off`, `Accept`],
] as const)(`keeps the land press in one place on a %s sandbox`, async (mode, word) => {
    const presses = (within: Element | null): number =>
        [...(within?.querySelectorAll(`button`) ?? [])].filter((button) => button.textContent?.trim() === word).length;
    adoptSandboxMode(mode);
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

// Inside the Android app the conversation is the app's own screen: turning to the chat asks the router for it, which
// hands it to the app (router/nativeHandoff.ts), and this page stays on the changes it was opened for, with no way back
// of its own. Asked in the sandbox open, as the page names no frame here.
it(`inside the Android app, turns to the agent's chat by asking the router for it, staying on the changes`, async () => {
    knobs.inApp = true;
    knobs.query = { view: `changes` };
    activeSandboxId.value = `sbx-1`;
    const el = await mountDetail();
    expect(pageInFront(el)).toBe(`changes`);
    expect(el.querySelector(`[aria-label="Back to agents"]`)).toBeNull();

    const chatTab = [...el.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)].find((tab) => tab.getAttribute(`aria-label`) === `Chat`)!;
    chatTab.click();
    await nextTick();

    expect(routerCalls.push.mock.calls).toEqual([[`/s/sbx-1/agents/agent-1`]]);
    expect(pageInFront(el)).toBe(`changes`);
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
