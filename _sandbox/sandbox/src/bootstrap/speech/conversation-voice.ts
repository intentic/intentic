import { answeringRole } from "@intentic/sandbox-contract/schemas/roles";
import type { VoicePicks } from "@intentic/sandbox-contract/schemas/voice";
import type { Services } from "../../composition.js";
import { givenRole } from "../../conversations/home/home-role.js";
import { conversationProfile } from "../../conversations/registry/agents-store.js";

/**
 * The voices a conversation is answered in, over the sandbox's own: those of the role it answers as, so what is said back
 * sounds like who was called (schemas/roles.ts `answeringRole`). A role with voices and no name to call it by keeps its own.
 */
export const voicesFor = async (services: Pick<Services, "agents" | "members" | "roles">, conversationId: string): Promise<VoicePicks | undefined> => {
    const [roles, given] = await Promise.all([services.roles.list(), givenRole(services, conversationId)]);
    const entry = services.agents.entry(conversationId);
    const worn = given ?? (entry === undefined ? undefined : conversationProfile(entry).actsAs);
    const picks = { ...answeringRole(roles, worn)?.voices, ...roles.find((role) => role.id === worn)?.voices };
    return Object.keys(picks).length === 0 ? undefined : picks;
};
