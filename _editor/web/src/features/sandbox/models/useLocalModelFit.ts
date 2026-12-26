import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { computed, type ComputedRef } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// What this machine can run, read from the daemon rather than reasoned about here: a cgroup cap, the memory free now,
// and weights already on disk are all facts only the sandbox holds. The connect view's local
// lane draws entirely from this. The daemon pushes `local-models` as a download's bytes move and
// when it ends, which is what reads this again.

export interface LocalModelFitView {
    readonly fit: ComputedRef<LocalModelFitResponse | undefined>;
    readonly refetch: () => Promise<unknown>;
}

// Deletes a curated model's downloaded weights; the answer is the machine's fit as it now stands, so the lane redraws
// on the press. Refused by the daemon while a connection still runs on those weights.
export const deleteLocalModelWeights = async (model: string): Promise<void> => {
    queryClient.setQueryData(rpcKey(`endpoints.localModelFit`), await sandboxRpc.endpoints.localModelDelete({ model }));
};

export const useLocalModelFit = (): LocalModelFitView => {
    const { query } = useSandboxQuery(rpcQuery(`endpoints.localModelFit`));
    return {
        fit: computed(() => query.data.value),
        refetch: () => query.refetch(),
    };
};
