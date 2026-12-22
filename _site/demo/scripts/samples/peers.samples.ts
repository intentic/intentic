import type { GroupSamples } from "./context.ts";

export const peersSamples: GroupSamples<`peers`> = () => ({
    hosts: undefined,
    browsers: undefined,
    phones: undefined,
    pairPhone: { query: { id: `smoke-phone` } },
    wakePhone: { id: `smoke-phone`, token: `smoke`, channel: { kind: `relay`, url: `https://push.smoke.example`, deviceId: `smoke`, secret: `smoke` } },
    removePhone: { id: `smoke-phone` },
    runners: undefined,
    syncRunnerDefinition: { id: `build-box` },
    labelRunner: { id: `build-box`, label: `Smoke` },
    removeRunner: { id: `old-thinkpad` },
});
