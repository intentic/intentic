import "@intentic/testing/dom";
import type { Alert, AlertAnswer } from "@intentic/sandbox-contract/schemas/alerts";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import * as actual from "../../app/environments/nativeApp";

const read = shallowRef<readonly Alert[]>([]);
const answered = jest.fn(async (_id: string, _answer: AlertAnswer): Promise<void> => undefined);
jest.doMock("../../models/alerts/useAlerts", () => ({ useAlerts: () => ({ read, ahead: ref(0), answer: answered }) }));
jest.doMock("../../client/auth/useAuth", () => ({ useAuth: () => ({ user: ref({ email: `ada@example.com` }) }) }));
const rung = jest.fn(async () => undefined);
jest.doMock("../../workbench/browser-tab/chimes", () => ({ ringOnce: rung }));
let appRings = false;
jest.doMock("../../app/environments/nativeApp", () => ({ ...actual, nativeSaysShell: () => appRings }));

import { receiveReaderNote } from "../../workbench/browser-tab/readerHere";
import { useNotifications } from "../../workbench/notifications/notifications";
import { startAlertWatch } from "./alertWatch";

const alert = (over: Partial<Alert>): Alert => ({
    id: `one`,
    title: `theo posted on X`,
    action: `Reply`,
    otherwise: `nothing is sent`,
    choices: [{ id: `a`, text: `first` }],
    state: `open`,
    raisedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    ...over,
});
const { notifications } = useNotifications();
const standing = (): (string | undefined)[] => notifications.value.map(({ story }) => story);
const reader = async (focused: boolean): Promise<void> => {
    receiveReaderNote({ kind: `focus`, id: `window`, focused });
    await nextTick();
};
const list = async (alerts: readonly Alert[]): Promise<void> => {
    read.value = alerts;
    await nextTick();
};

let scope = effectScope(true);
beforeEach(() => {
    answered.mockClear();
    read.value = [];
    scope = effectScope(true);
    scope.run(startAlertWatch);
});
afterEach(async () => {
    scope.stop();
    await reader(false);
});

it(`keeps an alert that ran out while nobody was here until it is put away, with what came of it on its line`, async () => {
    await list([alert({ id: `away` })]);
    expect(standing()).toEqual([`alert-away`]);
    await list([alert({ id: `away`, state: `lapsed`, missed: true })]);
    expect(standing()).toEqual([`alerts-missed`]);
    // Its outcome is on the card, so no receipt says it to an empty room.
    await list([alert({ id: `away`, state: `lapsed`, missed: true, outcome: { ok: true, words: `Reply posted`, at: 1 } })]);
    await reader(true);
    expect(standing()).toEqual([`alerts-missed`]);
    expect(answered).not.toHaveBeenCalled();
});

it(`leaves nothing of one that ran out in front of the reader, and says so to the sandbox`, async () => {
    await reader(true);
    await list([alert({ id: `here` })]);
    await list([alert({ id: `here`, state: `lapsed`, missed: true })]);
    expect(standing()).toEqual([]);
    expect(answered.mock.calls).toEqual([[`here`, { kind: `seen` }]]);
});

it(`leaves the ring to an app that rings itself, whose page this is`, async () => {
    rung.mockClear();
    appRings = true;
    await list([alert({ id: `quiet` })]);
    expect(rung).not.toHaveBeenCalled();
    appRings = false;
    await list([alert({ id: `quiet` }), alert({ id: `loud` })]);
    expect(rung).toHaveBeenCalledTimes(1);
});
