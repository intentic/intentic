import type { GroupSamples } from "./context.ts";

export const enginesSamples: GroupSamples<`engines`> = () => ({ view: undefined, update: { id: `claude` }, revert: { id: `claude` }, setChannel: { id: `codex`, kind: `blessed` } });
