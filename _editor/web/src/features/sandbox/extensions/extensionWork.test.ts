// EXTENSION WORK OUTLIVES ITS DRAWER. Installs from Browse, the row verbs and the drawer's update are kept in the
// operations ledger under the extension they act on, so a collapsed row, the other tab or another page coming between
// the press and the end leaves the work marked as running, and its end waiting to be said.
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { type EffectScope, effectScope } from "vue";
import { forgetOperations, startOperation, useOperation, useOperations } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { drawerScope, extensionBusy, ROWS } from "./extensionWork";
import { INSTALLS, installsInFlight } from "./installsInFlight";

const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
};

const mount = <V>(setup: () => V): { view: V; scope: EffectScope } => {
    const scope = effectScope();
    const view = scope.run(setup) as V;
    return { view, scope };
};

afterEach(() => {
    forgetOperations();
    useNotifications().dismissReceipt();
});

it(`keeps an install from Browse in flight after Browse is unmounted, and refuses a second press`, async () => {
    const clone = deferred<void>();
    const browse = mount(() => useOperations<void>(INSTALLS));
    const ended = browse.view.run(`acme.notes`, { what: `Installing acme.notes`, failed: `Could not install acme.notes.`, task: () => clone.promise });
    browse.scope.stop();

    expect(installsInFlight.value.has(`acme.notes`)).toBe(true);
    const again = mount(() => useOperations<void>(INSTALLS));
    expect(await again.view.run(`acme.notes`, { what: `Installing acme.notes`, failed: `x`, task: async () => undefined })).toBeUndefined();

    clone.resolve();
    await ended;
    expect(installsInFlight.value.has(`acme.notes`)).toBe(false);
    expect(again.view.at(`acme.notes`)?.state).toBe(`done`);
    again.scope.stop();
});

it(`counts the row, its drawer and Browse's install of it as one extension busy`, async () => {
    const swap = deferred<void>();
    const summary = { id: `acme.notes` } as unknown as ExtensionSummary;
    expect(extensionBusy(summary.id, `acme.notes`)).toBe(false);

    const drawer = mount(() => useOperation(() => `${drawerScope(summary.id)}/update/apply`));
    const applying = drawer.view.run({ what: `Updating acme.notes`, failed: `That didn't work.`, task: () => swap.promise });
    // The drawer collapses mid-apply: the row still reads it as busy, so its switch is held.
    drawer.scope.stop();
    expect(extensionBusy(summary.id, `acme.notes`)).toBe(true);
    swap.resolve();
    await applying;
    expect(extensionBusy(summary.id, `acme.notes`)).toBe(false);

    const clone = deferred<void>();
    const install = startOperation(`${INSTALLS}/acme.notes`, { what: `Installing acme.notes`, failed: `x`, task: () => clone.promise });
    expect(extensionBusy(summary.id, `acme.notes`)).toBe(true);
    clone.resolve();
    await install;

    const row = startOperation(`${ROWS}/${summary.id}`, { what: `Removing acme.notes`, failed: `x`, task: () => new Promise<void>(() => undefined) });
    expect(extensionBusy(summary.id)).toBe(true);
    void row;
});
