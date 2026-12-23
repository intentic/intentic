// Pins what a row confirms before it acts: a yes to a removal or a disconnect closes its dialog at once and the row says
// the rest, a refusal is said on the row it is about (on the page when that row is not on screen) with the press that
// tries again, a rename stays open on its own refusal, and a disconnect re-reads the device list either way. Each act is the connection's, in the operations ledger, so a page opened again mid-act finds
// it still running.
import "@intentic/testing/dom";
import { effectScope, type EffectScope, ref } from "vue";
import * as actualUseDevices from "../../models/sandbox/devices/useDevices";
import type { DeviceConnection } from "./model/deviceConnections";

// The one call a disconnect makes, answered per case.
const revokeSyncDevice = jest.fn<(machine: string) => Promise<void>>(async () => {});
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realUseDevices = { ...actualUseDevices };
jest.doMock(`../../models/sandbox/devices/useDevices`, () => ({ ...realUseDevices, revokeSyncDevice }));

const { useConnectionActions } = await import("./connectionActions");
const { forgetOperations } = await import("../../workbench/operations/operations");

const ROG: DeviceConnection = {
    id: `device:rog`,
    entryId: `linux`,
    title: `rog`,
    detail: `Linux`,
    state: `live`,
    tone: `success`,
    rank: 3,
    note: `no command access`,
    machine: `rog`,
};

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    revokeSyncDevice.mockReset();
    forgetOperations();
});

const actionsOn = (rows: readonly string[] = []) => {
    const state = {
        rows: ref(rows.map((id) => ({ id }))),
        leaving: jest.fn(),
        stayed: jest.fn(),
        renamed: jest.fn(),
        remove: { mutateAsync: jest.fn<(id: string) => Promise<unknown>>(async () => undefined) },
        rename: { mutateAsync: jest.fn<(input: { id: string; to: string }) => Promise<unknown>>(async () => undefined) },
        refetchFleet: jest.fn(),
    };
    const scope = effectScope();
    scopes.push(scope);
    return { state, scope, actions: scope.run(() => useConnectionActions(state))! };
};

describe(`removing a connection`, () => {
    it(`does nothing until a connection is being confirmed`, async () => {
        const { state, actions } = actionsOn();

        await actions.confirmRemove();
        expect(state.remove.mutateAsync.mock.calls).toEqual([]);
    });

    it(`removes the one named in the dialog and closes it`, async () => {
        const { state, actions } = actionsOn();
        actions.confirmRemoveId.value = `office`;

        await actions.confirmRemove();
        expect(state.remove.mutateAsync.mock.calls).toEqual([[`office`]]);
        expect(actions.confirmRemoveId.value).toBeUndefined();
        expect(actions.failure.value).toBeUndefined();
    });

    it(`closes on a refusal too, saying why on the page`, async () => {
        const { state, actions } = actionsOn();
        actions.confirmRemoveId.value = `office`;
        state.remove.mutateAsync.mockRejectedValueOnce(new Error(`in use by a running turn`));

        await actions.confirmRemove();
        expect(actions.confirmRemoveId.value).toBeUndefined();
        expect(actions.failure.value).toEqual({ tone: `danger`, title: `Could not remove the connection.`, detail: `in use by a running turn` });
    });

    it(`closes the question on the yes and says on the row that it is going, for as long as the daemon takes`, async () => {
        const { state, actions } = actionsOn([`office`]);
        let done: () => void = () => undefined;
        state.remove.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve(undefined))));
        actions.confirmRemoveId.value = `office`;

        const pending = actions.confirmRemove();
        expect([actions.confirmRemoveId.value, actions.removalOf(`office`), actions.removalOf(`hq`)]).toEqual([
            undefined,
            { kind: `remove`, words: `Removing…` },
            undefined,
        ]);
        expect([state.leaving.mock.calls, state.stayed.mock.calls]).toEqual([[[`office`]], []]);

        done();
        await pending;
        expect([actions.removalOf(`office`), state.stayed.mock.calls]).toEqual([undefined, []]);
    });

    it(`says a refusal on the row it is about rather than on the page, with the press that tries again`, async () => {
        const { state, actions } = actionsOn([`office`]);
        actions.confirmRemoveId.value = `office`;
        state.remove.mutateAsync.mockRejectedValueOnce(new Error(`in use by a running turn`));

        await actions.confirmRemove();
        const trouble = actions.troubleOf(`office`);
        expect([trouble?.title, trouble?.detail, trouble?.action?.label]).toEqual([`Could not remove the connection.`, `in use by a running turn`, `Try again`]);
        expect([actions.failure.value, state.stayed.mock.calls]).toEqual([undefined, [[`office`]]]);

        trouble?.action?.run();
        await Promise.resolve();
        expect(state.remove.mutateAsync.mock.calls).toEqual([[`office`], [`office`]]);
        expect(actions.troubleOf(`office`)).toBeUndefined();
    });

    it(`is still removing on a page opened again mid-removal, and refuses to send it twice`, async () => {
        const first = actionsOn();
        let done: () => void = () => undefined;
        first.state.remove.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve(undefined))));
        first.actions.confirmRemoveId.value = `office`;
        const pending = first.actions.confirmRemove();
        first.scope.stop();

        const again = actionsOn();
        again.actions.confirmRemoveId.value = `office`;
        expect(again.actions.removalOf(`office`)?.kind).toBe(`remove`);
        await again.actions.confirmRemove();
        expect(again.state.remove.mutateAsync.mock.calls).toEqual([]);
        done();
        await pending;
        expect(again.actions.removalOf(`office`)).toBeUndefined();
    });
});

