import "@intentic/testing/dom";
import { menuPresses } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { type EffectScope, effectScope, nextTick, ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../../testing/fleetAgent";
import { useCardMenu } from "../cardMenu";

// The board's own part of the card menu; which rows an agent is offered is models/fleet/presses/agentMenu.test.ts's.

const rows = (items: readonly MenuItem[]): string[] => menuPresses(items).map((item) => String(item.label));
const press = (items: readonly MenuItem[], label: string): void => {
    const item = menuPresses(items).find((candidate) => candidate.label === label);
    item?.command?.({ originalEvent: new Event(`click`), item });
};

const landed = fleetAgent(`a1`, { branch: `agent/sleek-arrow-uzgj` });
const OPEN_CHAT = t(`agents.agentStatus.openChat`);
const COPY = t(`agents.agentSessionMenu.copyName`);
const REACT = t(`agents.agentReactions.react`);

let effects: EffectScope | undefined;
let pressed: HTMLElement;
beforeEach(() => {
    pressed = document.createElement(`button`);
    pressed.getBoundingClientRect = () => new DOMRect(400, 120, 20, 20);
    document.body.replaceChildren(pressed);
});
afterEach(() => effects?.stop());

const menuOf = () => {
    const focus = { focusAgent: jest.fn(), reviewAgent: jest.fn(), closeAgent: jest.fn(), agentHref: (agent: FleetAgent) => `/agents/${agent.id}` };
    const agents = { stopWatching: jest.fn(), restore: jest.fn(), archive: jest.fn() };
    effects = effectScope();
    const menu = effects.run(() => useCardMenu({ mobile: ref(false), focus, agents, selected: (agent) => [agent] }))!;
    const show = jest.fn((_event: Event) => undefined);
    menu.cardMenu.value = { show };
    return { menu, show, focus };
};
const eventOn = (el: Element, type: string, init: MouseEventInit = {}): MouseEvent =>
    Object.defineProperty(new MouseEvent(type, init), `currentTarget`, { value: el });

it(`acts on the card it was opened for, and offers another box's only its page and the crossing`, () => {
    const { menu, focus } = menuOf();
    menu.openCardMenu(landed, new MouseEvent(`contextmenu`));
    press(menu.cardMenuItems.value, OPEN_CHAT);
    expect(focus.focusAgent.mock.calls).toEqual([[landed]]);

    const watch = { id: `w`, note: `CI on main passes`, intervalSeconds: 60, deadlineAt: 9_999 };
    menu.openCardMenu(fleetAgent(`far`, { sandboxId: `laptop`, archivedAt: 3, watches: [watch], awaitingWake: true }), new MouseEvent(`contextmenu`));
    expect(rows(menu.cardMenuItems.value)).toEqual([t(`ui.action.open`), t(`agents.cardMenu.openInItsSandbox`)]);
});

// A press from the keyboard (Enter on the card's ⋯) says 0,0, which PrimeVue would open the menu at: the screen's corner.
it(`hangs a keyboard-opened menu from the element pressed, and opens the card's picker from there`, () => {
    const { menu, show } = menuOf();
    const react = jest.fn();
    menu.openCardMenu(landed, eventOn(pressed, `click`), { react });
    const shown = show.mock.calls[0]?.[0];
    expect(shown instanceof MouseEvent ? [shown.clientX, shown.clientY] : shown).toEqual([400, 140]);
    press(menu.cardMenuItems.value, REACT);
    expect(react.mock.calls).toEqual([[pressed]]);

    // A pointer's own place is kept, and the last card's own presses are not.
    const clicked = eventOn(pressed, `contextmenu`, { clientX: 30, clientY: 60 });
    menu.openCardMenu(landed, clicked);
    expect(show.mock.calls[1]).toEqual([clicked]);
    expect(rows(menu.cardMenuItems.value)).not.toContain(REACT);
});

it(`copies the bare session name, and says nothing where the clipboard is refused`, async () => {
    const writeText = jest.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText } });
    const { menu } = menuOf();
    menu.openCardMenu(landed, eventOn(pressed, `contextmenu`));
    press(menu.cardMenuItems.value, COPY);
    writeText.mockImplementation(() => Promise.reject(new Error(`insecure context`)));
    press(menu.cardMenuItems.value, COPY);
    await nextTick();
    expect(writeText.mock.calls).toEqual([[`sleek-arrow-uzgj`], [`sleek-arrow-uzgj`]]);
    Reflect.deleteProperty(navigator, `clipboard`);
});
