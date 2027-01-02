import { installUi } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { effectScope, nextTick } from "vue";
import type { ProcedureInput } from "../../../../client/sandbox/sandboxRpc";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { queryClient } from "../../../../lib/queryPersistence";
import { draftConversation, reveal } from "../../../../models/conversations/panel/useChat-reveal";
import { useChat } from "../../../../models/conversations/run/useChat";
import { setAgents } from "../../../../models/fleet/useAgents-registry";
import { settleShareLink, shareLinkAsk } from "../../../../models/share-links/shareLinkAsk";
import { router } from "../../../../router/index";
import { mounting } from "../../../../testing/mounting";
import { runningTurn } from "../../../../testing/runningTurn";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import ChatTabs from "../ChatTabs.vue";
import { startChatTabCommands } from "../chatTabCommands";
import { agent, freshChat, open, openDrafts } from "../../../../testing/mountedChatList";

// The chat bar and the sheet it drops, through the real mounted component: which chat a close, a menu row or the bar's
// rename acts on, which rows are off, and that no close asks or stops an agent.

const list = jest.fn(async (_input: ProcedureInput<`sessions.list`>) => ({
    sessions: [
        { id: `s-open`, title: `Already open here`, updatedAt: 1_700_000_000_000 },
        { id: `s-past`, title: `Release notes draft`, updatedAt: 1_700_000_000_000 },
    ],
}));
// Spread before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ sessions: { list }, agents: { seen: async () => ({}) as never } }) }));

freshChat();
const mount = mounting();
const scope = effectScope(true);
const popOut = jest.fn(() => null);
const opened = jest.fn<(id: string) => void>();
let strip: HTMLElement;

// A hidden overlay is torn down on a timer, so the menu before this one is gone only after a macrotask.
const flush = async (): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

beforeAll(() => {
    // The chat's other commands are a runner's, and a menu row teaches its command's chord.
    scope.run(startChatTabCommands);
    window.open = popOut;
});
afterAll(() => scope.stop());

beforeEach(async () => {
    popOut.mockClear();
    opened.mockClear();
    strip = mount(ChatTabs, { onClose: useChat().closeTabs, onOpen: opened }, { plugins: [(app) => app.use(router).use(VueQueryPlugin, { queryClient }), installUi] });
    // The cards are in the sheet the header drops.
    strip.querySelector<HTMLElement>(`[data-chat-switcher]`)!.click();
    await flush();
});

const card = (id: string): HTMLElement => strip.querySelector<HTMLElement>(`[data-chat-tab="${id}"]`)!;
const openIds = (): string[] => useChat().conversations.value.map((chat) => chat.conversationId);
// Card menus are <ContextMenu>s (teleported to the document); the switcher's own verbs sit inside the sheet, under
// `data-chat-bar-menu`, and must not be mistaken for a card's menu rows while the sheet is open.
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`.p-contextmenu .p-contextmenu-item`)];
const labelOf = (item: HTMLElement): string => item.querySelector(`a > span.flex-1`)?.textContent?.trim() ?? ``;
const row = (label: string): HTMLElement => rows().find((item) => labelOf(item) === label)!;
// The card menu's strip, each a button over its rows.
const quick = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`.p-contextmenu [data-menu-quick] button`)];
const offered = (): string[] => [...quick().map((press) => press.textContent?.trim() ?? ``), ...rows().map(labelOf).filter((label) => label !== ``)];
const choose = async (label: string): Promise<void> => {
    (quick().find((press) => press.textContent?.trim() === label) ?? row(label).querySelector(`a`)!).click();
    await flush();
};

// The switcher menu's foot: the strip of labelled glyphs first, then the action rows.
const barMenuRoot = (): HTMLElement | null => strip.querySelector<HTMLElement>(`[data-chat-bar-menu]`);
const barStrip = (): HTMLElement[] => [...(barMenuRoot()?.querySelectorAll<HTMLElement>(`[data-menu-quick] button`) ?? [])];
const barRows = (): HTMLElement[] =>
    [...(barMenuRoot()?.querySelectorAll<HTMLElement>(`button`) ?? [])].filter((button) => button.closest(`[data-menu-quick]`) === null);
