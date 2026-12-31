import { sandboxRef } from "@intentic/extension-api";

// How many asks that are no chat's stand in Attention (features/asks/), for the count the Agents tile wears (useAgents-fleet
// `attention`): they are gathered from stores the fleet's own does not read, so the shell's one watch writes it
// (useBoardAsks.trackAsks).
export const asksStanding = sandboxRef(() => 0);
