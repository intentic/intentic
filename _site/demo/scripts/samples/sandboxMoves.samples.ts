import type { GroupSamples } from "./context.ts";

// A move onto the small server, whose agent the gate wants updated first: both answer its refusal, so the fleet is
// left as it was (daemon/moves/sandboxMoves.handler.ts).
export const sandboxMovesSamples: GroupSamples<`sandboxMoves`> = () => ({
    plan: { slug: `docs-site`, to: `mini-server` },
    start: { slug: `docs-site`, to: `mini-server` },
});
