// A clean the disk-pressure surfaces start (the attention row, the phone menu, the getting-started errand) is the Disk
// card's own run: the card holds its buttons while it goes, and once opened reads what it freed the way it reads its
// own. Each used to start the run itself and store its own shape under the one key, and the card, reading the pressure
// surfaces' single result as a list, threw where it should have said what went. Both now start it through
// useStorageClean, so the run always holds a result per category; two callers stand for the two surfaces here.
import type { StorageCategoryId, StorageCleanResult } from "@intentic/sandbox-contract/schemas/metrics";
import { formatBytes } from "@intentic/ui/format";
import { activeSandboxScope, SANDBOX_SCOPE } from "../../../../client/sandbox/scope/useSandboxScope";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { inSetup, provided } from "../../../../testing/inSetup";
import { forgetOperations } from "../../../../workbench/operations/operations";
import { storageCategoryLabel } from "./storageCategories";
import { useStorageClean } from "./storageClean";
import { cleanedNotice } from "./storageView";

// The daemon's clean, answered when the test says so, so the run can be watched while it goes.
let answer: (() => void) | undefined;
const cleanStorage = jest.fn(
    ({ category }: { category: StorageCategoryId }): Promise<StorageCleanResult> =>
        new Promise((resolve) => {
            answer = () => resolve({ category, freedBytes: 2048, removed: 3, kept: 0, failed: 0 });
        }),
);
const scope = { ...activeSandboxScope, rpc: fakeSandboxRpc({ system: { cleanStorage: (input) => cleanStorage(input) } }) };

const stops: (() => void)[] = [];
const mount = () => {
    const { result, stop } = inSetup(() => useStorageClean(), { provides: [provided(SANDBOX_SCOPE, scope)] });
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
    expect(cleanStorage).toHaveBeenCalledWith({ category: `buildOutputs` });
    // Ended: a list, as the card reads its own, and the sentence it says about it.
    const results = card.cleaning.value.value ?? [];
    expect(results).toEqual([{ category: `buildOutputs`, freedBytes: 2048, removed: 3, kept: 0, failed: 0 }]);
    expect(cleanedNotice(results)).toEqual({ tone: `info`, title: `Freed ${formatBytes(2048)} from ${storageCategoryLabel(`buildOutputs`)}.` });
});
