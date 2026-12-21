// The cards as the wallet's page reads them: each card made as a ledger line, Link's device sign-in as its row says it
// and polled at the pace Link names until it ends, and what stops a cardholder as typed before the platform is asked.
import type { WalletCardRow, WalletLinkState } from "@intentic/api-contract";
import { WalletCardholderInputSchema } from "@intentic/api-contract";
import { pollLink } from "./useWalletCards";
import { cardholderInput, cardholderProblem, cardLines, type CardholderDraft, countryOfCurrency, emptyCardholder, linkLine } from "./walletCardsView";

const ROW: WalletCardRow = {
    id: `card_1`,
    rail: `issuing`,
    status: `live`,
    merchantHost: `checkout.shop.example.com`,
    merchantUrl: `https://checkout.shop.example.com/cart`,
    amountMinor: 2340,
    limitMinor: 2457,
    currency: `eur`,
    last4: `4242`,
    expiresAt: `2026-12-21T12:30:00.000Z`,
    createdAt: `2026-12-21T12:00:00.000Z`,
    approved: `session`,
};

describe(`a card as a ledger line`, () => {
    it(`says the approved amount, the shop whole, the rail, its last four digits and where it stands, and may be cancelled while live`, () => {
        const [line] = cardLines([ROW]);
        expect(line).toEqual({
            id: `card_1`,
            amount: `23.40 EUR`,
            host: `checkout.shop.example.com`,
            rail: { icon: `credit-card`, label: `Stripe Issuing` },
            digits: `•••• 4242`,
            status: { variant: `success`, label: `Live` },
            reason: undefined,
            at: Date.parse(`2026-12-21T12:00:00.000Z`),
            open: true,
            approvalUrl: undefined,
        });
    });

    it(`says what the merchant took once used, and a used, failed or expired card is past cancelling`, () => {
        const lines = cardLines([
            { ...ROW, status: `used`, spentMinor: 2399 },
            { ...ROW, id: `card_2`, status: `failed`, last4: undefined, reason: `the cardholder is inactive` },
            { ...ROW, id: `card_3`, status: `expired`, currency: `jpy`, amountMinor: 500 },
        ]);
        expect(lines.map((line) => [line.amount, line.status.label, line.status.variant, line.open, line.digits, line.reason])).toEqual([
            [`23.99 EUR`, `Used`, `neutral`, false, `•••• 4242`, undefined],
            [`23.40 EUR`, `Failed`, `danger`, false, undefined, `the cardholder is inactive`],
            [`500 JPY`, `Expired`, `neutral`, false, `•••• 4242`, undefined],
        ]);
    });

    it(`links a Link card waiting on the owner's yes to where they give it, and may cancel it`, () => {
        const [line] = cardLines([{ ...ROW, rail: `link`, status: `pending`, last4: undefined, approvalUrl: `https://app.link.example/approve/x` }]);
        expect([line?.rail, line?.status.label, line?.open, line?.approvalUrl]).toEqual([
            { icon: `link`, label: `Link` },
            `Waiting in Link`,
            true,
            `https://app.link.example/approve/x`,
        ]);
    });
});

describe(`the Link row's second line`, () => {
    it(`names who is connected, what the sign-in came to, and who Link is for while nothing is`, () => {
        expect(linkLine({ state: `connected`, email: `ada@acme.dev` })).toBe(`ada@acme.dev`);
        expect(linkLine({ state: `pending`, userCode: `WDJB-MJHT` })).toBe(`Waiting for you in Link`);
        expect(linkLine({ state: `denied` })).toBe(`Declined in Link`);
        expect(linkLine({ state: `expired` })).toBe(`The code expired`);
        expect(linkLine({ state: `disconnected` })).toBe(`For Link customers in the US and Canada`);
    });
});

