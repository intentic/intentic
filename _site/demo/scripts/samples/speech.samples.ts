import type { GroupSamples } from "./context.ts";

export const speechSamples: GroupSamples<`speech`> = () => ({ status: {}, prepare: { query: { lang: `pl` } }, voices: undefined, models: undefined, removeModel: { model: `whisper` }, claimWake: { device: `smoke-device` } });
