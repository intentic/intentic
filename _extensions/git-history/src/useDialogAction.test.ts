import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { unstubbed } from "@intentic/testing";
import { effectScope } from "vue";
import { bindHost } from "./host.js";
import { useDialogAction } from "./useDialogAction.js";

// The history tab's one dialog box, aimed at whichever commit action was opened last. These hold that an action's answer
// belongs to the dialog it was pressed in: a dialog opened since is neither closed nor annotated by it; and that the
// action is not the tab's to lose: a tab reopened while it runs offers no second one, and an answer that lands with no
// tab open is a receipt, then the next tab's line.

interface Opened {
    readonly kind: string;
    readonly sha: string;
}

const CHERRY_PICK: Opened = { kind: `cherry-pick`, sha: `a1b2c3d` };
const REVERT: Opened = { kind: `revert`, sha: `e4f5a6b` };
const WORDS = { what: `Cherry-pick commit`, failed: `Action failed.` };

// The host's operations ledger is the session fake's; its receipts are what the reader would have been told.
let receipts: readonly object[] = [];
beforeEach(() => {
    resetSandboxScope();
    const session = fakeSessionApi();
    receipts = session.receipts;
    bindHost(unstubbed<IntenticApi>(`host`, session.api));
});

// One history tab's dialog box on the repository, as it sets up; `close` is the tab going.
const openTab = () => {
    const scope = effectScope();
    const dialog = scope.run(() => useDialogAction<Opened>(`root`))!;
    return Object.assign(dialog, { closeTab: (): void => scope.stop() });
};

// An action pressed in the open dialog whose answer the test hands out when it chooses.
const pressed = (dialog: ReturnType<typeof useDialogAction<Opened>>) => {
    const answer = Promise.withResolvers<string | undefined>();
    const acted = jest.fn((_opened: Opened) => answer.promise);
    const running = dialog.run(acted, WORDS);
    return { acted, running, answer };
};

test(`a refusal whose dialog was closed and another opened is said on the tab's line, not under the new dialog`, async () => {
    const dialog = openTab();
    dialog.open(CHERRY_PICK);
    const press = pressed(dialog);
    expect(press.acted).toHaveBeenCalledWith(CHERRY_PICK);
    dialog.close();
    dialog.open(REVERT);

    press.answer.resolve(`Could not cherry-pick cleanly.`);
    await press.running;
    expect(dialog.pending.value).toBe(REVERT);
    expect(dialog.error.value).toBeUndefined();
    expect(dialog.outcome.value).toBe(`Could not cherry-pick cleanly.`);
    expect(dialog.acting.value).toBe(false);
});

test(`a success does not close a dialog opened since`, async () => {
    const dialog = openTab();
    dialog.open(CHERRY_PICK);
    const press = pressed(dialog);
    dialog.close();
    dialog.open(REVERT);

    press.answer.resolve(undefined);
    await press.running;
    expect(dialog.pending.value).toBe(REVERT);
    expect(dialog.outcome.value).toBeUndefined();
});

test(`a failure thrown after its dialog closed is said on the tab's line by its message`, async () => {
    const dialog = openTab();
    dialog.open(CHERRY_PICK);
    const press = pressed(dialog);
    dialog.close();

    press.answer.reject(new Error(`index.lock exists`));
    await press.running;
    expect(dialog.pending.value).toBeUndefined();
    expect(dialog.outcome.value).toBe(`index.lock exists`);
});

test(`its own dialog still open: a refusal is said under it, and a success closes it`, async () => {
    const dialog = openTab();
    dialog.open(CHERRY_PICK);
    const refused = pressed(dialog);
    refused.answer.resolve(`Could not cherry-pick cleanly.`);
    await refused.running;
    expect(dialog.pending.value).toBe(CHERRY_PICK);
    expect(dialog.error.value).toBe(`Could not cherry-pick cleanly.`);
    expect(dialog.outcome.value).toBeUndefined();

    const done = pressed(dialog);
    expect(dialog.error.value).toBeUndefined();
    done.answer.resolve(undefined);
    await done.running;
    expect(dialog.pending.value).toBeUndefined();
});

test(`an answer that lands with no tab open is a receipt, then the next tab's line until it closes`, async () => {
    const tab = openTab();
    tab.open(CHERRY_PICK);
    const press = pressed(tab);
    tab.closeTab();

    const reopened = openTab();
    expect(reopened.acting.value).toBe(true);
    reopened.open(REVERT);
    const second = pressed(reopened);
    expect(second.acted).not.toHaveBeenCalled();
    reopened.closeTab();

    press.answer.resolve(`Could not cherry-pick cleanly.`);
    await press.running;
    expect(receipts).toEqual([{ tone: `problem`, title: `Could not cherry-pick cleanly.` }]);

    const next = openTab();
    expect(next.acting.value).toBe(false);
    expect(next.outcome.value).toBe(`Could not cherry-pick cleanly.`);
    next.closeTab();
    const after = openTab();
    expect(after.outcome.value).toBeUndefined();
    after.closeTab();
});

test(`a success with no tab open is a receipt worded from what was pressed`, async () => {
    const tab = openTab();
    tab.open(CHERRY_PICK);
    const press = pressed(tab);
    tab.closeTab();
    press.answer.resolve(undefined);
    await press.running;
    expect(receipts).toEqual([{ tone: `done`, title: `Cherry-pick commit — done` }]);
});
