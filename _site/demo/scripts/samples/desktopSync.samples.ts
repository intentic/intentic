import type { GroupSamples } from "./context.ts";

export const desktopSyncSamples: GroupSamples<`desktopSync`> = () => ({ status: undefined, pair: { query: { mode: `mirror` } }, revoke: { machine: `ada-pc` } });
