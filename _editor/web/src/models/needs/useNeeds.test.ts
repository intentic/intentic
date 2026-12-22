// The one list every need card, the dock and the board read: asked so that the daemon answers it, and stale after any
// answer, refused ones included, so a card whose need was answered elsewhere stops offering its buttons.
import "@intentic/testing/dom";
import { NeedsQuerySchema } from "@intentic/sandbox-contract/schemas/needs";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup } from "../../testing/inSetup";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { needsKey, useNeeds } from "./useNeeds";

afterEach(() => queryClient.clear());

it(`asks for the list in words the daemon takes from an address`, () => {
    expect(NeedsQuerySchema.parse(needsKey[1])).toEqual({ asks: true });
});

it(`reads the list again when an answer is refused, since the need may have been answered elsewhere`, async () => {
    queryClient.setQueryData(needsKey, []);
    const client = fakeSandboxRpc({ needs: { answer: async () => Promise.reject(new Error(`That need is already met`)) } });
    const { result, stop } = inSetup(() => useNeeds(client), { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
    await expect(result.answer.mutateAsync({ id: `need-1`, answer: { kind: `approve` } })).rejects.toThrow(`already met`);
    expect(queryClient.getQueryState(needsKey)?.isInvalidated).toBe(true);
    stop();
});
