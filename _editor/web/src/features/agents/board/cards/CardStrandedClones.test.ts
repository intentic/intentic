import "@intentic/testing/dom";
import { inSetup } from "../../../../testing/inSetup";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { forgetOperations, operationRunning } from "../../../../workbench/operations/operations";
import { useCloneSettlement } from "./useCloneSettlement";

afterEach(forgetOperations);

it(`holds both presses on a redrawn clone and keeps a refusal that arrived with its card closed`, async () => {
    const fold = Promise.withResolvers<void>();
    const settle = jest.fn(() => fold.promise);
    const mount = () =>
        inSetup(() =>
            useCloneSettlement(
                () => `a`,
                async () => {},
                settle,
            ),
        );
    const first = mount();
    const writing = first.result.settle(`api/vendor`, `fold`, 2, `Fold`);
    first.stop();
    expect(operationRunning(`agents/a/clone/api/vendor`)).toBe(true);
    const back = mount();
    expect(back.result.busy.value).toBe(true);
    expect(back.result.pending(`api/vendor`)).toBe(true);
    expect(await back.result.settle(`api/vendor`, `adopt`, undefined, `Adopt`)).toBeUndefined();
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith(`a`, `api/vendor`, `fold`, 2);
    back.stop();
    fold.reject(new Error(`checkout locked`));
    await writing;
    const { receipt, dismissReceipt } = useNotifications();
    expect(receipt.value).toMatchObject({ tone: `problem`, detail: `checkout locked` });
    const ended = mount();
    expect(ended.result.failed.value?.detail).toBe(`checkout locked`);
    ended.stop();
    dismissReceipt();
});
