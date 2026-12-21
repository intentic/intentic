// The side panel mounted for real: what it draws for what it holds, and the one invariant the chat depends on, that the
// chat's slot is the same element whatever comes and goes beside it.
import "@intentic/testing/dom";
import { installUi } from "@intentic/ui";
import { type App, computed, createApp, defineComponent, h, nextTick, ref, Teleport } from "vue";

// Whether the chat is in the side panel rather than a window of its own, whether it is folded into its strip, whether
// the quick bar holds its composer meanwhile, and whether it covers the page: the facts the panel reads from the chat.
const chatInSidePanel = ref(true);
const chatTucked = ref(false);
const chatParked = ref(false);
const chatFilled = ref(false);
const setChatTucked = (tucked: boolean): void => {
    chatTucked.value = tucked;
};
const setChatFilled = (filled: boolean): void => {
    chatFilled.value = filled;
};
// Set once the side panel's tabs are imported below: the chat covers the page only with nothing opened beside it.
let tabsOnScreen = (): boolean => false;
const chatFills = computed(() => chatInSidePanel.value && !chatTucked.value && chatFilled.value && !tabsOnScreen());
jest.doMock("../../models/conversations/panel/chatPanelLayout", () => ({
    chatFills,
    chatInSidePanel,
    chatParked,
    chatTucked,
    setChatFilled,
    setChatTucked,
    showChat: () => setChatTucked(false),
    showPage: () => setChatFilled(false),
}));
// The strip's own marks read the open chats; with none open it draws none.
jest.doMock("../../models/conversations/run/useChat", () => ({ useChat: () => ({ conversations: ref([]) }) }));

const { default: SidePanel } = await import("./SidePanel.vue");
const { activateTab, closeAllTabs, closeTab, openBeside, setTucked, sideTabId, useSidePanel } = await import("../../workbench/side/sideTabs");
const { registerSideView } = await import("../../workbench/side/sideViews");
const { useSideBarSeat } = await import("../../workbench/side/sideBar");
const { chatSlot } = await import("../../workbench/window/panelSlots");
const { focusComposer } = await import("../../models/conversations/tabs/useChat-tabs");
const { shownSideTabs } = await import("../../workbench/side/sideViews");
const { PAGE_MARK } = await import("./sideLayout");
tabsOnScreen = () => shownSideTabs.value.length > 0;

const panel = useSidePanel();

// A side view that says what it was handed.
const Body = defineComponent({
    props: { input: { type: Object, required: true } },
    setup: (props) => () => h(`p`, { class: `stub-body` }, `body ${String(props.input[`n`])}`),
});

// A side view with a toolbar of its own, which it hangs in the panel's bar (sideBar.ts).
const ToolBody = defineComponent({
    props: { input: { type: Object, required: true } },
    setup: (props) => {
        const seat = useSideBarSeat();
        return () => [
            h(Teleport, { to: seat.value ?? `body`, disabled: seat.value === undefined, defer: true }, [
                h(`button`, { class: `stub-tool` }, `tool ${String(props.input[`n`])}`),
            ]),
            h(`p`, { class: `stub-body` }, `body ${String(props.input[`n`])}`),
        ];
    },
});

const lent = ref(false);
const openedHome = jest.fn();
const disposables: { dispose: () => void }[] = [];
beforeAll(() => {
    disposables.push(
        registerSideView({
            id: `stub`,
            owner: `builtin`,
            label: `Stub`,
            describe: (input) => ({ title: `Thing ${String(input[`n`])}`, icon: `file` }),
            home: () => ({ label: `Things`, open: openedHome }),
            component: async () => Body,
            lent: () => lent.value,
        }),
        registerSideView({
            id: `tooled`,
            owner: `builtin`,
            label: `Tooled`,
            describe: (input) => ({ title: `Tooled ${String(input[`n`])}`, icon: `screen` }),
            component: async () => ToolBody,
        }),
        // One live thing per window, shown under whichever of its tabs is on screen.
        registerSideView({
            id: `live`,
            owner: `builtin`,
            label: `Live`,
            describe: (input) => ({ title: `Live ${String(input[`n`])}`, icon: `eye` }),
            shared: true,
            component: async () => Body,
        }),
    );
});
afterAll(() => {
    for (const disposable of disposables) {
        disposable.dispose();
    }
});

