import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { autoAccount, servingAccount } from "./servingAccount";

// Which account a chat is on, and so the one its next turn runs on: the one answer the picker's highlight, Send and every
// other surface are drawn from (oneAccount.test.ts holds them to it).

const ready = (room: number): AccountState => ({ kind: `ready`, room });
const SPENT: AccountState = { kind: `spent`, reopensAt: 1_900_000_000 };
const UNREAD: AccountState = { kind: `unknown` };
const SEATLESS: AccountState = { kind: `blocked`, fix: `admin`, reason: `Your organization has disabled Claude subscription access.` };
const SIGNED_OUT: AccountState = { kind: `blocked`, fix: `reconnect`, reason: `sign-in expired` };

const row = (id: string, state: AccountState) => ({ id, state });

// The reported bug: the org-disabled account listed first was ticked, and the turn ran on another.
const FLEET = [row(`work`, SEATLESS), row(`personal`, ready(40)), row(`spare`, ready(70))];

describe(`a turn naming no account`, () => {
    it(`runs on Claude's roomiest ready account, never on the first row by position`, () => {
        expect(autoAccount(FLEET)?.id).toBe(`spare`);
        expect(servingAccount(FLEET, { account: undefined })).toEqual({ id: `spare`, byAllowance: true });
    });

    it(`falls from room to unread to spent, and to a blocked account only when that is all there is`, () => {
        expect(autoAccount([row(`a`, SEATLESS), row(`b`, SPENT), row(`c`, UNREAD)])?.id).toBe(`c`);
        expect(autoAccount([row(`a`, SEATLESS), row(`b`, SPENT)])?.id).toBe(`b`);
        expect(autoAccount([row(`a`, SIGNED_OUT), row(`b`, SEATLESS)])?.id).toBe(`a`);
    });

    it(`keeps the provider's own order between equals, the order the daemon breaks ties by`, () => {
        expect(autoAccount([row(`first`, ready(50)), row(`second`, ready(50))])?.id).toBe(`first`);
        expect(autoAccount([row(`first`, UNREAD), row(`second`, UNREAD)])?.id).toBe(`first`);
    });
});

// Whatever it reads: until 2026-12-25 a spent or switched-off account the chat was on, rather than one just picked, was
// answered with the account the daemon would move the turn to, while the picker went on marking the first.
describe(`a chat holding an account`, () => {
    it.each([
        [`with room`, ready(40)],
        [`spent`, SPENT],
        [`unread`, UNREAD],
        [`switched off by its organisation`, SEATLESS],
        [`signed out`, SIGNED_OUT],
    ])(`is on it %s, however much room another has`, (_name, state) => {
        expect(servingAccount([row(`other`, ready(80)), row(`mine`, state)], { account: `mine` })).toEqual({ id: `mine`, byAllowance: false });
    });

    it(`runs nowhere when the account is gone from the list, since the daemon refuses the turn`, () => {
        expect(servingAccount(FLEET, { account: `disconnected` })).toBeUndefined();
    });
});

// The daemon places a turn naming no account with what already runs on each account counted (placement.ts), which no
// prediction here can see: while children crowded the account renewing first, the turn went to the next one and the
// picker still ticked the first (2026-11-15, -17). Where the daemon answers, its pick is the tick.
describe(`where the daemon says it places a turn naming no account`, () => {
    it(`is the account ticked, over the one the rule here would rank first`, () => {
        expect(servingAccount(FLEET, { account: undefined, placed: { kind: `placed`, account: `personal` } })).toEqual({
            id: `personal`,
            byAllowance: true,
        });
    });

    it(`is predicted here while the answer is on its way, marked so the turn never names the prediction`, () => {
        expect(servingAccount(FLEET, { account: undefined, placed: { kind: `pending` } })).toEqual({
            id: `spare`,
            byAllowance: true,
            provisional: true,
        });
    });

    it(`leaves the prediction where the daemon names none, or a sandbox-wide answer this person's rows leave out`, () => {
        expect(servingAccount(FLEET, { account: undefined, placed: { kind: `placed`, account: undefined } })).toEqual({
            id: `spare`,
            byAllowance: true,
        });
        expect(servingAccount(FLEET, { account: undefined, placed: { kind: `placed`, account: `someone-else` } })).toEqual({
            id: `spare`,
            byAllowance: true,
        });
    });

    // Narrowed to this person's loop and accounts (usage.placement `narrowed`, 2026-11-19), the answer is where the turn
    // runs: a row this window has not caught up with yet is no reason to predict another.
    it(`takes an answer the daemon narrowed to this person as is, a row this window does not hold yet included`, () => {
        expect(
            servingAccount(FLEET, { account: undefined, placed: { kind: `placed`, account: `joined-since`, narrowed: true } }),
        ).toEqual({ id: `joined-since`, byAllowance: true });
        expect(servingAccount(FLEET, { account: undefined, placed: { kind: `placed`, account: `personal`, narrowed: true } })).toEqual({
            id: `personal`,
            byAllowance: true,
        });
    });

    it(`says nothing about a chat that holds one`, () => {
        expect(servingAccount(FLEET, { account: `work`, placed: { kind: `placed`, account: `personal`, narrowed: true } })).toEqual({ id: `work`, byAllowance: false });
    });
});
