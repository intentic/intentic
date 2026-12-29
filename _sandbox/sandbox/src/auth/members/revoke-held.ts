import type { AccessEnded } from "@intentic/sandbox-contract/schemas/members";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";

type Held = Pick<Services, "auth" | "wsTickets" | "mediaTickets">;

/** Ends what outlives the sign-in it was opened under, one person's or everybody's: live sockets, and unspent tickets. */
export const endLive = (services: Held, email?: string): void => {
    services.auth?.connections.revoke(email);
    services.wsTickets.revoke(email);
    services.mediaTickets.revoke(email);
};

// What several endings came to together: each list whole, and none for one with nothing on it.
export const endedTogether = (endings: readonly AccessEnded[]): AccessEnded => {
    const all = (of: keyof AccessEnded): string[] | undefined => {
        const named = [...new Set(endings.flatMap((ended) => ended[of] ?? []))];
        return named.length === 0 ? undefined : named;
    };
    return { ...opt("computers", all("computers")), ...opt("unnamed", all("unnamed")), ...opt("stopped", all("stopped")) };
};

/** What an answer says of it: nothing at all where nothing ended. */
export const endedAnswer = (ended: AccessEnded): { ended?: AccessEnded } => (Object.keys(ended).length === 0 ? {} : { ended });

// Everything a person's browser still holds here once their grant changes or goes: live sockets, and the tickets their
// sessions minted, which would otherwise outlive the grant they were minted under. The roster routes call it on a grant
// or a removal, and the organisation's member fence when it takes a leaver off the roster (bootstrap/platform-presence.ts).
// Told as `access.revoked`, on which what outlives a browser goes too, where the roster no longer allows it: the wake secret a
// contact of theirs was handed, the computers they paired and the turns running for them (seams/domain-events.ts). `was` is
// the tier they held before. Answers what those ended, once they have; the sockets and tickets are gone before it returns.
export const revokeHeld = async (services: Held & Pick<Services, "events">, email: string, was?: MemberTier): Promise<AccessEnded> => {
    endLive(services, email);
    const endings: Promise<AccessEnded>[] = [];
    services.events.publish("access.revoked", { email, was, ended: (ending) => void endings.push(ending) });
    return endedTogether(await Promise.all(endings));
};
