import type { GroupSamples } from "./context.ts";

// The small server needs an agent update before it can receive a move (daemon/moves/sandboxMoves.handler.ts).
export const sandboxMovesSamples: GroupSamples<`sandboxMoves`> = () => ({
    plan: { slug: `docs-site`, to: `mini-server` },
    start: { slug: `docs-site`, to: `mini-server` },
    evacuatePlan: { from: `ada-pc`, to: `mini-server`, slugs: [`docs-site`] },
    evacuate: { from: `ada-pc`, to: `mini-server`, slugs: [`docs-site`] },
});
