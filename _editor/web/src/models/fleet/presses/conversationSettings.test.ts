import "@intentic/testing/dom";
import { fleetAgent } from "../../../testing/fleetAgent";
import type { FleetAgent } from "../useAgents-fleet";
import { conversationSettingsOf, notifyAnswer, proceedAnswer, type SettingsFacts } from "./conversationSettings";

// What a conversation's own dialog has to set for a reader, and what each answer writes.

const ME = `ada@acme.dev`;
const card = (over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(`a1`, { branch: `agent/a1`, ...over });
const settings = (over: Partial<FleetAgent> = {}, given: Partial<SettingsFacts> = {}) =>
    conversationSettingsOf(card(over), { here: true, may: () => true, me: ME, ...given });

// The menu's row leads here, so a dialog with nothing in it is a row that must not be drawn.
it(`has nothing to set where the reader may set nothing, nor for another box's agent or an unsent draft`, () => {
    expect(settings({}, { may: () => false })).toBeUndefined();
    expect(settings({}, { here: false })).toBeUndefined();
    expect(settings({ status: `draft` })).toBeUndefined();
    // One filed away starts no turn for the rest to hold in.
    expect(Object.keys(settings({ archivedAt: 9 }) ?? {})).toEqual([`notify`, `bundle`]);
});

// Choosing the default clears the answer rather than freezing a copy of it.
it(`writes what reaches the reader only as a departure from their default`, () => {
    const took = settings({ startedBy: ME })!.notify!;
    expect(took).toEqual({ level: `all`, fallback: `all` });
    expect([notifyAnswer(took, `none`), notifyAnswer(took, `all`)]).toEqual([`none`, null]);
    const quiet = settings()!.notify!;
    expect(quiet.level).toBe(`none`);
    expect([notifyAnswer(quiet, `all`), notifyAnswer(quiet, `none`)]).toEqual([`all`, null]);
});

it(`turns going ahead without asking either way, clearing back to the sandbox's answer`, () => {
    expect(settings()!.proceed).toEqual({ on: false, own: false, sandbox: false });
    expect(settings({}, { proceedsByDefault: true })!.proceed).toEqual({ on: true, own: false, sandbox: true });
    const own = settings({ proceedWithoutAsking: true })!.proceed!;
    expect(own).toEqual({ on: true, own: true, sandbox: false });
    expect([proceedAnswer(own, false), proceedAnswer(own, true)]).toEqual([null, true]);
});

it(`marks the cards selected with the one pressed, and that one alone from outside the selection`, () => {
    const [other, third] = [fleetAgent(`a2`), fleetAgent(`a3`)];
    expect(settings({}, { selected: [card(), other] })!.autoApprove).toEqual({ on: false, inherited: false, ids: [`a1`, `a2`] });
    expect(settings({ autoApprove: `inherited` }, { selected: [other, third] })!.autoApprove).toEqual({ on: true, inherited: true, ids: [`a1`] });
});

it(`lists the accounts it may use only where there is a choice, or one already made`, () => {
    const all = [{ key: `claude:main`, label: `main` }, { key: `claude:spare`, label: `spare` }];
    const listed = (over: Partial<FleetAgent>, given = all) => settings(over, { accounts: () => given })!.accounts?.map(({ label, used }) => [label, used]);
    expect(listed({ avoidAccounts: [`claude:spare`] })).toEqual([[`main`, true], [`spare`, false]]);
    expect(listed({}, all.slice(0, 1))).toBeUndefined();
    expect(listed({ avoidAccounts: [`claude:main`] }, all.slice(0, 1))).toEqual([[`main`, false]]);
});
