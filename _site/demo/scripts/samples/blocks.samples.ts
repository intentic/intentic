import type { GroupSamples } from "./context.ts";

// One block of the fixture kept, another lifted, and one of the smoke's own added.
export const blocksSamples: GroupSamples<`blocks`> = () => ({
    list: undefined,
    inputs: { limit: 20 },
    add: { all: [{ name: `github.account`, value: `99` }], kind: `spam`, why: `Only links.` },
    keep: { id: `b7f21c` },
    lift: { id: `b90e44` },
    check: { inputs: [[{ name: `github.account`, value: `99` }]] },
});
