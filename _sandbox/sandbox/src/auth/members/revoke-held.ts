import type { Services } from "../../composition.js";

type Held = Pick<Services, "auth" | "wsTickets" | "mediaTickets">;

/** Ends what outlives the sign-in it was opened under, one person's or everybody's: live sockets, and unspent tickets. */
export const endLive = (services: Held, email?: string): void => {
    services.auth?.connections.revoke(email);
    services.wsTickets.revoke(email);
    services.mediaTickets.revoke(email);
};

// Everything a person's browser still holds here once their grant changes or goes: live sockets, and the tickets their
// sessions minted, which would otherwise outlive the grant they were minted under. The roster routes call it on a grant
// or a removal, and the organisation's member fence when it takes a leaver off the roster (bootstrap/platform-presence.ts).
// Told as `access.revoked`, on which the wake secret a contact of theirs was handed is replaced once they are off the
// roster (s2s/s2s-slice.ts).
export const revokeHeld = (services: Held & Pick<Services, "events">, email: string): void => {
    endLive(services, email);
    services.events.publish("access.revoked", { email });
};
