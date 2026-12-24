import type { GroupSamples } from "./context.ts";

export const shareSamples: GroupSamples<`share`> = ({ fleet }) => ({
    turns: { id: fleet.REVIEW_AGENT_ID },
});