describe(`renaming a connection`, () => {
    it(`opens on a clean slate, renames, and closes`, async () => {
        const { state, actions } = actionsOn();
        state.rename.mutateAsync.mockRejectedValueOnce(new Error(`hq is taken`));
        actions.askRename(`office`);
        await actions.confirmRename(`hq`);
        actions.renameId.value = undefined;

        actions.askRename(`office`);
        // Widened: the assignment above narrows the ref's value for the compiler, which cannot see askRename write it.
        expect(actions.renameId.value as string | undefined).toBe(`office`);
        expect(actions.renameError.value).toBeUndefined();
        await actions.confirmRename(`hq`);
        expect([state.rename.mutateAsync.mock.calls.at(-1), actions.renameId.value]).toEqual([[{ id: `office`, to: `hq` }], undefined]);
        // The row it was pressed in is open under the old name, which nothing has any more.
        expect(state.renamed.mock.calls).toEqual([[`hq`]]);
    });

    it(`stays open with the refusal beside the name still in the field`, async () => {
        const { state, actions } = actionsOn();
        state.rename.mutateAsync.mockRejectedValueOnce(new Error(`hq is taken`));

        actions.askRename(`office`);
        await actions.confirmRename(`hq`);
        expect(actions.renameId.value).toBe(`office`);
        expect(actions.renameError.value).toEqual({ tone: `danger`, title: `Could not rename that connection.`, detail: `hq is taken` });
        // The dialog's own refusal, not the page's.
        expect(actions.failure.value).toBeUndefined();
    });

    it(`does nothing with no connection being renamed`, async () => {
        const { state, actions } = actionsOn();

        await actions.confirmRename(`hq`);
        expect(state.rename.mutateAsync.mock.calls).toEqual([]);
    });
});

describe(`disconnecting a machine that only syncs`, () => {
    it(`ends its enrollment by the machine's name, busy while the daemon works, and re-reads the device list`, async () => {
        const { state, actions } = actionsOn();
        let done: () => void = () => undefined;
        revokeSyncDevice.mockImplementationOnce(() => new Promise<void>((resolve) => (done = resolve)));
        actions.disconnecting.value = ROG;

        const pending = actions.confirmDisconnectDevice();
        expect(actions.disconnecting.value).toBeUndefined();
        expect([actions.disconnectingAt(`rog`), revokeSyncDevice.mock.calls]).toEqual([true, [[`rog`]]]);
        done();
        await pending;

        expect([actions.disconnectingAt(`rog`), state.refetchFleet.mock.calls.length]).toEqual([false, 1]);
        expect(actions.disconnecting.value).toBeUndefined();
    });

    it(`closes and re-reads on a refusal too, saying why on the page`, async () => {
        const { state, actions } = actionsOn();
        revokeSyncDevice.mockRejectedValueOnce(new Error(`owner only`));
        actions.disconnecting.value = ROG;

        await actions.confirmDisconnectDevice();
        expect(actions.failure.value).toEqual({ tone: `danger`, title: `Could not disconnect that machine.`, detail: `owner only` });
        expect([actions.disconnectingAt(`rog`), state.refetchFleet.mock.calls.length]).toEqual([false, 1]);
        expect(actions.disconnecting.value).toBeUndefined();
    });

    it(`does nothing with no machine named`, async () => {
        const { state, actions } = actionsOn();

        await actions.confirmDisconnectDevice();
        expect([revokeSyncDevice.mock.calls, state.refetchFleet.mock.calls]).toEqual([[], []]);
    });
});
