import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileWalletLedger } from "./wallet-ledger.js";

// The ledger is the daily cap's only memory of today's spend: a ledger that cannot be read must neither read as an empty
// history nor be replaced by a fresh one, or the whole cap reopens.

const ledgerPath = (): string => join(mkdtempSync(join(tmpdir(), "wallet-ledger-")), "wallet-ledger.json");

const payment = {
    url: "https://api.example.com/premium",
    host: "api.example.com",
    payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
    network: "eip155:8453",
    amountUsd: "0.10",
    auto: false,
    why: undefined,
};

test("a ledger never written reads as no payments, and an opened row reads back pending", async () => {
    const ledger = fileWalletLedger(ledgerPath(), () => 1_000);
    expect(await ledger.all()).toEqual([]);
    const id = await ledger.open(payment);
    expect(await ledger.all()).toEqual([
        {
            id: id ?? "",
            at: 1_000,
            url: payment.url,
            host: payment.host,
            payTo: payment.payTo,
            network: payment.network,
            amountUsd: "0.10",
            outcome: "pending",
        },
    ]);
});

test("a ledger that cannot be read refuses the read and every write, and is left exactly as it was", async () => {
    const path = ledgerPath();
    const garbled = `[{"id":"a","at":1,"outcome":"paid","amountUsd":"4.90"`;
    await writeFile(path, garbled, "utf8");
    const ledger = fileWalletLedger(path);
    await expect(ledger.all()).rejects.toThrow("the wallet ledger could not be read (the file is not valid JSON), so today's spending is unknown");
    await expect(ledger.open(payment)).rejects.toThrow("wallet-ledger.json could not be read by this build");
    await expect(ledger.record(payment, "refused")).rejects.toThrow("wallet-ledger.json could not be read by this build");
    expect(await readFile(path, "utf8")).toBe(garbled);
});

test("a row that does not fit beside the rows already there is not written: of two opened at once, one is", async () => {
    const ledger = fileWalletLedger(ledgerPath());
    const alone = (rows: readonly unknown[]): boolean => rows.length === 0;
    const opened = await Promise.all([ledger.open(payment, undefined, alone), ledger.open(payment, undefined, alone)]);
    expect(opened.filter((id) => id !== undefined)).toHaveLength(1);
    expect(await ledger.all()).toHaveLength(1);
});

test("a row opened with its authorization keeps what reconciling needs, and the cap keeps today's and open rows", async () => {
    let now = Date.UTC(2026, 11, 20, 12);
    const ledger = fileWalletLedger(ledgerPath(), () => now, 5);
    const open = await ledger.open({ ...payment, conversationId: "conv-1" }, { from: "0x857b06519E91e3A54538791bDbb0E22373e36b66", nonce: `0x${"1".repeat(64)}`, validBefore: "1800000060" });
    if (open === undefined) {
        throw new Error("nothing refused the row");
    }
    await ledger.settle(open, "uncertain");
    for (let index = 0; index < 6; index += 1) {
        await ledger.record(payment, "refused");
    }
    // All of one day: nothing of today goes, so the ledger holds more than its cap until the day ends.
    expect(await ledger.all()).toHaveLength(7);
    now += 24 * 60 * 60_000;
    await ledger.record(payment, "declined");
    const rows = await ledger.all();
    // 8 rows written under a cap of 5: the open one from yesterday stays, and the oldest closed ones of yesterday went.
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({
        id: open,
        outcome: "uncertain",
        conversationId: "conv-1",
        from: "0x857b06519E91e3A54538791bDbb0E22373e36b66",
        nonce: `0x${"1".repeat(64)}`,
        validBefore: "1800000060",
    });
    expect(rows.at(-1)).toMatchObject({ outcome: "declined" });
    await ledger.settle(open, "paid", { transaction: `0x${"2".repeat(64)}` });
    expect((await ledger.all())[0]).toMatchObject({ outcome: "paid", transaction: `0x${"2".repeat(64)}` });
});
