// The wallet's page as figures and words: each payment's line (how much, to whom, where it stands, how it was let
// through, its transaction on the explorer), today's spend against the cap, and what stops a withdrawal as typed.
import "@intentic/testing/dom";
import type { WalletPaymentRow } from "@intentic/api-contract";
import { historyLines, networkName, spentToday, transactionUrl, walletDoors, withdrawalAddressLabel, withdrawalProblem } from "./walletView";

const TX = `0x${`ab`.repeat(32)}`;
const row = (over: Partial<WalletPaymentRow>): WalletPaymentRow => ({
    id: `pay_1`,
    network: `eip155:84532`,
    kind: `x402`,
    amountUsd: `0.10`,
    host: `api.example.com`,
    payTo: `0x2222222222222222222222222222222222222222`,
    status: `settled`,
    transaction: TX,
    createdAt: `2026-12-21T09:00:00.000Z`,
    validBefore: `2026-12-21T09:10:00.000Z`,
    approved: `unasked`,
    ...over,
});

describe(`a payment's line`, () => {
    it(`says how much went to which host, where it stands, how it was let through, and links its transaction`, () => {
        expect(historyLines([row({})])).toEqual([
            {
                id: `pay_1`,
                amount: `$0.10`,
                to: `api.example.com`,
                withdrawal: false,
                status: { variant: `success`, label: `Settled` },
                approved: { icon: `bolt`, label: `Within your limits, unasked` },
                at: Date.parse(`2026-12-21T09:00:00.000Z`),
                link: `https://sepolia.basescan.org/tx/${TX}`,
            },
        ]);
    });

    it(`names the owner's yes, and their passkey, on a payment that needed one`, () => {
        const [session, passkey] = historyLines([row({ approved: `session` }), row({ id: `pay_2`, approved: `passkey` })]);
        expect(session?.approved).toEqual({ icon: `check`, label: `You approved it` });
        expect(passkey?.approved).toEqual({ icon: `key`, label: `You approved it with a passkey` });
    });

    it(`shows a signed payment with no transaction yet, and an expired one, without a link`, () => {
        const [signed, expired] = historyLines([
            row({ status: `signed`, transaction: undefined }),
            row({ id: `pay_2`, status: `expired`, transaction: undefined }),
        ]);
        expect(signed?.status).toEqual({ variant: `info`, label: `Signed` });
        expect(signed?.link).toBeUndefined();
        expect(expired?.status).toEqual({ variant: `neutral`, label: `Expired` });
    });

    it(`lists a withdrawal by the address it went to`, () => {
        const [line] = historyLines([
            row({ kind: `withdraw`, host: ``, payTo: `0x3333333333333333333333333333333333333333`, network: `eip155:8453` }),
        ]);
        expect(line?.withdrawal).toBe(true);
        expect(line?.to).toBe(`0x3333333333333333333333333333333333333333`);
        expect(line?.link).toBe(`https://basescan.org/tx/${TX}`);
    });
});

describe(`a transaction's link`, () => {
    it(`is the network's explorer, and nothing for an unknown network or a malformed hash`, () => {
        expect(transactionUrl(`eip155:8453`, TX)).toBe(`https://basescan.org/tx/${TX}`);
        expect(transactionUrl(`solana:mainnet`, TX)).toBeUndefined();
        expect(transactionUrl(`eip155:8453`, `javascript:alert(1)`)).toBeUndefined();
    });

    it(`is a Solana signature's page on Solana's explorer, on the cluster the wallet is on`, () => {
        const signature = `5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7`;
        expect(transactionUrl(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, signature)).toBe(`https://explorer.solana.com/tx/${signature}`);
        expect(transactionUrl(`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, signature)).toBe(`https://explorer.solana.com/tx/${signature}?cluster=devnet`);
        // An EVM hash is no Solana signature, and the other way round.
        expect(transactionUrl(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, TX)).toBeUndefined();
        expect(transactionUrl(`eip155:8453`, signature)).toBeUndefined();
    });
});

describe(`a wallet's network`, () => {
    it(`is named as the card's choice says it, with what the owner can do on it by hand`, () => {
        expect(networkName(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`)).toBe(`USDC on Solana`);
        expect(networkName(`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`)).toBe(`Test USDC on Solana Devnet`);
        expect(networkName(`eip155:84532`)).toBe(`Test USDC on Base Sepolia`);
        expect(walletDoors(`eip155:8453`)).toEqual({ fund: true, withdraw: true });
        expect(walletDoors(`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`)).toEqual({ fund: true, withdraw: true });
        expect(walletDoors(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`)).toEqual({ fund: false, withdraw: true });
    });
});

describe(`today's spend`, () => {
    it(`fills the meter by the share of the cap, warning from four fifths`, () => {
        expect(spentToday({ spentTodayUsd: `1.00`, dailyCapUsd: `5.00` })).toEqual({ share: 0.2, tone: `accent`, words: `$1.00 of $5.00` });
        expect(spentToday({ spentTodayUsd: `4.50`, dailyCapUsd: `5.00` }).tone).toBe(`warning`);
        expect(spentToday({ spentTodayUsd: `7.00`, dailyCapUsd: `5.00` }).share).toBe(1);
        expect(spentToday({ spentTodayUsd: `0.00`, dailyCapUsd: `0` }).share).toBe(1);
    });
});

describe(`a withdrawal as typed`, () => {
    const TO = `0x4444444444444444444444444444444444444444`;
    const SOLANA_TO = `5pESZxM3GtU3msPbSQyKaP14u4tPDGdqqX5fLrTJ1jbu`;
    const BASE = `eip155:8453` as const;
    const SOLANA = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` as const;
    it(`goes ahead with an address and an amount within the balance`, () => {
        expect(withdrawalProblem(BASE, TO, `2.50`, `12.00`)).toBeUndefined();
        expect(withdrawalProblem(BASE, ` ${TO} `, `$12`, `12.00`)).toBeUndefined();
        expect(withdrawalProblem(SOLANA, SOLANA_TO, `2.50`, `12.00`)).toBeUndefined();
    });

    it(`says what is wrong otherwise`, () => {
        expect(withdrawalProblem(BASE, `vitalik.eth`, `1`, `12.00`)).toBe(`An address like 0x followed by 40 hex characters.`);
        expect(withdrawalProblem(BASE, TO, `0`, `12.00`)).toBe(`An amount in dollars, like 5 or 2.50.`);
        expect(withdrawalProblem(BASE, TO, `1.1234567`, `12.00`)).toBe(`An amount in dollars, like 5 or 2.50.`);
        expect(withdrawalProblem(BASE, TO, `12.01`, `12.00`)).toBe(`More than the balance, $12.00.`);
    });

    it(`asks each network for an address of its own spelling`, () => {
        expect(withdrawalProblem(SOLANA, TO, `1`, `12.00`)).toBe(`A Solana address: 32 to 44 base58 characters.`);
        expect(withdrawalProblem(BASE, SOLANA_TO, `1`, `12.00`)).toBe(`An address like 0x followed by 40 hex characters.`);
        expect(withdrawalAddressLabel(SOLANA)).toBe(`Your Solana address`);
        expect(withdrawalAddressLabel(BASE)).toBe(`Your address (0x…)`);
    });
});
