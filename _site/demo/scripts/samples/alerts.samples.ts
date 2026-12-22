import type { GroupSamples } from "./context.ts";

// An alert stands only on a visit whose address asks for one, so the answer here is the fixture's refusal of an unknown id.
export const alertsSamples: GroupSamples<`alerts`> = () => ({
    list: undefined,
    answer: { id: `alert_launch`, answer: { kind: `skip` } },
});
