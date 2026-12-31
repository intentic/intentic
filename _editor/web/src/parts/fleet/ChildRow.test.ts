import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { nextTick, reactive } from "vue";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { resetSandboxClock } from "../../models/agent-status/sandboxClock";
import { providerAccounts } from "../../models/providers/providerAccounts";
import { childAgent } from "../../testing/fleetAgent";
import { mounting } from "../../testing/mounting";
import ChildRow from "./ChildRow.vue";
import { peekSpotAt, peekSubjectAt } from "../../models/fleet/board/peek";

const NOW = 60_000_000;
const MINUTE = 60_000;

const mount = mounting();

const child = (over: Partial<FleetAgent> = {}): FleetAgent =>
    childAgent(`child`, `parent`, { provider: `codex`, updatedAt: NOW - 26 * MINUTE, startedAt: NOW, ...over });
const rowOf = (agent: FleetAgent, onVnodeUpdated = jest.fn()) => {
    const props = reactive({ child: agent, provider: `codex`, selected: false, needle: ``, matchCase: false, menus: false, onVnodeUpdated });
    return { el: mount(ChildRow, props), props };
};
const passes = async (ms: number): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    resetSandboxClock();
});

afterEach(() => {
    resetSandboxClock();
    jest.useRealTimers();
});

// A board of many cards ages every one of them at once.
it(`advances a settled subagent's age without redrawing its row`, async () => {
    const updated = jest.fn();
    const { el } = rowOf(child(), updated);
    expect(el.textContent).toContain(`26m`);
    await passes(19 * MINUTE);
    expect(el.textContent).toContain(`45m`);
    expect(updated).not.toHaveBeenCalled();
});

it(`counts by the second while the subagent runs, by the minute once it settles, and not at all once it is gone`, async () => {
    const { el, props } = rowOf(child({ status: `running` }));
    await passes(1_000);
    expect(el.textContent).toContain(`1s`);
    props.child = child({ updatedAt: Date.now() });
    await nextTick();
    expect(el.textContent).toContain(`now`);
    expect(jest.getTimerCount()).toBe(1);
    // The minute clock ticks at the turn of the minute: the one after the age reaches a minute.
    await passes(2 * MINUTE - 1_000);
    expect(el.textContent).toContain(`1m`);
    mount.unmount();
    expect(jest.getTimerCount()).toBe(0);
});

it(`says when a child held behind a spent allowance goes again, until nothing carries it on`, async () => {
    const { el, props } = rowOf(
        child({
            status: `error`,
            failureCode: `rate_limit`,
            limitResetsAt: (NOW + 27 * MINUTE) / 1_000,
            limitHeld: true,
            next: { kind: `rerun`, at: NOW + 27 * MINUTE },
        }),
    );
    const goes = () => el.querySelector(`[data-goes]`)?.textContent;
    expect(goes()).toContain(`in 27m`);
    await passes(10 * MINUTE);
    expect(goes()).toContain(`in 17m`);
    props.child = child();
    await nextTick();
    expect(goes()).toBeUndefined();
});

// The daemon names the account by its id, which a tray once drew whole ("moving to 90ec576e-…").
it(`names the account a held child moves to, and never its id`, async () => {
    const id = `90ec576e-323f-4e21-894d-c3237358dc85`;
    const none = providerAccounts.value;
    const { el } = rowOf(child({ status: `error`, failureCode: `rate_limit`, limitHeld: true, next: { kind: `rerun`, at: NOW, onto: id } }));
    expect(el.textContent).toContain(`moving to another account`);
    expect(el.textContent).not.toContain(id);
    providerAccounts.value = { ...none, codex: [{ id, label: `Work`, connectedAt: 1 }] };
    await nextTick();
    expect(el.textContent).toContain(`moving to Work`);
    providerAccounts.value = none;
});

it(`wears its news in its standing's seat until it is read, in the word a card's corner would say`, () => {
    const markOn = (over: Partial<FleetAgent>, news: boolean): string | null | undefined =>
        mount(ChildRow, { child: child({ unread: true, ...over }), provider: `codex`, selected: false, needle: ``, matchCase: false, menus: false, news })
            .querySelector(`[data-unread]`)
            ?.getAttribute(`aria-label`);
    expect([markOn({}, true), markOn({ seenAt: 1 }, true), markOn({ seenAt: 1 }, false)]).toEqual([`New, Applied`, `Updated, Applied`, undefined]);
});

// On the board one panel answers for a row, from the standing at its end; a rail has none, and its rows keep their own hints.
it(`is read by the board's peek where there is one, and by nothing elsewhere`, () => {
    const props = { child: child({ title: `Port the copy` }), provider: `codex`, selected: false, needle: ``, matchCase: false, menus: false };
    const spotIn = (peeks: boolean, on: string): HTMLElement | undefined => peekSpotAt(mount(ChildRow, { ...props, peeks }).querySelector(on));
    expect(peekSubjectAt(spotIn(true, `[data-peek-at]`)!.closest(`[data-peek]`)!)).toMatchObject({ kind: `card`, agent: { title: `Port the copy` }, riding: true });
    expect(spotIn(true, `[data-select-title]`)).toBeUndefined();
    expect(spotIn(false, `[data-peek-at]`)).toBeUndefined();
});
