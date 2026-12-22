import { createAuthConnections } from "../connections.js";
import { admitWindow, createWsTickets, redeemTicket } from "./ws-tickets.js";

const IDENTITY = { email: "owner@x.com", tier: "owner" as const };
const queryWith = (ticket: string): URLSearchParams => new URLSearchParams({ ticket, session: "web-1" });

test("a ticket redeems once, for the identity it was minted for", () => {
    const tickets = createWsTickets();
    const ticket = tickets.mint(IDENTITY);
    expect(tickets.redeem(ticket)).toEqual(IDENTITY);
});

/* Single use is the property that makes it safe to put in a URL at all: the value reaches Cloudflare's edge. */
test("a replayed ticket is refused, even immediately", () => {
    const tickets = createWsTickets();
    const ticket = tickets.mint(IDENTITY);
    expect(tickets.redeem(ticket)).toEqual(IDENTITY);
    expect(tickets.redeem(ticket)).toBeUndefined();
});

test("an unminted or empty ticket is refused", () => {
    const tickets = createWsTickets();
    expect(tickets.redeem("not-a-ticket")).toBeUndefined();
    expect(tickets.redeem("")).toBeUndefined();
});

test("a ticket expires, so one that leaks and is never used cannot be picked up later", () => {
    jest.useFakeTimers();
    try {
        const tickets = createWsTickets();
        const ticket = tickets.mint(IDENTITY);
        jest.advanceTimersByTime(31_000);
        expect(tickets.redeem(ticket)).toBeUndefined();
    } finally {
        jest.useRealTimers();
    }
});

test("tickets are distinct and unguessable-width, so one does not predict the next", () => {
    const tickets = createWsTickets();
    const minted = Array.from({ length: 16 }, () => tickets.mint(IDENTITY));
    expect(new Set(minted).size).toBe(minted.length);
    for (const ticket of minted) {
        expect(ticket.length).toBeGreaterThanOrEqual(43); // 32 random bytes, base64url
    }
});

/* Ticket redemption throws on invalid input rather than returning an unchecked verdict. */
test("redeemTicket throws on a bad ticket and passes a good one", () => {
    const services = { auth: {}, wsTickets: createWsTickets() };
    expect(() => redeemTicket(services, queryWith("nope"), "maintainer")).toThrow();
    expect(() => redeemTicket(services, queryWith(services.wsTickets.mint(IDENTITY)), "maintainer")).not.toThrow();
});

/* The role floor at redemption: a ticket carries the tier it was minted under, and each socket names the tier. */
test("redeemTicket holds the ticket to the socket's floor, and a refused ticket is still spent", () => {
    const services = { auth: {}, wsTickets: createWsTickets() };
    const collaborator = { email: "c@x.com", tier: "collaborator" as const };
    const ticket = services.wsTickets.mint(collaborator);
    expect(() => redeemTicket(services, queryWith(ticket), "maintainer")).toThrow(/maintainer access required/);
    expect(() => redeemTicket(services, queryWith(ticket), "viewer")).toThrow(/invalid or expired/);
    const maintainer = { email: "m@x.com", tier: "maintainer" as const };
    expect(() => redeemTicket(services, queryWith(services.wsTickets.mint(maintainer)), "maintainer")).not.toThrow();
});

// Loopback mode (tests, the host-internal preview) gates none of these routes and never minted a ticket:
// requiring one there would break the very compositions that have no auth to satisfy.
test("redeemTicket is a no-op without an authorizer", () => {
    expect(() => redeemTicket({ auth: undefined, wsTickets: createWsTickets() }, queryWith(""), "owner")).not.toThrow();
});

test("revocation drops matching unspent tickets, or every ticket for the sandbox", () => {
    const tickets = createWsTickets();
    const member = tickets.mint({ email: "member@example.com", tier: "maintainer" });
    const other = tickets.mint({ email: "other@example.com", tier: "maintainer" });
    tickets.revoke("MEMBER@example.com");
    expect(tickets.redeem(member)).toBeUndefined();
    expect(tickets.redeem(other)?.email).toBe("other@example.com");

    const owner = tickets.mint(IDENTITY);
    tickets.revoke();
    expect(tickets.redeem(owner)).toBeUndefined();
});

/* A window's socket lives as long as its caller's access: refused at the door it is closed and logged, revoked later it is closed then. */
test("a window's socket is closed on a refused ticket and when its caller's access is revoked, until it is let go", () => {
    const connections = createAuthConnections();
    const warn = jest.fn();
    const services = { auth: { connections }, wsTickets: createWsTickets(), logger: { warn } };
    const refused = { close: jest.fn() };
    expect(admitWindow(services, queryWith("nope"), refused, "test-view")).toBeUndefined();
    expect(refused.close).toHaveBeenCalledWith(1008, "unauthorized");
    expect(warn).toHaveBeenCalledWith({ err: expect.any(Error) }, "test-view ticket rejected");

    const open = { close: jest.fn() };
    const left = { close: jest.fn() };
    expect(admitWindow(services, queryWith(services.wsTickets.mint(IDENTITY)), open, "test-view")).toBeInstanceOf(Function);
    admitWindow(services, queryWith(services.wsTickets.mint(IDENTITY)), left, "test-view")?.();
    connections.revoke(IDENTITY.email);
    expect(open.close).toHaveBeenCalledWith(1008, "authorization revoked");
    expect(left.close).not.toHaveBeenCalled();

    // Loopback mode has no access to lose, and is let in.
    expect(admitWindow({ ...services, auth: undefined }, queryWith(""), left, "test-view")).toBeInstanceOf(Function);
});