const barRowLabel = (button: HTMLElement): string => button.querySelector(`span`)?.textContent?.trim() ?? ``;
const barOffered = (): string[] => [
    ...barStrip().map((press) => press.textContent?.trim() ?? ``),
    ...barRows().map(barRowLabel),
];
const openBarMenu = async (): Promise<void> => {
    if (barMenuRoot() === null) {
        strip.querySelector<HTMLElement>(`[data-chat-switcher]`)!.click();
        await flush();
    }
};
const chooseBar = async (label: string): Promise<void> => {
    const target = barStrip().find((press) => press.textContent?.trim() === label) ?? barRows().find((button) => barRowLabel(button) === label);
    expect(target).not.toBeUndefined();
    target?.click();
    await flush();
};
// The rows behind another, which PrimeVue draws once it is opened.
const unfold = async (label: string): Promise<void> => {
    row(label).querySelector(`a`)!.click();
    await flush();
};
const MORE = t(`chat.chatTabList.closeMore`);
const mouse = async (target: Element, type: string, more: MouseEventInit = {}): Promise<Event> => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...more });
    target.dispatchEvent(event);
    await flush();
    return event;
};
const menuOn = (id: string): Promise<Event> => mouse(card(id), `contextmenu`);

it.each([
    [`its ×`, (tab: HTMLElement) => mouse(tab.querySelector(`[aria-label="Close chat"]`)!, `click`)],
    [`a middle-click`, (tab: HTMLElement) => mouse(tab, `auxclick`, { button: 1 })],
])(`closes a card from %s without selecting it on the way`, async (_name, press) => {
    const [a, b, c] = openDrafts(3) as [string, string, string];
    useChat().setActive(a);
    await flush();
    await press(card(c));
    expect([openIds(), useChat().activeId.value]).toEqual([[a, b], a]);
});

it(`leaves the last open chat alone on a middle-click`, async () => {
    const ids = openDrafts(1);
    await flush();
    await mouse(card(ids[0]!), `auxclick`, { button: 1 });
    expect(openIds()).toEqual(ids);
});

it(`closes the set the right-clicked card names, not the active one's, and offers no close with nothing to take`, async () => {
    const [a, b, c, d] = openDrafts(4) as [string, string, string, string];
    await flush();
    await menuOn(d);
    await unfold(MORE);
    expect(offered()).not.toContain(`Close to the Right`);
    expect(offered()).toContain(`Close Others`);
    // A draft nobody sent has nothing to share.
    expect(offered()).not.toContain(`Share`);
    await menuOn(b);
    await unfold(MORE);
    // The rows teach their chords, the shell-wide tab family's.
    expect(row(`Close All`).querySelector(`kbd`)?.textContent).toBe(`Ctrl+Shift+Backspace`);
    await choose(`Close to the Right`);
    expect([openIds(), useChat().activeId.value]).toEqual([[a, b], b]);
    expect(openIds()).not.toContain(c);
    await menuOn(a);
    await unfold(MORE);
    await choose(`Close Others`);
    expect([openIds(), useChat().activeId.value]).toEqual([[a], a]);
    await menuOn(a);
    expect(offered()).toContain(`Close`);
    expect(offered()).not.toContain(MORE);
});

// Closing detaches from the turn, it does not stop it, so there is nothing to confirm.
it(`closes past a running agent with no confirm`, async () => {
    const [a] = openDrafts(2) as [string, string];
    runningTurn(useChat().active.value.turn);
    await flush();
    await menuOn(a);
    await unfold(MORE);
    await choose(`Close Others`);
    expect([document.querySelector(`.p-dialog`), openIds()]).toEqual([null, [a]]);
});

it(`closes every finished chat and leaves the working ones, and is no row when nothing has finished`, async () => {
    const [a, b, c, d] = openDrafts(4) as [string, string, string, string];
    const chats = useChat().conversations.value;
    // Two are done (a plain chat with a transcript and no live turn); of the others one is a draft and one is mid-turn.
    for (const chat of [chats[0]!, chats[2]!]) {
        chat.isolated.value = false;
        chat.registered.value = true;
        chat.transcript.restoreMessages([{ role: `user`, text: `do the thing` }, { role: `assistant`, text: `done` }]);
    }
    runningTurn(chats[3]!.turn);
    await flush();
    expect(openIds()).toEqual([a, b, c, d]);
    await openBarMenu();
    await chooseBar(`Close Finished`);
    expect(openIds()).toEqual([b, d]);
    expect(barMenuRoot()).toBeNull(); // A verb pressed closes the sheet behind it.
    await openBarMenu();
    expect(barOffered()).not.toContain(`Close Finished`);
});

it(`reopens the chat closed last, words included, until nothing is left to reopen`, async () => {
    const [a, b] = openDrafts(2) as [string, string];
    await flush();
    await menuOn(a);
    await choose(`Close`);
    expect(openIds()).toEqual([b]);
    await openBarMenu();
    await chooseBar(`Reopen closed chat`);
    expect([useChat().activeId.value, useChat().active.value.draft.value]).toEqual([a, `words 0`]);
    expect(barMenuRoot()).toBeNull();
    await openBarMenu();
    expect(barOffered()).not.toContain(`Reopen closed chat`);
});

