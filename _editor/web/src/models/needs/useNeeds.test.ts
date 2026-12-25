// The one list every need card, the dock and the board read, stale after any answer, a refused one included.
import "@intentic/testing/dom";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup } from "../../testing/inSetup";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { useNeeds } from "./useNeeds";

const needsKey = rpcKey(`needs.list`, { asks: `true` });

afterEach(() => queryClient.clear());

it(`reads the list again when an answer is refused, since the need may have been answered elsewhere`, async () => {
    queryClient.setQueryData(needsKey, []);
    const client = fakeSandboxRpc({ needs: { answer: () => Promise.reject(new Error(`That need is already met`)) } });
    const { result, stop } = inSetup(() => useNeeds(client), { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
    await expect(result.answer.mutateAsync({ id: `need-1`, answer: { kind: `approve` } })).rejects.toThrow(`already met`);
    expect(queryClient.getQueryState(needsKey)?.isInvalidated).toBe(true);
    stop();
});
