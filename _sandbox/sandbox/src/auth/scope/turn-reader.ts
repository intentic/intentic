import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { Context } from "hono";
import { actorOfRequest, type AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { provesOwner } from "../../seams/workload-stamp.js";
import type { Caller } from "../auth.js";
import { rosterCaller } from "../members/member-caller.js";
import { runAsOf } from "../principal.js";
import { type ConversationReader, conversationReader, registryProvenance } from "./conversation-reader.js";

/* WHAT A TURN MAY READ OF THE FLEET (2026-11-04). An agent's CLIs (`agents show`, `agents find`, its children's reports)
 * reach the daemon with the per-boot agent token, which names no person, and such a caller used to read as the owner's own
 * tool: every conversation, a home and a private one included, whoever had started the turn asking. Now a turn reads as
 * the people it acts for, and only when it proves which turn it is (seams/workload-stamp.ts provesOwner): what every one
 * of its people may read (auth/fleet-scope.ts visibleTo), its own conversation always. A call with no proof, or one from
 * a conversation acting for nobody on the roster, reads only what is neither somebody's home nor private.
 * A person's own request (a bearer) reads as that person, as it always did, and an API key that acts as a bot as the bot. */

// Nobody in particular: reads a conversation only where no rule narrows it, so never a home but one's own (none) and never a private one.
const NOBODY: Caller = { email: "", tier: "collaborator" };

/** The people a conversation acts for, as callers the roster makes of them now; someone off the roster is nobody. */
export const turnPeople = async (services: Pick<Services, "agents" | "members" | "ownerEmail">, conversationId: string): Promise<Caller[]> => {
    const entry = services.agents.entry(conversationId);
    if (entry === undefined) {
        return [NOBODY];
    }
    const owner = await services.ownerEmail();
    const people = entry.identity.people ?? (entry.social.owner === undefined ? [] : [entry.social.owner.email]);
    // Unattended work with nobody in it acts for the sandbox's owner.
    const named = people.length === 0 && owner !== undefined ? [owner] : people;
    const members = await services.members.list();
    return named.map((email) => rosterCaller(owner, members, email) ?? NOBODY);
};

/** Whether everyone a conversation acts for runs this sandbox: its owner, or someone with Full access. A loopback daemon has one person, the owner. */
export const turnOperates = async (services: Pick<Services, "auth" | "agents" | "members" | "ownerEmail">, conversationId: string): Promise<boolean> =>
    services.auth === undefined || (await turnPeople(services, conversationId)).every(({ tier }) => tierAtLeast(tier, "maintainer"));

/** The reader for a fleet read: the person behind a bearer or the bot behind a key, else the proven turn's people, else nobody. */
export const turnReader = async (services: Pick<Services, "agents" | "members" | "ownerEmail">, c: Context<AppEnv>): Promise<ConversationReader> => {
    const provenance = registryProvenance(services.agents);
    const actor = actorOfRequest(c);
    if (actor.kind === "person" || runAsOf(actor) !== undefined) {
        return conversationReader(actor.reach, provenance);
    }
    const named = c.req.header("x-intentic-conversation");
    if (named === undefined || named === "" || !provesOwner(named, c.req.header("x-intentic-turn-proof"))) {
        return conversationReader(NOBODY, provenance);
    }
    return await conversationTurnReader(services, named);
};

/** What a turn of `conversationId` may read: its own conversation, and what every one of its people may. The caller has
 *  already settled that the turn asking is that conversation's: its proof here, or a runner it was placed on
 *  (runners/fleet/runner-fleet.routes.ts). */
export const conversationTurnReader = async (
    services: Pick<Services, "agents" | "members" | "ownerEmail">,
    conversationId: string,
): Promise<ConversationReader> => {
    const provenance = registryProvenance(services.agents);
    const readers = (await turnPeople(services, conversationId)).map((caller) => conversationReader(caller, provenance));
    return (id) => id === conversationId || readers.every((reads) => reads(id));
};
