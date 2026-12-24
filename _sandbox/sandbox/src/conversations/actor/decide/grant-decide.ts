import type { Decision } from "../conversation-decide.js";
import type { ConversationState } from "../conversation-state.js";
import { unchanged } from "./decision-parts.js";

// How long a restored grant waits for the re-run it was given for; past it, the gate asks again.
const RESTORED_GRANT_TTL_MS = 10 * 60_000;

// Only the tool it was granted for takes it, and only fresh; a stale one stays until the next grant replaces it.
export const onGrantTaken = (state: ConversationState, tool: string, now: number): Decision<{ readonly always: boolean } | undefined> => {
    const { grant } = state;
    if (grant === undefined || grant.tool !== tool || now - grant.grantedAt > RESTORED_GRANT_TTL_MS) {
        return unchanged(state, undefined);
    }
    return unchanged({ ...state, grant: undefined }, { always: grant.always });
};
