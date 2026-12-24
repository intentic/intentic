// Which providers read as one thing: the model picker's lane and the Usage tab's filter pill must agree.
import { TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import { endpointProviders, LOCAL_MODELS_GROUP, providerDisplayLabel, providerGroup } from "../../../models/providers/providerCatalog";

// Spend is never pruned, so a deleted card's provider id lingers in the ledger, where nothing says what kind of card it
// was: unfolded, the ledger grew a pill per deleted model.
it(`folds this machine's models into one group, a deleted card's among them, and leaves the rest their own`, () => {
    endpointProviders.value = [
        { id: TRIAL_PROVIDER, label: `Free trial`, kind: `endpoint` },
        { id: `endpoint/qwen3-5-64k`, label: `qwen3-5-64k`, kind: `localmodel` },
        { id: `endpoint/vllm-box`, label: `vllm-box`, kind: `endpoint` },
    ];

    expect([`endpoint/qwen3-5-64k`, `endpoint/llama-test`].map(providerGroup)).toEqual([LOCAL_MODELS_GROUP, LOCAL_MODELS_GROUP]);
    for (const own of [`endpoint/vllm-box`, TRIAL_PROVIDER, `claude`]) {
        expect(providerGroup(own)).toBe(own);
    }
    expect(providerDisplayLabel(`endpoint/llama-test`)).toBe(`llama-test`);
});
