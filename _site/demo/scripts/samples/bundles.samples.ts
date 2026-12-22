import type { GroupSamples } from "./context.ts";

export const bundlesSamples: GroupSamples<`bundles`> = () => ({
    list: undefined,
    start: { query: {} },
    ticket: { query: { name: `smoke.tar.gz` } },
    remove: { query: { name: `smoke.tar.gz` } },
});