let app: App | undefined;
const mount = async (props: { floating?: boolean } = {}): Promise<HTMLElement> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(SidePanel, props) });
    installUi(app);
    // The page beside the chat, as the shell names it for the spine of a covered page.
    app.provide(PAGE_MARK, ref({ title: `Agents`, section: `agents` }));
    app.mount(host);
    await settle();
    return host;
};

// Async bodies load on the microtask queue; a macrotask turn and a render later, they are drawn.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    await nextTick();
};

const tabTitles = (host: HTMLElement): string[] => [...host.querySelectorAll(`[role="tab"]`)].map((tab) => tab.textContent?.trim() ?? ``);
const button = (host: HTMLElement, label: string): HTMLButtonElement | null => host.querySelector(`button[aria-label="${label}"]`);

beforeEach(() => {
    chatInSidePanel.value = true;
    chatTucked.value = false;
    chatFilled.value = false;
    chatParked.value = false;
    lent.value = false;
    openedHome.mockClear();
    closeAllTabs();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`draws the chat alone, as the column always looked, when nothing was opened beside`, async () => {
    const host = await mount();
    expect(host.querySelector(`.side-tabs`)).toBeNull();
    expect(chatSlot.value?.parentElement?.classList.contains(`side-chat`)).toBe(true);
});

it(`stands what was opened beside the chat in its own column, and never moves the chat to do it`, async () => {
    const host = await mount();
    const slot = chatSlot.value;
    openBeside(`stub`, { n: 1 });
    await settle();

    expect(tabTitles(host)).toEqual([`Thing 1`]);
    // Two columns, side by side and each the panel's full height: the tabs first, then the chat.
    const columns = [...(host.querySelector(`.side-panel`)?.children ?? [])].filter((child) => child.tagName === `SECTION`);
    expect(columns.map((column) => column.classList.contains(`side-tabs`) || column.classList.contains(`side-chat`))).toEqual([true, true]);
    expect(columns[0]?.classList.contains(`side-tabs`)).toBe(true);
    expect(host.querySelector(`.stub-body`)?.textContent).toBe(`body 1`);
    expect(chatSlot.value).toBe(slot);

    closeAllTabs();
    await settle();
    expect(host.querySelector(`.side-tabs`)).toBeNull();
    expect(chatSlot.value).toBe(slot);
});

// One bar over what was opened: a tab's own toolbar rides the panel's bar after the tabs, the tab on screen's alone shown,
// rather than a second bar under the strip.
it(`hangs the toolbar of the tab on screen in the panel's own bar, and only that tab's`, async () => {
    const host = await mount();
    openBeside(`tooled`, { n: 1 }, { keep: true });
    openBeside(`tooled`, { n: 2 }, { keep: true });
    await settle();

    const bar = host.querySelector(`.side-tabs > .view-header`);
    const shownTools = (): string[] =>
        [...(bar?.querySelectorAll(`.stub-tool`) ?? [])].filter((tool) => tool.parentElement?.classList.contains(`hidden`) !== true).map((tool) => tool.textContent ?? ``);
    expect(shownTools()).toEqual([`tool 2`]);
    // Every body keeps its own seat, so a tab behind keeps its toolbar for when it is back in front.
    expect(bar?.querySelectorAll(`.stub-tool`).length).toBe(2);
    expect(host.querySelector(`[role="tabpanel"] .stub-tool`)).toBeNull();

    activateTab(sideTabId(`tooled`, { n: 1 }));
    await settle();
    expect(shownTools()).toEqual([`tool 1`]);
});

// The chat folds into a bookmark on the window's edge (ChatTucked.vue), staying mounted behind it, so its transcript
// keeps its place; the bookmark's press brings it back.
it(`folds the chat into its bookmark and back, never moving the chat to do it`, async () => {
    const host = await mount();
    const slot = chatSlot.value;
    const bookmark = (): HTMLButtonElement | null => host.querySelector(`.side-chat-tucked`);
    expect(bookmark()).toBeNull();

    chatTucked.value = true;
    await settle();
    expect(bookmark()).not.toBeNull();
    const chat = host.querySelector(`.side-chat`);
    expect([chat?.classList.contains(`invisible`), chat?.hasAttribute(`inert`)]).toEqual([true, true]);
    expect(chatSlot.value).toBe(slot);

    bookmark()?.click();
    await settle();
    expect(chatTucked.value).toBe(false);
    expect(bookmark()).toBeNull();
    expect(host.querySelector(`.side-chat`)?.classList.contains(`invisible`)).toBe(false);
    expect(chatSlot.value).toBe(slot);
});

// The bookmark floats on the window's edge rather than standing in a column: folded with nothing opened beside it, the
// panel is an empty column, with no edge line of its own to draw, and the bookmark never holds the window buttons' band.
it(`leaves the column empty while the chat is folded alone`, async () => {
    const host = await mount();
    const edgeLine = (): boolean | undefined => host.querySelector(`.side-panel`)?.classList.contains(`border-l`);
    expect(edgeLine()).toBe(true);

    chatTucked.value = true;
    await settle();
    expect(edgeLine()).toBe(false);
    expect(host.querySelector(`.side-chat-tucked`)?.hasAttribute(`data-window-band`)).toBe(false);

    openBeside(`stub`, { n: 1 });
    await settle();
    expect(edgeLine()).toBe(true);
});

// Folded, the chat is out of the row, so only what was opened beside it stands there. `relative` beside `absolute` on
// one element wins (Tailwind writes it later), which left the folded chat's whole width in the row as an empty bar.
const positions = (el: Element | null): string[] => [`absolute`, `relative`].filter((name) => el?.classList.contains(name) === true);

it.each([
    [`alone`, false],
    [`beside what was opened`, true],
])(`takes the folded chat out of the row, %s`, async (_, opened) => {
    if (opened) {
        openBeside(`stub`, { n: 1 });
    }
    const host = await mount();
    expect(positions(host.querySelector(`.side-chat`))).toEqual([`relative`]);

    chatTucked.value = true;
    await settle();
    expect(positions(host.querySelector(`.side-chat`))).toEqual([`absolute`]);
});

// Asking for the caret (New agent, a shortcut) wants a composer on screen: the quick bar's while it holds one, which
// keeps the page its width, and otherwise the chat's own, out of its bookmark.
it(`brings the tucked chat back for the caret, unless the quick bar holds its composer`, async () => {
    await mount();
    chatTucked.value = true;
    chatParked.value = true;
    await settle();

    focusComposer();
    await settle();
    expect(chatTucked.value).toBe(true);

    chatParked.value = false;
    focusComposer();
    await settle();
    expect(chatTucked.value).toBe(false);
});

it(`gives the tabs the whole column while the chat lives elsewhere`, async () => {
    chatInSidePanel.value = false;
    openBeside(`stub`, { n: 1 });
    const host = await mount();

    expect(host.querySelector(`.side-chat`)).toBeNull();
    expect(chatSlot.value).toBeNull();
    expect(host.querySelector(`.side-tabs`)?.classList.contains(`flex-1`)).toBe(true);
});

it(`keeps every body mounted and shows only the tab on screen`, async () => {
    openBeside(`stub`, { n: 1 }, { keep: true });
    openBeside(`stub`, { n: 2 });
    const host = await mount();

    const bodies = [...host.querySelectorAll(`[role="tabpanel"]`)];
    expect(bodies.map((body) => body.textContent)).toEqual([`body 1`, `body 2`]);
    expect(bodies.map((body) => body.classList.contains(`invisible`))).toEqual([true, false]);
    expect(bodies.map((body) => body.hasAttribute(`inert`))).toEqual([true, false]);
});

it(`draws a shared view's tabs as one body, never moved or rebuilt, handed the input of the tab on screen`, async () => {
    openBeside(`live`, { n: 1 }, { keep: true });
    openBeside(`stub`, { n: 9 }, { keep: true });
    openBeside(`live`, { n: 2 }, { keep: true });
    const host = await mount();

    expect(tabTitles(host)).toEqual([`Live 1`, `Thing 9`, `Live 2`]);
    const bodies = (): Element[] => [...host.querySelectorAll(`[role="tabpanel"]`)];
    expect(bodies().map((body) => body.textContent)).toEqual([`body 9`, `body 2`]);
    const shared = bodies()[1]?.querySelector(`.stub-body`);

    openBeside(`live`, { n: 1 });
    await settle();
    expect(bodies().map((body) => body.textContent)).toEqual([`body 9`, `body 1`]);
    expect(bodies()[1]?.querySelector(`.stub-body`)).toBe(shared);

    // A tab of another view on screen hides the shared body, which keeps its place and its last look.
    openBeside(`stub`, { n: 9 });
    await settle();
    expect(bodies().map((body) => body.classList.contains(`invisible`))).toEqual([false, true]);

    // Its first tab closing neither moves nor rebuilds it.
    closeTab(sideTabId(`live`, { n: 1 }));
    await settle();
    expect(bodies()[1]?.querySelector(`.stub-body`)).toBe(shared);
    expect(bodies()[1]?.textContent).toBe(`body 2`);
});

it(`keeps the peek on a double-click of its tab, with no Keep open press in the bar`, async () => {
    openBeside(`stub`, { n: 1 });
    const host = await mount();

    expect(button(host, `Keep Open`)).toBeNull();
    host.querySelector(`[role="tab"]`)?.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    await settle();
    expect(panel.peek.value).toBeNull();
});

it(`moves a thing into its home section and closes its tab`, async () => {
    openBeside(`stub`, { n: 1 });
    const host = await mount();

    button(host, `Open in Things`)?.click();
    await settle();
    expect(openedHome).toHaveBeenCalledTimes(1);
    expect(panel.tabs.value).toEqual([]);
});

it(`steps a tab aside while the main area is showing its thing, and brings it back after`, async () => {
    openBeside(`stub`, { n: 1 });
    const host = await mount();

    lent.value = true;
    await settle();
    expect(host.querySelector(`.side-tabs`)).toBeNull();
    expect(panel.tabs.value.map((tab) => tab.id)).toEqual([sideTabId(`stub`, { n: 1 })]);

    lent.value = false;
    await settle();
    expect(tabTitles(host)).toEqual([`Thing 1`]);
});

it(`draws a tab whose side view is gone, so it can be read and closed`, async () => {
    openBeside(`someone.gone/run`, { n: 1 });
    const host = await mount();

    expect(tabTitles(host)).toEqual([`run`]);
    expect(host.querySelector(`[role="tabpanel"]`)?.textContent).toContain(`Not available`);
});

it(`fills the middle with what was opened beside the chat, and splits to bring the section back`, async () => {
    openBeside(`stub`, { n: 1 });
    const host = await mount();
    const aside = (): HTMLElement | null => host.querySelector<HTMLElement>(`.side-panel`);
    const tabs = (): HTMLElement | null => host.querySelector<HTMLElement>(`.side-tabs`);

    expect(panel.split.value).toBe(false);
    expect(aside()?.style.gridColumn).toBe(`workspace-start / side-end`);
    expect(tabs()?.classList.contains(`flex-1`)).toBe(true);

    expect(button(host, `Fill middle`)).toBeNull();
    button(host, `Show beside`)?.click();
    await settle();
    expect(panel.split.value).toBe(true);
    expect(aside()?.style.gridArea).toBe(`side`);
    expect(tabs()?.classList.contains(`flex-1`)).toBe(false);
    expect(tabs()?.style.flex).toContain(`0 1`);

    // The press names, and draws, what it does next: split, it fills the middle again.
    expect(button(host, `Show beside`)).toBeNull();
    button(host, `Fill middle`)?.click();
    await settle();
    expect(panel.split.value).toBe(false);

    // The last tab gone, the next thing opened fills again.
    closeAllTabs();
    expect(panel.split.value).toBe(false);
});

it(`offers no split while the chat lives elsewhere, the tabs being the whole column`, async () => {
    chatInSidePanel.value = false;
    openBeside(`stub`, { n: 1 });
    const host = await mount();

    expect(button(host, `Show beside`)).toBeNull();
    expect(host.querySelector<HTMLElement>(`.side-panel`)?.style.gridArea).toBe(`side`);
});

describe(`tucked away`, () => {
    const strip = (host: HTMLElement): HTMLElement | null => host.querySelector<HTMLElement>(`.side-tucked`);
    const stripLabels = (host: HTMLElement): string[] =>
        [...(strip(host)?.querySelectorAll(`button`) ?? [])].map((each) => each.getAttribute(`aria-label`) ?? ``);

    it(`folds what was opened into a strip beside the chat, every body still mounted, and brings it back on a press`, async () => {
        openBeside(`stub`, { n: 1 }, { keep: true });
        openBeside(`stub`, { n: 2 }, { keep: true });
        const host = await mount();
        const slot = chatSlot.value;
        const body = host.querySelector(`.stub-body`);

        button(host, `Tuck away`)?.click();
        await settle();
        expect(panel.tucked.value).toBe(true);
        expect(stripLabels(host)).toEqual([`Show Thing 1`, `Show Thing 2`]);
        // The column is out of sight and out of reach, not gone: what is framed in it never reloads.
        const tabs = host.querySelector<HTMLElement>(`.side-tabs`);
        expect(tabs?.classList.contains(`invisible`)).toBe(true);
        expect(tabs?.hasAttribute(`inert`)).toBe(true);
        expect(host.querySelector(`.stub-body`)).toBe(body);
        // The section comes back into the middle; the strip stands between it and the chat, which never moved.
        expect(host.querySelector<HTMLElement>(`.side-panel`)?.style.gridArea).toBe(`side`);
        expect(strip(host)?.nextElementSibling?.classList.contains(`side-chat`)).toBe(true);
        expect(chatSlot.value).toBe(slot);

        button(host, `Show Thing 1`)?.click();
        await settle();
        expect(panel.tucked.value).toBe(false);
        expect(panel.active.value).toBe(sideTabId(`stub`, { n: 1 }));
        expect(strip(host)).toBeNull();
        expect(host.querySelector(`.side-tabs`)?.hasAttribute(`inert`)).toBe(false);
        expect(host.querySelector(`.stub-body`)).toBe(body);
    });

    it(`keeps the chat's own edge to resize while tucked, between the strip and the chat`, async () => {
        openBeside(`stub`, { n: 1 });
        setTucked(true);
        const host = await mount();

        expect(host.querySelector(`.side-chat > [role="separator"]`)).not.toBeNull();
    });

    // Nothing folds into a strip on the window's edge, where the desktop app's ✕ sat half over it: with no open chat
    // between them and the edge, the icons ride in the bookmark halfway down it, and the column goes with them.
    const bookmark = (host: HTMLElement): HTMLElement | null => host.querySelector<HTMLElement>(`.side-bookmark`);
    const edgeLine = (host: HTMLElement): boolean | undefined => host.querySelector(`.side-panel`)?.classList.contains(`border-l`);

    it(`rides in the bookmark on the window's edge while the chat lives elsewhere`, async () => {
        chatInSidePanel.value = false;
        openBeside(`stub`, { n: 1 });
        setTucked(true);
        const host = await mount();

        expect(stripLabels(host)).toEqual([`Show Thing 1`]);
        expect(strip(host)?.parentElement).toBe(bookmark(host));
        expect(strip(host)?.hasAttribute(`data-window-band`)).toBe(false);
        expect(edgeLine(host)).toBe(false);
        expect(host.querySelector(`.side-chat`)).toBeNull();
        expect(host.querySelector(`.side-chat-tucked`)).toBeNull();
    });

    it(`shares one bookmark with the folded chat, the tabs first, and stands as a strip again once the chat is back`, async () => {
        openBeside(`stub`, { n: 1 }, { keep: true });
        openBeside(`stub`, { n: 2 }, { keep: true });
        setTucked(true);
        chatTucked.value = true;
        const host = await mount();

        expect(host.querySelectorAll(`.side-bookmark`)).toHaveLength(1);
        expect(host.querySelectorAll(`.side-tucked`)).toHaveLength(1);
        const parts = [...(bookmark(host)?.children ?? [])];
        expect([parts[0]?.classList.contains(`side-tucked`), parts.at(-1)?.classList.contains(`side-chat-tucked`)]).toEqual([true, true]);
        expect(stripLabels(host)).toEqual([`Show Thing 1`, `Show Thing 2`]);
        expect(edgeLine(host)).toBe(false);

        chatTucked.value = false;
        await settle();
        expect(bookmark(host)).toBeNull();
        expect(strip(host)?.nextElementSibling?.classList.contains(`side-chat`)).toBe(true);
        expect(strip(host)?.hasAttribute(`data-window-band`)).toBe(true);
    });

    it(`hands the keyboard to the bookmark's icons when tucked from a press inside the column`, async () => {
        chatTucked.value = true;
        openBeside(`stub`, { n: 1 });
        const host = await mount();

        const tuck = button(host, `Tuck away`);
        tuck?.focus();
        tuck?.click();
        await settle();
        expect(document.activeElement).toBe(host.querySelector(`.side-bookmark button[aria-label="Show Thing 1"]`));
    });

    it(`never tucks in a popped-out chat's window`, async () => {
        openBeside(`stub`, { n: 1 });
        setTucked(true);
        const host = await mount({ floating: true });

        expect(strip(host)).toBeNull();
        expect(button(host, `Tuck away`)).toBeNull();
        expect(host.querySelector(`.side-tabs`)?.hasAttribute(`inert`)).toBe(false);
    });

    it(`tucks when the column's edge is dragged past half a pane, and comes back when dragged out again`, async () => {
        // The test DOM has no pointer capture; the seam only needs the calls to land.
        for (const [name, value] of [
            [`setPointerCapture`, () => undefined],
            [`hasPointerCapture`, () => false],
            [`releasePointerCapture`, () => undefined],
        ] as const) {
            if (!(name in HTMLElement.prototype)) {
                Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
            }
        }
        openBeside(`stub`, { n: 1 });
        const host = await mount();
        // The panel's own edge, drawn last over both columns.
        const seams = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`.side-panel > [role="separator"]`)];
        const press = (type: string, x: number): void => void seams().at(-1)?.dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true }));
        const frame = async (): Promise<void> => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await settle();
        };

        press(`pointerdown`, 0);
        // Rightward narrows a column whose edge is its left: all the way, past half a pane, it tucks.
        press(`pointermove`, 5000);
        await frame();
        expect(panel.tucked.value).toBe(true);
        expect(strip(host)).not.toBeNull();
        // Back under the pointer, within the same drag.
        press(`pointermove`, 0);
        await frame();
        expect(panel.tucked.value).toBe(false);
        press(`pointermove`, 5000);
        await frame();
        press(`pointerup`, 5000);
        await settle();
        expect(panel.tucked.value).toBe(true);
    });
});

