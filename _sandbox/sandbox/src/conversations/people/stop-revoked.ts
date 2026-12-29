import { within } from "@intentic/base/async";
import type { AccessEnded } from "@intentic/sandbox-contract/schemas/members";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { principalsOf } from "../../access/principal-chain.js";
import { rosterCaller, sameEmail } from "../../auth/members/member-caller.js";
import type { Services } from "../../composition.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { liveRunOf, liveTurnConversations } from "../actor/conversation-holdings.js";

/* THE TURNS A PERSON'S ACCESS WAS CARRYING END WITH IT (2026-12-29). What a conversation may reach is read again on every
   use and by every turn that starts (access/principal-chain.ts), but a turn already running keeps the AI account, the tools
   and the place in the container it was started with: an agent of somebody just removed worked on until it was done. So a
   turn running for a person now off the roster, or lower on it, is stopped the way one on a blocked sender's words is
   (blocks/blocks-slice.ts), and whoever made the change is told which. A change that leaves their tier where it was or
   raises it stops nothing. What the stopped turns wrote stays on their branches. */

type Stops = Pick<Services, "agents" | "controlTokens" | "conversations" | "events" | "logger" | "members" | "ownerEmail" | "services" | "turns">;

// Whose word each running turn is on, as far as `email` goes: whoever asked for it, where a person did or a key somebody
// minted; the turn that spawned it, for as long as that one runs too; and for one nobody asked for (a watch that fired, an
// automation), everyone its conversation acts for, a service's steward among them, so it goes on while anyone of them is
// still here. A person's part in a shared conversation is not enough to stop what somebody else asked there.
const runningFor = async (services: Stops, email: string, stands: (other: string) => boolean): Promise<string[]> => {
    // Keys or services that cannot be read say nothing of whose a turn is, and leave the ones a person asked for to be stopped.
    const [tokens, bots] = await Promise.all([services.controlTokens.list().catch(() => []), services.services.list().catch(() => [])]);
    const alone = (people: readonly string[]): boolean =>
        people.some((person) => sameEmail(person, email)) && !people.some((person) => !sameEmail(person, email) && stands(person));
    const theirs = (conversationId: string, below: readonly string[] = []): boolean => {
        const speaker = liveRunOf(services.conversations, conversationId)?.speaker;
        if (speaker?.kind === "person") {
            return sameEmail(speaker.email, email);
        }
        if (
            speaker?.kind === "agent" &&
            !below.includes(speaker.conversationId) &&
            liveRunOf(services.conversations, speaker.conversationId) !== undefined
        ) {
            return theirs(speaker.conversationId, [...below, conversationId]);
        }
        // Said by its label, which two keys may share: a turn is theirs only where every key it could be is.
        const minters = speaker?.kind === "program" ? tokens.filter(({ label }) => label === speaker.token).map(({ createdBy }) => createdBy) : [];
        if (minters.length > 0) {
            return minters.every((minter) => minter !== undefined && sameEmail(minter, email));
        }
        const { people, services: ran } = principalsOf((id) => services.agents.entry(id), conversationId);
        return alone([...people, ...bots.filter(({ id }) => ran.includes(id)).map(({ steward }) => steward)]);
    };
    return liveTurnConversations(services.conversations)
        .map(({ conversationId }) => conversationId)
        .filter((conversationId) => theirs(conversationId));
};

const stopTheirs = async (services: Stops, waitMs: number, { email, was }: DomainEventMap["access.revoked"]): Promise<AccessEnded> => {
    const owner = await services.ownerEmail();
    if (owner === undefined) {
        // Nobody signs in here, so no turn is anybody's.
        return {};
    }
    // A roster this build cannot read lists nobody, and nobody's work is stopped on that word.
    await services.members.requireReadable?.();
    const roster = await services.members.list();
    const now = rosterCaller(owner, roster, email)?.tier;
    if (now !== undefined && (was === undefined || tierAtLeast(now, was))) {
        return {};
    }
    const ids = await runningFor(services, email, (other) => rosterCaller(owner, roster, other) !== undefined);
    const stops = await Promise.all(
        ids.map(async (conversationId) => {
            try {
                // Told to stop at once; one whose unwinding outlasts the wait is no longer listened to, so it counts as stopped.
                return await within(
                    services.turns.stop({ conversationId, live: true }).then(({ stopped }) => stopped),
                    waitMs,
                    true,
                );
            } catch (error) {
                services.logger.warn({ err: error, conversationId }, "conversations: a turn running for a person whose access ended was not stopped");
                return false;
            }
        }),
    );
    const stopped = ids.filter((_, at) => stops[at] === true);
    return stopped.length === 0 ? {} : { stopped };
};

/** Subscribes the stopping, waiting at most `waitMs` for each turn to unwind; composition.ts `wireReactions` calls it once. */
export const stopRevoked = (services: Stops, waitMs: number): void => {
    services.events.subscribe("access.revoked", (revoked) => {
        const ended = stopTheirs(services, waitMs, revoked).catch((error: Error) => {
            services.logger.warn(
                { err: error },
                "conversations: the turns running for a person whose access ended could not be looked up, so none was stopped",
            );
            return {};
        });
        revoked.ended?.(ended);
    });
};
