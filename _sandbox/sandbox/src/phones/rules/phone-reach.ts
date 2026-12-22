import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { principalsOf } from "../../access/principal-chain.js";
import { rosterReader } from "../../auth/members/member-caller.js";
import type { Services } from "../../composition.js";
import type { PhoneReader } from "./phone-rules.js";

// Which phones' rules a conversation may read, and ask to change: those every person it acts for may see for themselves
// (phone-rules.ts `get`), so an assistant shows its person no phone they do not carry, and somebody writing in another
// person's conversation widens nothing. One that acts for nobody is the sandbox's own work, which its owner set going.

type Reach = Pick<Services, "agents" | "ownerEmail" | "members">;

/** How each person behind a conversation reads phones; one reader who manages for a conversation that acts for nobody. */
export const phoneReadersOf = async (services: Reach, conversationId: string | undefined): Promise<readonly PhoneReader[]> => {
    const { people, services: bots } = principalsOf((id) => services.agents.entry(id), conversationId);
    if (people.length === 0) {
        // A bot acts for its steward and is held to its own access, which says nothing of phones.
        return bots.length === 0 ? [{ manages: true }] : [{ manages: false }];
    }
    const roster = await rosterReader(() => services)();
    return people.map((email) => {
        const caller = roster.callerOf(email);
        return { email, manages: caller !== undefined && tierAtLeast(caller.tier, "maintainer") };
    });
};

/** Whether every person behind a conversation may see this phone's rules. */
export const maySeePhone = async (services: Reach & Pick<Services, "phoneRules">, conversationId: string, phone: string): Promise<boolean> => {
    const seen = await Promise.all(
        (await phoneReadersOf(services, conversationId)).map((reader) => services.phoneRules.list(reader).then((states) => states.some((state) => state.phone === phone))),
    );
    return seen.length > 0 && seen.every(Boolean);
};