describe(`a window too narrow for the column`, () => {
    const narrowTo = async (width: number): Promise<void> => {
        Object.defineProperty(window, `innerWidth`, { configurable: true, value: width });
        window.dispatchEvent(new Event(`resize`));
        await settle();
    };
    const wide = window.innerWidth;
    afterEach(() => narrowTo(wide));

    it(`tucks it by itself, brings it back when the window widens, and lets something opened show regardless`, async () => {
        openBeside(`stub`, { n: 1 }, { keep: true });
        const host = await mount();
        expect(host.querySelector(`.side-tucked`)).toBeNull();

        await narrowTo(600);
        expect(host.querySelector(`.side-tucked`)).not.toBeNull();
        // Not the reader's tuck, so nothing remembers it.
        expect(panel.tucked.value).toBe(false);

        await narrowTo(2400);
        expect(host.querySelector(`.side-tucked`)).toBeNull();

        await narrowTo(600);
        openBeside(`stub`, { n: 2 });
        await settle();
        expect(host.querySelector(`.side-tucked`)).toBeNull();

        // Each narrowing tucks it again.
        await narrowTo(2400);
        await narrowTo(600);
        expect(host.querySelector(`.side-tucked`)).not.toBeNull();
    });
});

// Drawn past where the page beside it keeps a pane, the chat covers the page rather than leaving it a sliver, and the page's
// spine stands where it was, naming it, till a press there gives it back.
describe(`the chat over the page`, () => {
    const spine = (host: HTMLElement): HTMLButtonElement | null => host.querySelector(`.page-spine`);
    const sidePanel = (host: HTMLElement): HTMLElement | null => host.querySelector(`.side-panel`);

    it(`covers the page when the chat's edge is drawn past the page's floor, and gives it back on the way back`, async () => {
        for (const [name, value] of [
            [`setPointerCapture`, () => undefined],
            [`hasPointerCapture`, () => false],
            [`releasePointerCapture`, () => undefined],
        ] as const) {
            if (!(name in HTMLElement.prototype)) {
                Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
            }
        }
        const host = await mount();
        const press = (type: string, x: number): void =>
            void [...host.querySelectorAll<HTMLElement>(`.side-panel > [role="separator"]`)]
                .at(-1)
                ?.dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true }));
        const frame = async (): Promise<void> => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await settle();
        };
        expect(spine(host)).toBeNull();

        press(`pointerdown`, 2000);
        // Leftward widens a column whose edge is its left: all the way to the rail, the chat takes the page's place.
        press(`pointermove`, -5000);
        await frame();
        expect(chatFilled.value).toBe(true);
        expect(spine(host)?.getAttribute(`aria-label`)).toBe(`Show Agents`);
        // The panel is the window's middle now, in the page's landmark.
        expect([sidePanel(host)?.id, sidePanel(host)?.getAttribute(`role`)]).toEqual([`main-content`, `main`]);
        // Back under the pointer, within the same drag.
        press(`pointermove`, 2000);
        await frame();
        expect(chatFilled.value).toBe(false);
        expect(spine(host)).toBeNull();
        press(`pointermove`, -5000);
        await frame();
        press(`pointerup`, -5000);
        await settle();
        expect(chatFilled.value).toBe(true);

        spine(host)?.click();
        await settle();
        expect(chatFilled.value).toBe(false);
        expect(spine(host)).toBeNull();
        expect(sidePanel(host)?.getAttribute(`role`)).toBe(`complementary`);
    });

    it(`never covers the page with something opened beside the chat, which fills the middle itself`, async () => {
        chatFilled.value = true;
        openBeside(`stub`, { n: 1 });
        const host = await mount();
        expect(spine(host)).toBeNull();

        closeAllTabs();
        await settle();
        expect(spine(host)).not.toBeNull();
    });

    it(`never covers a page from a popped-out chat's window`, async () => {
        chatFilled.value = true;
        const host = await mount({ floating: true });
        expect(spine(host)).toBeNull();
    });
});