// The bar's verbs live in the switcher menu on left click; right-click on the bar's chrome opens that same one rather than
// a second menu, and never pops the chat out (which is the corner button's alone).
it(`opens one menu on left and right click of the switcher, and pops the chat out only from its button`, async () => {
    const ids = openDrafts(2);
    await flush();
    // beforeEach left the switcher open from its left click.
    expect(barMenuRoot()).not.toBeNull();
    await mouse(strip.querySelector(`[data-chat-switcher]`)!, `click`);
    expect(barMenuRoot()).toBeNull();
    const pressed = await mouse(strip.querySelector(`[data-chat-switcher]`)!, `contextmenu`);
    expect([pressed.defaultPrevented, barMenuRoot() !== null]).toEqual([true, true]);
    expect(document.querySelector(`.p-contextmenu`)).toBeNull();

    await mouse(strip.querySelector(`[aria-label="Move chat into new window"]`)!, `click`);
    expect(popOut).toHaveBeenCalledTimes(1);
    await openBarMenu();
    await chooseBar(`Close All`);
    // One fresh chat, never an empty bar.
    expect(openIds()).toHaveLength(1);
    expect(ids).not.toContain(openIds()[0]);
});

it(`lays the bar's verbs out like an agent menu: a strip of Rename and Share above rows with their chords`, async () => {
    setAgents([agent(`ready-1`, { title: `ship the parser`, status: `ready`, branch: `agent/ready-1` })], 1_000_000);
    open(`ready-1`);
    await flush();
    await openBarMenu();
    expect(barStrip().map((press) => press.textContent?.trim())).toEqual([`Rename`, `Share`]);
    expect(barOffered()).toEqual([`Rename`, `Share`, `Close All`, `Tuck chat away`]);
    const closeAll = barRows().find((button) => barRowLabel(button) === `Close All`)!;
    expect(closeAll.querySelector(`kbd`)?.textContent).toBe(`Ctrl+Shift+Backspace`);
});

// The row offers what the agent's board card does (models/fleet/presses/agentMenu.ts), and the switcher menu shares the chat
// being read.
it(`offers a ready agent's land from its chat, and shares the chat being read from the switcher menu`, async () => {
    setAgents([agent(`ready-1`, { title: `ship the parser`, status: `ready`, branch: `agent/ready-1`, diff: { files: 2, insertions: 10, deletions: 1 } })], 1_000_000);
    open(`ready-1`);
    await flush();
    await menuOn(`ready-1`);
    const order = [`Rename`, `Share`, `Copy name`, `Close`, `Apply now`];
    expect(offered().filter((label) => order.includes(label))).toEqual(order);
    // Dismiss the card's menu (and the sheet under it, which openBarMenu opens afresh).
    await mouse(document.body, `pointerdown`);
    expect(document.querySelector(`.p-contextmenu`)).toBeNull();
    await openBarMenu();
    await chooseBar(`Share`);
    expect(shareLinkAsk.value?.target).toEqual({ source: { kind: `conversation`, conversationId: `ready-1`, detail: `messages` }, title: `ship the parser` });
    expect(barMenuRoot()).toBeNull();
    settleShareLink();
});

// Regression: a summons from another window switches the active chat without blurring the field, so the name landed on
// whichever chat had since become active.
it(`renames the chat being read from the switcher menu, and closes the field when another window switches the chat under it`, async () => {
    openDrafts(1);
    const field = (): Element | null => strip.querySelector(`input[aria-label="Chat title"]`);
    await openBarMenu();
    await chooseBar(`Rename`);
    expect(field()).not.toBeNull();
    expect(barMenuRoot()).toBeNull(); // The sheet closes so its field on the bar stands uncovered.
    const summoned = draftConversation();
    reveal({ verb: `show`, entries: [summoned], focus: summoned.conversationId, caret: false });
    await flush();
    expect(field()).toBeNull();
});

it(`lists past chats under the open ones, without one already open, and closes the sheet behind the one picked`, async () => {
    useChat().active.value.session.value = { id: `s-open`, provider: `claude`, account: undefined, harness: `native` };
    await flush();
    expect(strip.textContent).not.toContain(`Already open here`);
    [...strip.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Release notes draft`))!.click();
    await flush();
    expect(opened).toHaveBeenCalledWith(`s-past`);
    expect(strip.querySelector(`[data-chat-tab]`)).toBeNull();
});
