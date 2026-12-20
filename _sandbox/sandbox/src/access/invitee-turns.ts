import type { Service } from "@intentic/sandbox-contract/schemas/services";
import type { Member } from "../auth/auth.js";
import { type ChainEntry, principalsOf } from "./principal-chain.js";

/* WHOSE TURNS RUN IN THE JAIL BECAUSE OF WHO THEY ACT FOR (2026-12-20).
 *
 * An unfenced turn runs as root in the container: it can read the daemon's files, every transcript on /history and the
 * workspace's secrets on disk. That is the owner's to do, and Full access (a maintainer) holds the owner's operating
 * authority already (the terminal, revealing a secret), so a box around their turns would hold nothing they could not
 * reach another way. For anyone else it undid what their access says: a person held to no connections could have their
 * agent read the vault the daemon spends from. So a conversation acting for anyone but the owner and maintainers runs
 * each turn in the whole-workspace jail (agent/run/placement/jail-placement.ts), as every turn does while conversations
 * can be private. Fenced conversations (someone holding narrowed folders) are already in a sandbox of their own.
 *
 * Anyone the conversation acts for counts, its parents' people included (principal-chain.ts principalsOf): a person on
 * the roster below Full access, someone the roster no longer names, and a bot (a service) whose steward is either, or
 * that no longer exists. Read live, so a re-grade applies from the next turn. */

export interface InviteeDeps {
    readonly ownerEmail: () => Promise<string | undefined>;
    readonly members: { readonly list: () => Promise<readonly Pick<Member, "email" | "tier">[]> };
    readonly services: { readonly list: () => Promise<readonly Pick<Service, "id" | "steward">[]> };
    readonly entry: (id: string) => ChainEntry | undefined;
}

// Who a turn starting now adds before the conversation has latched them: the person asking, the bot it runs as.
export interface InviteeAlso {
    readonly people?: readonly string[] | undefined;
    readonly services?: readonly string[] | undefined;
}

const lower = (email: string): string => email.toLowerCase();

/** Whether anyone here could have a conversation act for them below Full access: a roster row that is neither the owner
 * nor a maintainer, or a bot whose steward is one. Over-counts (a viewer starts no turn) on the jail's safe side. */
export const rosterHasInvitees = async (deps: Omit<InviteeDeps, "entry">): Promise<boolean> => {
    const ownerEmail = await deps.ownerEmail();
    if (ownerEmail === undefined) {
        return false;
    }
    const owner = lower(ownerEmail);
    const roster = await deps.members.list();
    const full = (email: string): boolean => lower(email) === owner || roster.some((row) => lower(row.email) === lower(email) && row.tier === "maintainer");
    if (!roster.every((row) => full(row.email))) {
        return true;
    }
    return (await deps.services.list()).some((bot) => !full(bot.steward));
};

/** Whether a conversation acts for anyone other than the owner and Full access members. */
export const actsForInvitee = async (deps: InviteeDeps, conversationId: string | undefined, also: InviteeAlso = {}): Promise<boolean> => {
    const latched = principalsOf(deps.entry, conversationId);
    const people = new Set([...latched.people, ...(also.people ?? [])].map(lower));
    const bots = new Set([...latched.services, ...(also.services ?? [])]);
    // Nobody (an automation acting for the owner, a turn with no conversation): it acts for the owner.
    if (people.size === 0 && bots.size === 0) {
        return false;
    }
    const ownerEmail = await deps.ownerEmail();
    // No owner bound yet: nobody can have been invited, since only an owner grants a place on the roster.
    if (ownerEmail === undefined) {
        return false;
    }
    const owner = lower(ownerEmail);
    // The owner alone: nothing to read, as before services existed.
    if (bots.size === 0 && [...people].every((email) => email === owner)) {
        return false;
    }
    const roster = await deps.members.list();
    const holdsFullAccess = (email: string): boolean => {
        const address = lower(email);
        return address === owner || roster.some((row) => lower(row.email) === address && row.tier === "maintainer");
    };
    if (![...people].every(holdsFullAccess)) {
        return true;
    }
    if (bots.size === 0) {
        return false;
    }
    const services = await deps.services.list();
    return [...bots].some((id) => {
        const bot = services.find((service) => service.id === id);
        return bot === undefined || !holdsFullAccess(bot.steward);
    });
};
