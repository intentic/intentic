// Link's device sign-in polled at the pace Link names until it ends, and what stops a cardholder as typed before the
// platform is asked.
import type { WalletLinkState } from "@intentic/api-contract";
import { WalletCardholderInputSchema } from "@intentic/api-contract";
import { pollLink } from "./useWalletCards";
import { cardholderInput, cardholderProblem, emptyCardholder } from "./walletCardsView";

describe(`polling Link's sign-in`, () => {
    const START = Date.parse(`2026-12-21T12:00:00.000Z`);
    const PENDING: WalletLinkState = {
        state: `pending`,
        userCode: `WDJB-MJHT`,
        verificationUrl: `https://link.example/device`,
        expiresAt: `2026-12-21T12:10:00.000Z`,
        intervalSeconds: 3,
    };
    const poll = async (answers: (WalletLinkState | Error)[], { start = PENDING, open = true } = {}) => {
        let at = START;
        const waited: number[] = [];
        const seen: (string | undefined)[][] = [];
        const failures: string[] = [];
        const end = await pollLink(
            start,
            {
                poll: async () => {
                    const next = answers.shift() ?? new Error(`asked once too often`);
                    if (next instanceof Error) {
                        throw next;
                    }
                    return next;
                },
                wait: async (ms) => {
                    waited.push(ms);
                    at += ms;
                    return open;
                },
                now: () => at,
            },
            (state) => seen.push([state.state, state.userCode]),
            (error) => failures.push(error.message),
        );
        return { end: end.state, waited, seen, failures, left: answers.length };
    };
    const CONNECTED: WalletLinkState = { state: `connected`, email: `ada@acme.dev` };

    it(`asks at the pace Link names until it is answered, past a poll that failed, keeping the code on screen meanwhile`, async () => {
        expect(await poll([{ state: `pending` }, new Error(`Failed to fetch`), { state: `pending`, intervalSeconds: 5 }, CONNECTED])).toEqual({
            end: `connected`,
            waited: [3000, 3000, 3000, 5000],
            seen: [[`pending`, `WDJB-MJHT`], [`pending`, `WDJB-MJHT`], [`connected`, undefined]],
            failures: [`Failed to fetch`],
            left: 0,
        });
        expect(await poll([{ state: `denied` }, CONNECTED])).toMatchObject({ end: `denied`, left: 1 });
    });

    it(`gives up once the code's time is up, and asks nothing once the page that polls has gone`, async () => {
        const slow = { ...PENDING, intervalSeconds: 240 };
        const pending: WalletLinkState = { state: `pending` };
        expect(await poll([pending, pending, pending, CONNECTED], { start: slow })).toMatchObject({ end: `expired`, left: 1, failures: [] });
        expect(await poll([CONNECTED], { open: false })).toMatchObject({ end: `pending`, left: 1 });
    });
});

describe(`the cardholder as typed`, () => {
    const FILLED = {
        ...emptyCardholder(`ada@acme.dev`, `DE`),
        firstName: `Ada`,
        lastName: `Lovelace`,
        phone: `+49 151 2345 6789`,
        line1: `Unter den Linden 1`,
        city: `Berlin`,
        postalCode: `10117`,
        acceptTerms: true,
    };

    it(`goes to the platform as its schema takes it, the phone without its spaces and empty optional fields left out`, () => {
        expect(WalletCardholderInputSchema.parse(cardholderInput(FILLED))).toEqual({
            firstName: `Ada`,
            lastName: `Lovelace`,
            email: `ada@acme.dev`,
            phone: `+4915123456789`,
            address: { line1: `Unter den Linden 1`, city: `Berlin`, postalCode: `10117`, country: `DE` },
            acceptTerms: true,
        });
    });

    it.each<[Partial<typeof FILLED>, string | undefined]>([
        [{}, undefined],
        [{ country: `US`, phone: `` }, undefined],
        [{ lastName: `Lovelace-Byron King Noel` }, `First and last name: letters and spaces, 24 characters at most together.`],
        [{ email: `ada` }, `An email address, like ada@example.com.`],
        [{ phone: `0151 2345` }, `A phone number with its country code, like +4915123456789.`],
        [{ phone: `` }, `Cards outside the US need a phone number for 3D Secure codes.`],
        [{ city: ` ` }, `Street, city and postal code are needed.`],
        [{ country: `` }, `Pick the country you bill from.`],
        [{ acceptTerms: false }, `Accept the card issuer's terms to set up cards.`],
    ])(`with %j is stopped by: %s`, (change, problem) => {
        expect(cardholderProblem({ ...FILLED, ...change })).toBe(problem!);
    });
});
