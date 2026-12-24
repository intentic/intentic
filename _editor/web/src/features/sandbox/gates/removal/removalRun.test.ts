// A REMOVAL'S COUNTDOWN BELONGS TO THE WINDOW. The Getting-started ring mounted a Remove sandbox dialog of its own, and
// the ring is drawn by both the desktop rail and the phone rail: crossing the breakpoint during the five-second grace
// unmounted the dialog holding the countdown, which cancelled the removal without a word. The ring now asks the shell's
// one dialog, and the grace and the run it starts are module state (models/sandbox/removal/removeSandbox.ts, removalRun.ts),
// so no dialog coming or going decides whether the removal happens.
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { REMOVAL_GRACE_MS, removalKey } from "./removalPlan";
import { type RemovalPlan, type RemovalSeams, runRemoval } from "./removalRun";
import {
    askRemoveSandbox,
    closeRemoveSandbox,
    removalGrace,
    removeSandboxAsked,
    startRemovalGrace,
    stopRemovalGrace,
} from "../../../../models/sandbox/removal/removeSandbox";
import { sandboxSummary } from "../../../../testing/sandboxSummary";
import { forgetOperations, operationAt } from "../../../../workbench/operations/operations";
import { useNotifications } from "../../../../workbench/notifications/notifications";

const row = sandboxSummary({ id: `sbx-setup`, name: `Half set up` });
const plan: RemovalPlan = { row, steps: [`account`], done: [], door: undefined, slug: undefined };

const seamsWith = (removeRow: RemovalSeams[`removeRow`]): RemovalSeams => ({ removeRow, onScreen: () => undefined, openDeleted: () => undefined });
// The press as the dialog makes it: the countdown, then the run, with nothing of the dialog in either.
const press = (seams: RemovalSeams): void => startRemovalGrace(row.id, REMOVAL_GRACE_MS, () => void runRemoval(plan, seams));

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    stopRemovalGrace();
    closeRemoveSandbox();
    forgetOperations();
    while (useNotifications().receipt.value !== undefined) {
        useNotifications().dismissReceipt();
    }
    jest.useRealTimers();
});

it(`removes the sandbox when the countdown ends, though the dialog that counted it down is gone`, async () => {
    const removeRow = jest.fn(() => Promise.resolve());
    askRemoveSandbox(row);
    press(seamsWith(removeRow));
    // The dialog goes: the layout it was drawn in crossed the phone's breakpoint, or the shell was left.
    closeRemoveSandbox();
    expect(removalGrace.value?.id).toBe(row.id);

    await advanceTimersByTimeAsync(REMOVAL_GRACE_MS);

    expect(removeRow).toHaveBeenCalledWith(row);
    // Nobody shows a dialog on a row that is gone, so the run is put away, and its end is said where the reader is.
    expect(operationAt(removalKey(row.id))).toBeUndefined();
    expect(useNotifications().receipt.value).toMatchObject({ tone: `done`, title: `Removed "Half set up"` });
});

it(`removes nothing once Undo took the press back`, async () => {
    const removeRow = jest.fn(() => Promise.resolve());
    press(seamsWith(removeRow));
    stopRemovalGrace();
    await advanceTimersByTimeAsync(REMOVAL_GRACE_MS);

    expect(removeRow).not.toHaveBeenCalled();
    expect(removalGrace.value).toBeUndefined();
});

it(`drops the countdown when the dialog is asked about another sandbox, and keeps it when shown again on the same one`, async () => {
    const removeRow = jest.fn(() => Promise.resolve());
    askRemoveSandbox(row);
    press(seamsWith(removeRow));
    askRemoveSandbox(row);
    expect(removalGrace.value?.id).toBe(row.id);

    askRemoveSandbox(sandboxSummary({ id: `sbx-other` }));
    await advanceTimersByTimeAsync(REMOVAL_GRACE_MS);
    expect(removeRow).not.toHaveBeenCalled();
});

it(`says a failure that ends with no dialog on it, with the way back to its retry`, async () => {
    press(seamsWith(() => Promise.reject(new Error(`the account service is down`))));
    await advanceTimersByTimeAsync(REMOVAL_GRACE_MS);

    const receipt = useNotifications().receipt.value;
    expect(receipt).toMatchObject({ tone: `problem`, detail: `the account service is down` });
    expect(operationAt(removalKey(row.id))?.state).toBe(`failed`);
    receipt?.actions?.[0]?.run();
    expect(removeSandboxAsked.value?.id).toBe(row.id);
});

// The machine goes first: the account's row taken away before it would leave a container nothing lists any more.
it(`keeps the sandbox on the account when its machine did not delete it`, async () => {
    const removeRow = jest.fn(() => Promise.resolve());
    const carry = (): Promise<void> => Promise.reject(new Error(`docker is not running`));
    const door = { relay: `here`, hostId: `here`, machineKey: `here`, machineLabel: `This computer`, severs: false, carry };
    await runRemoval({ row, steps: [`device`, `account`], done: [], door, slug: `half` }, seamsWith(removeRow));

    expect(removeRow).not.toHaveBeenCalled();
    expect(useNotifications().receipt.value).toMatchObject({ tone: `problem`, detail: `docker is not running` });
});
