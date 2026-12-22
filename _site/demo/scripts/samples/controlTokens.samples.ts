import type { GroupSamples } from "./context.ts";

export const controlTokensSamples: GroupSamples<`controlTokens`> = () => ({ list: undefined, mint: { label: `smoke`, scope: `drive` }, revoke: { id: `ct_new` } });
