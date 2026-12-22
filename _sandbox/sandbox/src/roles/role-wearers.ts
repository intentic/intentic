import { assistantRoleOf } from "@intentic/sandbox-contract/schemas/members";
import { isBuiltInRole } from "@intentic/sandbox-contract/schemas/roles";
import { ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";

// WHO STILL WEARS A CARD, asked before it goes: an automation naming a card that no longer exists runs with no tools and
// no accounts (roles.ts `turnRole`), silently, on every fire until somebody reads its transcript, and so would the
// assistant of a person it was given to. So a card an automation, one of its sender rules or a person's assistant wears
// is not removed; the refusal names them, to re-point first.

type WearerDeps = Pick<Services, "automations" | "members">;

// The automations naming this card, as their own role or a sender rule's, by id.
const automationsWearing = async (services: WearerDeps, id: string): Promise<string[]> =>
    (await services.automations.list())
        .filter((automation) => automation.actsAs === id || (automation.senders?.rules ?? []).some((rule) => rule.actsAs === id))
        .map((automation) => automation.id);

// The people whose assistant wears this card (members.ts `assistantRoleOf`), by address.
const assistantsWearing = async (services: WearerDeps, id: string): Promise<string[]> =>
    (await services.members.list()).filter((member) => assistantRoleOf(member) === id).map((member) => member.email);

// Refuses removing a built-in, which is no card, and a card something still wears.
export const refuseUnlessRemovable = async (services: WearerDeps, id: string): Promise<void> => {
    if (isBuiltInRole(id)) {
        throw new ORPCError("BAD_REQUEST", { message: `"${id}" is a built-in role: it is always there and cannot be removed` });
    }
    const [wearing, given] = await Promise.all([automationsWearing(services, id), assistantsWearing(services, id)]);
    if (wearing.length > 0) {
        throw new ORPCError("CONFLICT", {
            message: `still worn by ${wearing.length === 1 ? "the automation" : "the automations"} ${wearing.join(", ")}: point ${wearing.length === 1 ? "it" : "them"} at another role first, or they would run with no tools and no accounts`,
        });
    }
    if (given.length > 0) {
        throw new ORPCError("CONFLICT", {
            message: `still worn by the ${given.length === 1 ? "assistant" : "assistants"} of ${given.join(", ")}: give ${given.length === 1 ? "it" : "them"} another role first, on the People & access page, or ${given.length === 1 ? "it" : "they"} would have no tools and no accounts`,
        });
    }
};

// Refuses a card taking a built-in's id: the built-in would win every turn that named it, so the card would never be worn.
export const refuseBuiltInId = (id: string): void => {
    if (isBuiltInRole(id)) {
        throw new ORPCError("BAD_REQUEST", { message: `"${id}" is the id of a built-in role; give this one another name` });
    }
};
