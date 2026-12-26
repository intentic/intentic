import { conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import type { Caller } from "../auth/auth.js";
import type { Services } from "../composition.js";
import type { HeldWakes } from "./held-wakes-store.js";

/**
 * The held wakes a caller is shown, and the names of any file in the queue this build cannot read: reported, never
 * dropped. A held wake carries the message that woke it, so it is shown only to those who may read the conversation it
 * continues. The board's list of them and every count of them ask here (conversations/attention.routes.ts).
 */
export const heldWakesShown = async (services: Pick<Services, "agents" | "heldWakes">, caller: Caller | undefined): Promise<HeldWakes> => {
    const { wakes, unreadable } = await services.heldWakes.read();
    const reads = conversationReader(caller, registryProvenance(services.agents));
    return { wakes: wakes.filter((wake) => reads(wake.conversationId)), unreadable };
};
