import { EXPIRY_MARGIN_MS } from "./wallet-ledger.js";
import { catchUpWallet } from "./wallet-reconcile.js";
import { fakeChain, fakeWalletStore, NOW, seededWallet, silentLogger, storedPayment } from "./wallet.testing.js";

/* ONLY THE CHAIN MOVES A ROW OUT OF `signed`, and only when someone reads the wallet: a used nonce settles it, a window
 * long closed with the nonce unused expires it and frees the cap, and a chain that cannot be read changes nothing. */

const nonce = (byte: string) => `0x${byte.repeat(32)}`;

const ledger = () => {
    const chain = fakeChain();
    chain.used.add(nonce(`0a`));
    chain.used.add(nonce(`0d`));
    const store = fakeWalletStore({
        wallets: [seededWallet(), seededWallet({ id: `wallet-other`, userId: `user-2` })],
        payments: [
            storedPayment({ id: `landed`, nonce: nonce(`0a`), validBefore: new Date(NOW.getTime() - 60 * 60_000) }),
            storedPayment({ id: `lapsed`, nonce: nonce(`0b`), validBefore: new Date(NOW.getTime() - EXPIRY_MARGIN_MS - 1) }),
            // Closed, but inside the margin: an RPC a few blocks behind must not free the cap for a late settlement.
            storedPayment({ id: `edge`, nonce: nonce(`0c`), validBefore: new Date(NOW.getTime() - EXPIRY_MARGIN_MS + 1_000) }),
            // Settled on chain, its window still open, and never reported by its daemon.
            storedPayment({ id: `open`, nonce: nonce(`0d`) }),
            storedPayment({ id: `done`, nonce: nonce(`0e`), status: `settled` }),
            // Another wallet's lapsed row: no read of this wallet asks about it.
            storedPayment({ id: `elsewhere`, walletId: `wallet-other`, userId: `user-2`, nonce: nonce(`0f`), validBefore: new Date(0) }),
        ],
    });
    return { chain, ...store };
};

const statuses = (payments: readonly { id: string; status: string }[]) => Object.fromEntries(payments.map((row) => [row.id, row.status]));

describe(`catching a wallet up with the chain`, () => {
    it(`overdue: settles or expires the rows whose window closed past the margin, and asks nothing about open ones`, async () => {
        const { chain, prisma, payments } = ledger();
        expect(await catchUpWallet(prisma, chain, silentLogger, seededWallet().id, `overdue`, NOW)).toEqual({ read: 2, settled: 1, expired: 1, unreadable: 0 });
        expect(statuses(payments)).toEqual({ landed: `settled`, lapsed: `expired`, edge: `signed`, open: `signed`, done: `settled`, elsewhere: `signed` });
        expect(payments.find((row) => row.id === `landed`)?.settledAt).toEqual(NOW);
        // The chain was asked about the authorizer's nonce, on the wallet's own network and address.
        expect(chain.authorizationUsed).toHaveBeenCalledWith(`eip155:8453`, seededWallet().address, nonce(`0a`));
        expect(chain.authorizationUsed).toHaveBeenCalledTimes(2);
    });

    it(`open: also settles a row still inside its window once its nonce is used, and leaves one inside the margin signed`, async () => {
        const { chain, prisma, payments } = ledger();
        expect(await catchUpWallet(prisma, chain, silentLogger, seededWallet().id, `open`, NOW)).toEqual({ read: 4, settled: 2, expired: 1, unreadable: 0 });
        expect(statuses(payments)).toEqual({ landed: `settled`, lapsed: `expired`, edge: `signed`, open: `settled`, done: `settled`, elsewhere: `signed` });
    });

    it(`leaves every row as it was while the chain cannot be read, a lapsed one included`, async () => {
        const { prisma, payments } = fakeWalletStore({
            wallets: [seededWallet()],
            payments: [storedPayment({ id: `lapsed`, nonce: nonce(`0b`), validBefore: new Date(NOW.getTime() - 60 * 60_000) })],
        });
        expect(await catchUpWallet(prisma, fakeChain({ down: true }), silentLogger, seededWallet().id, `overdue`, NOW)).toMatchObject({
            read: 1,
            unreadable: 1,
            expired: 0,
        });
        expect(payments[0]?.status).toBe(`signed`);
    });

    it(`reads no row without a nonce: one from before the ledger has nothing to ask the chain about`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()], payments: [storedPayment({ nonce: null, validBefore: new Date(0) })] });
        const chain = fakeChain();
        expect(await catchUpWallet(prisma, chain, silentLogger, seededWallet().id, `open`, NOW)).toMatchObject({ read: 0 });
        expect(chain.authorizationUsed).not.toHaveBeenCalled();
    });
});
