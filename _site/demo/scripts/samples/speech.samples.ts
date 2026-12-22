import type { GroupSamples } from "./context.ts";

export const speechSamples: GroupSamples<`speech`> = () => ({ status: {}, prepare: { query: { lang: `pl` } }, voices: undefined, claimWake: { device: `smoke-device` } });
