import { supervisorOf } from "../../auth/principal.js";
import type { PersistedAgent } from "../registry/agents-store.js";

type Started = Pick<PersistedAgent, "id" | "identity">;

// Further up than any nesting the sandbox allows (SUBAGENT_DEPTH), so a loop in the records cannot hold a turn; the same
// bound agent/run/decide/proceed.ts walks the same chain with.
const MAX_HOPS = 16;

/** The top of the tree a conversation hangs in, walked up the conversations that started it (supervisorOf); its own id where
 *  none did. Where a record up the chain is gone, the last id named stands. Undefined for no conversation. */
export const rootConversationOf = (entry: Started | undefined, entryOf: (id: string) => Started | undefined): string | undefined => {
    let key = entry?.id;
    let current = entry;
    for (let hop = 0; current !== undefined && hop < MAX_HOPS; hop += 1) {
        const up = supervisorOf(current.identity);
        if (up === undefined) {
            break;
        }
        key = up;
        current = entryOf(up);
    }
    return key;
};
