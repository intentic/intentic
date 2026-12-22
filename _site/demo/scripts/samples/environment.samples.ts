import type { GroupSamples } from "./context.ts";

export const environmentSamples: GroupSamples<`environment`> = ({ sandbox, host }) => ({
    view: undefined,
    contents: {},
    rebuildWhenIdle: { host, hash: `sha256:1f4c9ab2` },
    cancelRebuildWhenIdle: undefined,
    devSwapWhenIdle: { host },
    cancelDevSwapWhenIdle: undefined,
    decideRuntimeInstall: { tool: `tsx`, decision: `dismiss` },
    approve: { hash: sandbox.demoEnvironment().proposal?.hash ?? `` },
    reject: undefined,
    remove: { block: `playwright` },
});
