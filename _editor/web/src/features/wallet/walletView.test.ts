// What the wallet's page says of money: where a withdrawal went, a day's cap that is spent, and what stops a withdrawal
// as typed, before anything is asked of the platform.
import "@intentic/testing/dom";
import type { WalletPaymentRow } from "@intentic/api-contract";
import type { WalletNetwork } from "@intentic/sandbox-contract/schemas/capabilities";
import { historyLines, spentToday, withdrawalProblem } from "./walletView";

const BASE = `eip155:8453`;
const SOLANA = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`;
const TO = `0x4444444444444444444444444444444444444444`;
const SOLANA_TO = `5pESZxM3GtU3msPbSQyKaP14u4tPDGdqqX5fLrTJ1jbu`;

it(`lists a withdrawal by the address it went to, linking only a transaction that is one`, () => {
    const row: WalletPaymentRow = {
        id: `pay_1`,
        network: BASE,
        kind: `withdraw`,
        amountUsd: `0.10`,
        host: ``,
        payTo: TO,
        status: `settled`,
        transaction: `0x${`ab`.repeat(32)}`,
        createdAt: `2026-12-21T09:00:00.000Z`,
        validBefore: `2026-12-21T09:10:00.000Z`,
        approved: `unasked`,
    };
    const lines = historyLines([row, { ...row, transaction: `javascript:alert(1)` }]);
    expect(lines.map(({ to, link }) => [to, link])).toEqual([
        [TO, `https://basescan.org/tx/${row.transaction}`],
        [TO, undefined],
    ]);
});

it.each([
    [`1.00`, `5.00`, 0.2],
    [`7.00`, `5.00`, 1],
    [`0.00`, `0`, 1],
])(`fills the day's meter for $%s of $%s`, (spentTodayUsd, dailyCapUsd, share) => {
    expect(spentToday({ spentTodayUsd, dailyCapUsd }).share).toBe(share);
});

it.each<[WalletNetwork, string, string, string | undefined]>([
    [BASE, TO, `2.50`, undefined],
    [BASE, ` ${TO} `, `$12`, undefined],
    [SOLANA, SOLANA_TO, `2.50`, undefined],
    [BASE, `vitalik.eth`, `1`, `An address like 0x followed by 40 hex characters.`],
    [BASE, SOLANA_TO, `1`, `An address like 0x followed by 40 hex characters.`],
    [SOLANA, TO, `1`, `A Solana address: 32 to 44 base58 characters.`],
    [BASE, TO, `0`, `An amount in dollars, like 5 or 2.50.`],
    [BASE, TO, `1.1234567`, `An amount in dollars, like 5 or 2.50.`],
    [BASE, TO, `12.01`, `More than the balance, $12.00.`],
])(`on %s to %s of %s is stopped by: %s`, (network, to, amount, problem) => {
    expect(withdrawalProblem(network, to, amount, `12.00`)).toBe(problem!);
});
