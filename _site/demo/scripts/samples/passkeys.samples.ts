import type { GroupSamples } from "./context.ts";

export const passkeysSamples: GroupSamples<`passkeys`> = () => ({
    list: undefined,
    registerOptions: undefined,
    register: { response: { id: `c21va2U`, rawId: `c21va2U`, type: `public-key`, response: { clientDataJSON: `e30`, attestationObject: `oA` } } },
    // Required first: recovery codes exist only while one is.
    setPolicy: { required: true },
    mintRecovery: undefined,
    remove: { id: `c21va2U` },
});