describe(`polling Link's sign-in`, () => {
    const PENDING: WalletLinkState = {
        state: `pending`,
        userCode: `WDJB-MJHT`,
        verificationUrl: `https://link.example/device`,
        expiresAt: `2026-12-21T12:10:00.000Z`,
        intervalSeconds: 3,
    };
    const START = Date.parse(`2026-12-21T12:00:00.000Z`);

    const doorsOf = (answers: (WalletLinkState | Error)[], clock = { at: START }) => {
        const waited: number[] = [];
        return {
            waited,
            doors: {
                poll: jest.fn(async () => {
                    const next = answers.shift();
                    if (next === undefined || next instanceof Error) {
                        throw next ?? new Error(`asked once too often`);
                    }
                    return next;
                }),
                wait: async (ms: number) => {
                    waited.push(ms);
                    clock.at += ms;
                    return true;
                },
                now: () => clock.at,
            },
        };
    };

    it(`asks at the pace Link names until the owner signed in, keeping the code on screen meanwhile`, async () => {
        const { doors, waited } = doorsOf([
            { state: `pending` },
            { state: `pending`, intervalSeconds: 5 },
            { state: `connected`, email: `ada@acme.dev` },
        ]);
        const seen: WalletLinkState[] = [];

        const end = await pollLink(PENDING, doors, (state) => seen.push(state));

        expect(end).toEqual({ state: `connected`, email: `ada@acme.dev` });
        expect(waited).toEqual([3000, 3000, 5000]);
        expect(seen.map((state) => [state.state, state.userCode])).toEqual([
            [`pending`, `WDJB-MJHT`],
            [`pending`, `WDJB-MJHT`],
            [`connected`, undefined],
        ]);
    });

    it(`stops at a decline`, async () => {
        const { doors } = doorsOf([{ state: `denied` }]);
        expect((await pollLink(PENDING, doors, () => undefined)).state).toBe(`denied`);
        expect(doors.poll).toHaveBeenCalledTimes(1);
    });

    it(`gives up once the code's time is up, saying it expired, without asking again`, async () => {
        const clock = { at: START };
        const { doors } = doorsOf([{ state: `pending` }, { state: `pending` }, { state: `pending` }], clock);
        const seen: WalletLinkState[] = [];

        const end = await pollLink({ ...PENDING, intervalSeconds: 240 }, doors, (state) => seen.push(state));

        expect(end.state).toBe(`expired`);
        expect(seen.at(-1)?.state).toBe(`expired`);
        expect(doors.poll).toHaveBeenCalledTimes(3);
    });

    it(`keeps asking past a poll that failed, saying so, since the code is still good`, async () => {
        const { doors } = doorsOf([new Error(`Failed to fetch`), { state: `connected`, email: `ada@acme.dev` }]);
        const failures: string[] = [];

        const end = await pollLink(
            PENDING,
            doors,
            () => undefined,
            (failure) => failures.push(failure.message),
        );

        expect(failures).toEqual([`Failed to fetch`]);
        expect(end.state).toBe(`connected`);
    });

    it(`stops asking once the page that polls has gone`, async () => {
        const { doors } = doorsOf([{ state: `connected` }]);
        const end = await pollLink(PENDING, { ...doors, wait: async () => false }, () => undefined);

        expect(end).toEqual(PENDING);
        expect(doors.poll).not.toHaveBeenCalled();
    });
});

describe(`the cardholder as typed`, () => {
    const filled = (change: Partial<CardholderDraft> = {}): CardholderDraft => ({
        ...emptyCardholder(`ada@acme.dev`, `DE`),
        firstName: `Ada`,
        lastName: `Lovelace`,
        phone: `+49 151 2345 6789`,
        line1: `Unter den Linden 1`,
        city: `Berlin`,
        postalCode: `10117`,
        acceptTerms: true,
        ...change,
    });

    it(`goes to the platform as its schema takes it, the phone without its spaces and empty optional fields left out`, () => {
        expect(cardholderProblem(filled())).toBeUndefined();
        const input = cardholderInput(filled());
        expect(input).toEqual({
            firstName: `Ada`,
            lastName: `Lovelace`,
            email: `ada@acme.dev`,
            phone: `+4915123456789`,
            address: { line1: `Unter den Linden 1`, city: `Berlin`, postalCode: `10117`, country: `DE` },
            acceptTerms: true,
        });
        expect(WalletCardholderInputSchema.safeParse(input).success).toBe(true);
    });

    it(`says the first thing that stops it`, () => {
        expect(cardholderProblem(filled({ lastName: `Lovelace-Byron King Noel` }))).toBe(
            `First and last name: letters and spaces, 24 characters at most together.`,
        );
        expect(cardholderProblem(filled({ email: `ada` }))).toBe(`An email address, like ada@example.com.`);
        expect(cardholderProblem(filled({ phone: `0151 2345` }))).toBe(`A phone number with its country code, like +4915123456789.`);
        expect(cardholderProblem(filled({ phone: `` }))).toBe(`Cards outside the US need a phone number for 3D Secure codes.`);
        expect(cardholderProblem(filled({ city: ` ` }))).toBe(`Street, city and postal code are needed.`);
        expect(cardholderProblem(filled({ country: `` }))).toBe(`Pick the country you bill from.`);
        expect(cardholderProblem(filled({ acceptTerms: false }))).toBe(`Accept the card issuer's terms to set up cards.`);
    });

    it(`needs no phone in the US, and guesses the country from the cards' currency where it can`, () => {
        expect(cardholderProblem(filled({ country: `US`, phone: `` }))).toBeUndefined();
        expect([countryOfCurrency(`usd`), countryOfCurrency(`GBP`), countryOfCurrency(`eur`), countryOfCurrency(undefined)]).toEqual([
            `US`,
            `GB`,
            ``,
            ``,
        ]);
    });
});
