import { randomBytes } from "node:crypto";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { Logger } from "pino";
import type { Caller } from "../auth.js";
import type { AuthConnections } from "../connections.js";

// One-shot tickets for the WebSocket upgrades (/system/terminal, /system/browser-profile, /system/browser-view): minted
// over bearer-authenticated HTTP since a WS can't carry an Authorization header. Good for exactly one upgrade, for
// seconds, in memory only, and never carries an identity a log reader could extract.

// Long enough to survive a slow tunnel hop; short enough that a leaked ticket is already spent.
const TICKET_TTL_MS = 30_000;

export interface WsTickets {
    // The raw ticket, handed to the browser once; nothing else can reproduce it.
    readonly mint: (caller: Caller) => string;
    // The caller this ticket was minted for, consuming it; undefined when unknown, spent, or expired.
    readonly redeem: (ticket: string) => Caller | undefined;
    // Drops outstanding tickets, all or one member's; auth/connections.ts closes already-open sockets separately.
    readonly revoke: (email?: string) => void;
}

// Gate shared by the three upgrade handlers: redeems `?ticket=`, holds it to this socket's tier floor, or throws. Each
// socket needs a different tier, so the check runs at redemption against the tier the ticket was minted under.
export const redeemTicket = (
    services: { readonly auth: unknown; readonly wsTickets: WsTickets },
    query: URLSearchParams,
    floor: MemberTier,
): Caller | undefined => {
    if (services.auth === undefined) {
        return undefined;
    }
    const caller = services.wsTickets.redeem(query.get("ticket") ?? "");
    if (caller === undefined) {
        throw new Error("invalid or expired websocket ticket");
    }
    if (!tierAtLeast(caller.tier, floor)) {
        throw new Error(`${floor} access required`);
    }
    return caller;
};

// A window's upgrade: redeems the ticket and holds the socket to its caller's access, closed the moment that is revoked.
// Answers what ends that watch, for when the socket goes; undefined for a refused ticket, whose reason is logged under
// `name` and whose socket is closed already. Watching a window is operating it, hence the tier: a browser may be signed
// in as the owner, signing in adds a credential, and the desktop is the sandbox's own.
export const admitWindow = (
    services: { readonly auth: { readonly connections: AuthConnections } | undefined; readonly wsTickets: WsTickets; readonly logger: Pick<Logger, "warn"> },
    query: URLSearchParams,
    ws: { readonly close: (code: number, reason: string) => void },
    name: string,
): (() => void) | undefined => {
    try {
        const caller = redeemTicket(services, query, "maintainer");
        const unregister = caller === undefined ? undefined : services.auth?.connections.register(caller, () => ws.close(1008, "authorization revoked"));
        return unregister ?? (() => undefined);
    } catch (err) {
        services.logger.warn({ err }, `${name} ticket rejected`);
        ws.close(1008, "unauthorized");
        return undefined;
    }
};

export const createWsTickets = (): WsTickets => {
    const tickets = new Map<string, { identity: Caller; expiresAt: number }>();
    return {
        mint: (identity) => {
            const ticket = randomBytes(32).toString("base64url");
            tickets.set(ticket, { identity, expiresAt: Date.now() + TICKET_TTL_MS });
            // Sweeps expired tickets so an unredeemed one doesn't sit until restart; the map holds only seconds' worth.
            for (const [key, entry] of tickets) {
                if (entry.expiresAt < Date.now()) {
                    tickets.delete(key);
                }
            }
            return ticket;
        },
        redeem: (ticket) => {
            const entry = tickets.get(ticket);
            if (entry === undefined) {
                return undefined;
            }
            // Deletes on any hit, expired or not: one lookup per ticket, so even a same-millisecond replay finds
            // nothing.
            tickets.delete(ticket);
            return entry.expiresAt < Date.now() ? undefined : entry.identity;
        },
        revoke: (email) => {
            const target = email?.toLowerCase();
            for (const [ticket, entry] of tickets) {
                if (target === undefined || entry.identity.email.toLowerCase() === target) {
                    tickets.delete(ticket);
                }
            }
        },
    };
};
