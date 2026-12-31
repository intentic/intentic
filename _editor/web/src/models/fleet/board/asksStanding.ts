import { sandboxRef } from "@intentic/extension-api";

// How many asks that are no chat's stand in Attention (features/asks/), for the count the Agents tile wears (useAgents-fleet
// `attention`): they are gathered from stores the fleet's own does not read, so the shell's one watch writes it
// (useBoardAsks.trackAsks).
export const asksStanding = sandboxRef(() => 0);

// Whether the one card of findings that wait on the reader stands there too, 1 or 0 (features/inbox/useOwedFindings.ts
// `trackFindings`).
export const findingsStanding = sandboxRef(() => 0);
