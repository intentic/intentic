import { z } from "zod";

/* What the platform signs for a browser to carry to a daemon: each opaque to the browser, and short-lived. */

// A short-lived signed claim spent on a hosted daemon; the platform sign-in is the only one needed. Minted only for the
// owner on a platform-run machine; elsewhere it 404s and the browser falls back to Google. The minted ticket as the
// browser carries it, where sandbox-contract's `OwnerTicket` is the claim a daemon decodes from it.
export const MintedOwnerTicketSchema = z.object({
    ticket: z.string(),
    // ISO, the moment the ticket stops verifying; the browser spends it at once and never stores it.
    expiresAt: z.string(),
});
export type MintedOwnerTicket = z.infer<typeof MintedOwnerTicketSchema>;

// The platform's signed word that the caller controls their address, for one sandbox they own or were invited to
// (sandbox-contract policy/identity-assertion.ts). The editor asks for one for an account that signs in by email; the
// daemon decides whether it opens anything (the person's opt-in on a sandbox on its owner's machine, the roster
// everywhere).
export const MintedIdentityAssertionSchema = z.object({
    assertion: z.string(),
    // ISO, the moment it stops verifying; the browser spends it at once and never stores it.
    expiresAt: z.string(),
});
export type MintedIdentityAssertion = z.infer<typeof MintedIdentityAssertionSchema>;

// The owner's say-so for one sandbox's adoption, carried opaque by the browser to the daemon and by the daemon to
// POST /sandbox/adopt; short-lived like the owner ticket.
export const AdoptionTicketSchema = z.object({
    ticket: z.string(),
    // ISO, the moment it stops verifying.
    expiresAt: z.string(),
});
export type AdoptionTicket = z.infer<typeof AdoptionTicketSchema>;
