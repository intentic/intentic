import { homeConversationId, isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { assistantRoleOf } from "@intentic/sandbox-contract/schemas/members";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Reach } from "../../auth/actor.js";
import type { Services } from "../../composition.js";

// A GUIDED ASSISTANT: a home-only member's home conversation (home-conversation.ts) wearing a role whoever manages the
// sandbox gave it (sandbox-contract `assistantRoleOf`, on their roster row). Everything that differs from a home of
// one's own follows from whose it is to set up:
// - it wears that role on every turn, whoever or whatever starts it and whatever the request names (`givenRole`, asked
//   by the one preamble every turn takes, turn-routing.ts), read off the roster as it stands, so changing the role on the
//   People & access page changes the next turn;
// - it works by the role's prompt rather than by the home policy (home-policy.ts), which is about delegating code;
// - what it reaches is the role's access (access/principal-chain.ts personLimits), which may be more than its person's;
// - it is not private from the sandbox's owner (conversations/seal/), who may speak in it (`homeOpening`);
// - its person talks with it and does not run it: they stop what they asked for and nothing else (`stopRefusal`), and the
//   routes that undo, mute or put it away are not theirs (contract route-meta.ts `guided`).

/** The role a home conversation was given, as the roster says now; undefined for a home of one's own and any other conversation. */
export const givenRole = async (services: Pick<Services, "members">, conversationId: string | undefined): Promise<string | undefined> => {
    if (conversationId === undefined || !isHomeConversationId(conversationId)) {
        return undefined;
    }
    return assistantRoleOf((await services.members.list()).find((member) => homeConversationId(member.email) === conversationId));
};

const sameEmail = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const nameOf = (speaker: Extract<TurnSpeaker, { readonly kind: "person" }>): string => speaker.name ?? speaker.email;

/**
 * Why this caller may not stop, or take back, what these words set going; undefined when they may. A guest's own words are
 * theirs; another person's are not, and neither is what nobody typed (a phone's report, a time the agent set, an
 * automation) in an assistant somebody else set up. Anyone with more than a guest's access works the board as before.
 */
export const stopRefusal = (caller: Reach, speaker: TurnSpeaker | undefined): string | undefined => {
    if (tierAtLeast(caller.tier, "viewer")) {
        return undefined;
    }
    if (speaker?.kind === "person") {
        return caller.email !== undefined && sameEmail(speaker.email, caller.email)
            ? undefined
            : `${nameOf(speaker)} asked for this, so it is theirs to stop.`;
    }
    return assistantRoleOf(caller) === undefined ? undefined : "Your assistant is doing this for whoever set it up, so it is theirs to stop.";
};

/** `stopRefusal` as a route answers it. */
export const refuseUnlessTheirsToStop = (context: Pick<OrpcContext, "actor">, speaker: TurnSpeaker | undefined): void => {
    const refusal = stopRefusal(context.actor.reach, speaker);
    if (refusal !== undefined) {
        throw new ORPCError("FORBIDDEN", { message: refusal });
    }
};
