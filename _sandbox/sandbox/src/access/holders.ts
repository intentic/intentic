import type { AccessHolder } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Services } from "../composition.js";

/**
 * Everyone each access profile holds, by its id: the people whose rows name it, the services that do, and the role cards
 * it lists. Read once for every profile, so the list that shows them and the removal that refuses over them agree.
 */
export const holdersOf = async (services: Pick<Services, "accessProfiles" | "members" | "services" | "roles">): Promise<ReadonlyMap<string, readonly AccessHolder[]>> => {
    const [profiles, people, bots, cards] = await Promise.all([
        services.accessProfiles.list(),
        services.members.list(),
        services.services.list(),
        services.roles.list(),
    ]);
    const nameOf = (entry: { readonly id: string; readonly label?: string | undefined }): string => entry.label ?? entry.id;
    return new Map(
        profiles.map(({ id, roles = [] }) => [
            id,
            [
                ...people.filter((person) => person.profile === id).map(({ email }): AccessHolder => ({ kind: "person", id: email, name: email })),
                ...bots.filter((bot) => bot.profile === id).map((bot): AccessHolder => ({ kind: "bot", id: bot.id, name: nameOf(bot) })),
                ...cards.filter((card) => roles.includes(card.id)).map((card): AccessHolder => ({ kind: "role", id: card.id, name: nameOf(card) })),
            ],
        ]),
    );
};
