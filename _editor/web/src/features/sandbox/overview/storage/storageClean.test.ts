// A clean the disk-pressure surfaces start (the attention row, the phone menu, the getting-started errand) is the Disk
// card's own run: the card holds its buttons while it goes, and once opened reads what it freed the way it reads its
// own. Each used to start the run itself and store its own shape under the one key, and the card, reading the pressure
// surfaces' single result as a list, threw where it should have said what went. Both now start it through
// useStorageClean, so the run always holds a result per category; two callers stand for the two surfaces here.
import type { StorageCategoryId, StorageCleanResult } from "@intentic/sandbox-contract/schemas/metrics";
import { formatBytes } from "@intentic/ui/format";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { inSetup } from "../../../../testing/inSetup";
import { forgetOperations } from "../../../../workbench/operations/operations";
import { storageCategoryLabel } from "./storageCategories";
import { cleanedNotice } from "./storageView";

// The daemon's clean, answered when the test says so, so the run can be watched while it goes.
let answer: (() => void) | undefined;
const cleanStorage = jest.fn(
    ({ category }: { category: StorageCategoryId }, _options?: { context?: { at?: string | undefined } }): Promise<StorageCleanResult> =>
        new Promise((resolve) => {
            answer = () => resolve({ category, freedBytes: 2048, removed: 3, kept: 0, failed: 0 });
        }),
);
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): a clean goes to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ system: { cleanStorage: (input, options) => cleanStorage(input, options) } }),
}));
const { useStorageClean } = await import("./storageClean");

const stops: (() => void)[] = [];
const mount = () => {
    const { result, stop } = inSetup(() => useStorageClean());
    stops.push(stop);
    return result;
};

afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
    forgetOperations();
    cleanStorage.mockClear();
    answer = undefined;
    activeSandboxId.value = undefined;
});

it(`holds a clean pressed on one surface as a result per category, which the other reads and says`, async () => {
    const pressure = mount();
    const pressed = pressure.clean([`buildOutputs`]);

    // Running: the card opened meanwhile sees the same run, and starts no second clean.
    const card = mount();
    expect(card.cleaning.busy.value).toBe(true);
    expect(await card.clean([`logs`])).toBe(false);
    expect(cleanStorage).toHaveBeenCalledTimes(1);

    answer?.();
    expect(await pressed).toBe(true);
    expect(cleanStorage.mock.calls[0]?.[0]).toEqual({ category: `buildOutputs` });
    // Ended: a list, as the card reads its own, and the sentence it says about it.
    const results = card.cleaning.value.value ?? [];
    expect(results).toEqual([{ category: `buildOutputs`, freedBytes: 2048, removed: 3, kept: 0, failed: 0 }]);
    expect(cleanedNotice(results)).toEqual({ tone: `info`, title: `Freed ${formatBytes(2048)} from ${storageCategoryLabel(`buildOutputs`)}.` });
});

it(`cleans every category in the sandbox it was pressed on, though the window switches meanwhile`, async () => {
    activeSandboxId.value = `sbx_1`;
    const pressed = mount().clean([`buildOutputs`, `logs`]);
    activeSandboxId.value = `sbx_2`;
    answer?.();
    await new Promise((resolve) => setTimeout(resolve));
    answer?.();
    await pressed;
    expect(cleanStorage.mock.calls.map(([input, options]) => [input.category, options?.context?.at])).toEqual([
        [`buildOutputs`, `sbx_1`],
        [`logs`, `sbx_1`],
    ]);
});
