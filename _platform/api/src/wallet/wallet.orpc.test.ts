import type { PrismaClient } from "@intentic/prisma";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { call, ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import type { ChainReader } from "./wallet-chain.js";
import type { CustodyGateway } from "./wallet-custody.js";
import { walletRoutes } from "./wallet.orpc.js";
import { ADDRESS, fakeChain, fakeCustody, fakeWalletStore, NOW, seededWallet, silentLogger, softPasskey, type StoredApproval, walletConfig } from "./wallet.testing.js";

/* THE OWNER'S SIDE COMES FROM THEIR SESSION, and this is the only door it comes through (wallet.routes.test.ts pins the
 * sandbox's door shut): the policy, the passkeys that may approve, the approvals the signer spends, the withdrawal. */

const user = { id: `user-1`, email: `owner@example.test`, name: `Owner`, image: null, emailVerified: true };
const OWN = `0x1111111111111111111111111111111111111111`;
const on = walletConfig();
const off = walletConfig({ custodyUrl: ``, custodyKey: `` });

const context = (prisma: PrismaClient, over: Partial<OrpcContext> = {}): OrpcContext =>
    // SAFETY: the wallet's handlers read prisma, config, user and logger and nothing else of the context.
    ({ prisma, config: on, user, logger: silentLogger, ...over }) as never;

const routes = (deps: { custody?: CustodyGateway; chain?: ChainReader; onramp?: (config: Config, address: string) => Promise<string> } = {}) =>
    walletRoutes({ custody: deps.custody ?? fakeCustody(), chain: deps.chain ?? fakeChain(), onramp: deps.onramp, now: () => NOW });

const refusal = async (promise: Promise<unknown>): Promise<{ code: string; message: string }> => {
    const error = await promise.then(
        () => undefined,
        (thrown: Error) => thrown,
    );
    expect(error).toBeInstanceOf(ORPCError);
    return { code: error instanceof ORPCError ? error.code : ``, message: error?.message ?? `` };
};

describe(`setPolicy`, () => {
    const policy = { network: `eip155:8453` as const, perPaymentMaxUsd: `2.00`, dailyCapUsd: `20.00` };

    it(`requires a session: a connect token is not a way in`, async () => {
        const { prisma } = fakeWalletStore();
        expect((await refusal(call(routes().setPolicy, policy, { context: context(prisma, { user: null }) }))).code).toBe(`UNAUTHORIZED`);
    });

    it(`refuses on a platform with no custody provider, the routes' own 404`, async () => {
        const custody = fakeCustody();
        const { prisma } = fakeWalletStore();
        expect((await refusal(call(routes({ custody }).setPolicy, policy, { context: context(prisma, { config: off }) }))).code).toBe(`NOT_FOUND`);
        expect(custody.wallet).not.toHaveBeenCalled();
    });

    it(`creates the account's wallet on that network when there is none, and answers the whole stored policy`, async () => {
        const custody = fakeCustody();
        const { prisma, wallets } = fakeWalletStore();
        expect(await call(routes({ custody }).setPolicy, policy, { context: context(prisma) })).toEqual({
            ...policy,
            // Absent fields keep the schema's defaults: the unasked ceiling the old per-payment default, no lists, no passkey.
            unaskedMaxUsd: `1.00`,
            allowHosts: [],
            denyHosts: [],
            requirePasskey: false,
        });
        expect(custody.wallet).toHaveBeenCalledWith(`user-1:eip155:8453`, `eip155:8453`);
        expect(wallets[0]).toMatchObject({ userId: `user-1`, network: `eip155:8453`, address: ADDRESS, perPaymentMaxUsd: `2.00` });
    });

    it(`writes the whole policy in one spelling: amounts normalized, hosts as patterns, and leaves absent fields as stored`, async () => {
        const { prisma, wallets } = fakeWalletStore({ wallets: [seededWallet({ denyHosts: [`bad.test`] })] });
        const answer = await call(
            routes().setPolicy,
            { ...policy, perPaymentMaxUsd: `2`, unaskedMaxUsd: `0.5`, allowHosts: [`https://API.Example.com/path`, `*.example.org`, `api.example.com`] },
            { context: context(prisma) },
        );
        expect(answer).toMatchObject({ perPaymentMaxUsd: `2.00`, unaskedMaxUsd: `0.50`, allowHosts: [`api.example.com`, `*.example.org`], denyHosts: [`bad.test`] });
        expect(wallets[0]?.denyHosts).toEqual([`bad.test`]);
    });

    it(`refuses a host list holding what is no host, naming it`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const refused = await refusal(call(routes().setPolicy, { ...policy, denyHosts: [`ok.test`, `not a host`] }, { context: context(prisma) }));
        expect(refused).toMatchObject({ code: `BAD_REQUEST` });
        expect(refused.message).toContain(`not a host`);
    });

    it(`refuses to ask for a passkey on every approval while none is pinned`, async () => {
        const { prisma, wallets } = fakeWalletStore({ wallets: [seededWallet()] });
        expect((await refusal(call(routes().setPolicy, { ...policy, requirePasskey: true }, { context: context(prisma) }))).code).toBe(`PRECONDITION_FAILED`);
        expect(wallets[0]?.requirePasskey).toBe(false);
    });
});

describe(`status and history`, () => {
    it(`answers the signer's view with the approvers pinned`, async () => {
        const passkey = softPasskey();
        const { prisma } = fakeWalletStore({
            wallets: [seededWallet()],
            approvers: [{ userId: `user-1`, credentialId: passkey.credentialId, publicKey: passkey.publicKey, rpId: `app.test`, label: null, createdAt: NOW }],
        });
        const status = await call(routes({ chain: fakeChain({ balance: 2_500_000n }) }).status, { network: `eip155:8453` }, { context: context(prisma) });
        expect(status).toMatchObject({ address: ADDRESS, spentTodayUsd: `0.00`, balanceUsd: `2.50`, unaskedMaxUsd: `1.00` });
        expect(status.approvers).toEqual([{ credentialId: passkey.credentialId, publicKey: passkey.publicKey, rpId: `app.test`, createdAt: NOW.toISOString() }]);
    });

    it(`lists no payments for a network the account has no wallet on`, async () => {
        const { prisma } = fakeWalletStore();
        expect(await call(routes().history, { network: `eip155:84532` }, { context: context(prisma) })).toEqual({ payments: [] });
    });
});

describe(`pinning a passkey as an approver`, () => {
    const pinOf = (passkey = softPasskey(), rpId = `app.test`) => ({
        credentialId: passkey.credentialId,
        publicKey: passkey.publicKey,
        rpId,
        label: `Laptop`,
        cosign: passkey.cosign({ v: 1, sandbox: `platform`, item: passkey.credentialId, digest: walletApprovalDigest({ kind: `pin`, credentialId: passkey.credentialId }) }, rpId),
    });

    it(`pins a passkey that proved holding its key over the pin subject`, async () => {
        const { prisma, approvers } = fakeWalletStore();
        const pin = pinOf();
        expect(await call(routes().pinApprover, pin, { context: context(prisma) })).toMatchObject({ credentialId: pin.credentialId, rpId: `app.test`, label: `Laptop` });
        expect(approvers).toHaveLength(1);
    });

    it(`refuses a passkey of another site than the editor this platform serves`, async () => {
        const { prisma, approvers } = fakeWalletStore();
        expect((await refusal(call(routes().pinApprover, pinOf(softPasskey(), `evil.test`), { context: context(prisma) }))).code).toBe(`BAD_REQUEST`);
        expect(approvers).toHaveLength(0);
    });

    it(`refuses a co-signature that does not verify under the key being pinned`, async () => {
        const { prisma, approvers } = fakeWalletStore();
        // Another passkey's assertion, presented as proof for this one's key.
        const pin = { ...pinOf(), publicKey: softPasskey().publicKey };
        expect((await refusal(call(routes().pinApprover, pin, { context: context(prisma) }))).code).toBe(`FORBIDDEN`);
        expect(approvers).toHaveLength(0);
    });

    it(`pins at most ten approvers an account`, async () => {
        const held = Array.from({ length: 10 }, (_, index) => ({
            userId: `user-1`,
            credentialId: `held-${index}`,
            publicKey: softPasskey().publicKey,
            rpId: `app.test`,
            label: null,
            createdAt: NOW,
        }));
        const { prisma } = fakeWalletStore({ approvers: held });
        expect((await refusal(call(routes().pinApprover, pinOf(), { context: context(prisma) }))).code).toBe(`CONFLICT`);
    });

    it(`keeps the last approver while a wallet asks for a passkey, and unpins otherwise`, async () => {
        const passkey = softPasskey();
        const row = { userId: `user-1`, credentialId: passkey.credentialId, publicKey: passkey.publicKey, rpId: `app.test`, label: null, createdAt: NOW };
        const asking = fakeWalletStore({ wallets: [seededWallet({ requirePasskey: true })], approvers: [{ ...row }] });
        const unpin = { credentialId: passkey.credentialId };
        expect((await refusal(call(routes().unpinApprover, unpin, { context: context(asking.prisma) }))).code).toBe(`PRECONDITION_FAILED`);
        const free = fakeWalletStore({ wallets: [seededWallet()], approvers: [{ ...row }] });
        expect(await call(routes().unpinApprover, unpin, { context: context(free.prisma) })).toEqual({ ok: true });
        expect(free.approvers).toHaveLength(0);
    });
});

describe(`approving one payment or withdrawal`, () => {
    const subject = { kind: `payment` as const, network: `eip155:8453`, payTo: `0x209693Bc6afc0C5328bA36FaF03C514EF312287C`, amountUsd: `0.5`, host: `API.example.com` };
    const digest = walletApprovalDigest(subject);
    const pinned = (passkey: ReturnType<typeof softPasskey>) => ({
        userId: `user-1`,
        credentialId: passkey.credentialId,
        publicKey: passkey.publicKey,
        rpId: `app.test`,
        label: null,
        createdAt: NOW,
    });

    it(`records a session approval of the subject's digest, good for ten minutes`, async () => {
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet()] });
        const answer = await call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject }, { context: context(prisma) });
        expect(answer).toEqual({ approvalId: approvals[0]?.id ?? `none`, expiresAt: new Date(NOW.getTime() + 10 * 60_000).toISOString(), method: `session` });
        // The digest the signer recomputes; the subject's fields in that same spelling.
        expect(approvals[0]).toMatchObject({ digest, kind: `payment`, amountUsd: `0.50`, host: `api.example.com`, sandboxId: `sbx-1`, item: `card-1`, credentialId: null });
    });

    it(`refuses a sandbox not the account's own, and "platform" for anything but a withdrawal`, async () => {
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet()], sandboxes: [{ id: `sbx-2`, ownerId: `user-2`, tokenDigest: `x` }] });
        expect((await refusal(call(routes().approve, { sandboxId: `sbx-2`, item: `card-1`, subject }, { context: context(prisma) }))).code).toBe(`NOT_FOUND`);
        expect((await refusal(call(routes().approve, { sandboxId: `platform`, item: `card-1`, subject }, { context: context(prisma) }))).code).toBe(`BAD_REQUEST`);
        expect(approvals).toHaveLength(0);
        const withdrawal = { kind: `withdraw` as const, network: `eip155:8453`, to: OWN, amountUsd: `3.00` };
        expect(await call(routes().approve, { sandboxId: `platform`, item: `form-1`, subject: withdrawal }, { context: context(prisma) })).toMatchObject({ method: `session` });
    });

    it(`records a passkey approval verified under the PINNED key, never the one the request carries`, async () => {
        const passkey = softPasskey();
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet({ requirePasskey: true })], approvers: [pinned(passkey)] });
        const cosign = passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `card-1`, digest });
        expect(await call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject, cosign }, { context: context(prisma) })).toMatchObject({ method: `passkey` });
        expect(approvals[0]).toMatchObject({ method: `passkey`, credentialId: passkey.credentialId });

        // A passkey nobody pinned, however valid its own assertion, approves nothing.
        const stranger = softPasskey();
        const unpinned = stranger.cosign({ v: 1, sandbox: `sbx-1`, item: `card-2`, digest });
        expect((await refusal(call(routes().approve, { sandboxId: `sbx-1`, item: `card-2`, subject, cosign: unpinned }, { context: context(prisma) }))).code).toBe(
            `FORBIDDEN`,
        );
        // The pinned credential's id with a key of the request's own: verified under the stored key, so refused.
        const forged = { ...stranger.cosign({ v: 1, sandbox: `sbx-1`, item: `card-3`, digest }), credentialId: passkey.credentialId };
        expect((await refusal(call(routes().approve, { sandboxId: `sbx-1`, item: `card-3`, subject, cosign: forged }, { context: context(prisma) }))).code).toBe(
            `FORBIDDEN`,
        );
    });

    it(`refuses a co-signature over another subject, card or site`, async () => {
        const passkey = softPasskey();
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()], approvers: [pinned(passkey)] });
        const request = (cosign: ReturnType<typeof passkey.cosign>) => call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject, cosign }, { context: context(prisma) });
        const otherDigest = walletApprovalDigest({ ...subject, amountUsd: `5.00` });
        expect((await refusal(request(passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `card-1`, digest: otherDigest })))).code).toBe(`FORBIDDEN`);
        expect((await refusal(request(passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `card-9`, digest })))).code).toBe(`FORBIDDEN`);
        expect((await refusal(request(passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `card-1`, digest }, `evil.test`)))).code).toBe(`FORBIDDEN`);
    });

    it(`refuses a session approval where the wallet asks for a passkey`, async () => {
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet({ requirePasskey: true })] });
        expect((await refusal(call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject }, { context: context(prisma) }))).code).toBe(`FORBIDDEN`);
        expect(approvals).toHaveLength(0);
    });

    it(`answers the standing approval to a repeated ask, and makes a session yes anew once the last is spent or lapsed`, async () => {
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet()] });
        const ask = () => call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject }, { context: context(prisma) });
        const first = await ask();
        expect((await ask()).approvalId).toBe(first.approvalId);
        expect(approvals).toHaveLength(1);
        Object.assign(approvals[0] ?? {}, { spentAt: NOW });
        const second = await ask();
        expect(second.approvalId).not.toBe(first.approvalId);
        expect(approvals).toHaveLength(2);
    });

    it(`never makes a second approval from a replayed passkey co-signature`, async () => {
        const passkey = softPasskey();
        const { prisma, approvals } = fakeWalletStore({ wallets: [seededWallet()], approvers: [pinned(passkey)] });
        const cosign = passkey.cosign({ v: 1, sandbox: `sbx-1`, item: `card-1`, digest });
        const ask = () => call(routes().approve, { sandboxId: `sbx-1`, item: `card-1`, subject, cosign }, { context: context(prisma) });
        expect((await ask()).method).toBe(`passkey`);
        Object.assign(approvals[0] ?? {}, { spentAt: NOW });
        expect((await refusal(ask())).code).toBe(`CONFLICT`);
        expect(approvals).toHaveLength(1);
    });
});

describe(`withdrawing`, () => {
    const request = { network: `eip155:8453` as const, to: OWN, amountUsd: `3`, approvalId: `approval-w` };
    const withdrawal = (over: Partial<StoredApproval> = {}): StoredApproval => ({
        id: `approval-w`,
        userId: `user-1`,
        digest: walletApprovalDigest({ kind: `withdraw`, network: `eip155:8453`, to: OWN, amountUsd: `3.00` }),
        kind: `withdraw`,
        network: `eip155:8453`,
        payTo: OWN,
        amountUsd: `3.00`,
        host: null,
        sandboxId: `platform`,
        item: `form-1`,
        method: `session`,
        credentialId: null,
        expiresAt: new Date(NOW.getTime() + 60_000),
        spentAt: null,
        createdAt: NOW,
        ...over,
    });
    const none: StoredApproval[] = [];
    const relaying = () => fakeCustody({ provider: `cdp`, submitAuthorization: jest.fn(async () => `0x${`EE`.repeat(32)}`) });

    it(`signs a transfer to the owner's address under its approval, relays it, and records a withdraw row off the day's cap`, async () => {
        const custody = relaying();
        // A $1 daily cap the $3 withdrawal would pass were it an agent's payment.
        const { prisma, payments, approvals } = fakeWalletStore({ wallets: [seededWallet({ dailyCapUsd: `1.00` })], approvals: [withdrawal()] });
        const row = await call(routes({ custody, chain: fakeChain({ balance: 10_000_000n }) }).withdraw, request, { context: context(prisma) });
        expect(row).toMatchObject({ kind: `withdraw`, amountUsd: `3.00`, payTo: OWN, host: ``, status: `signed`, approved: `session`, transaction: `0x${`ee`.repeat(32)}` });
        expect(approvals[0]?.spentAt).toEqual(NOW);
        expect(payments[0]).toMatchObject({ approvalId: `approval-w`, kind: `withdraw` });
        expect(custody.signTypedData).toHaveBeenCalledWith(
            `cw-1`,
            expect.objectContaining({ domain: expect.objectContaining({ name: `USD Coin`, chainId: 8453 }), message: expect.objectContaining({ from: ADDRESS, to: OWN, value: `3000000` }) }),
            row.id,
        );
        expect(custody.submitAuthorization).toHaveBeenCalledWith(expect.objectContaining({ chainId: 8453 }), expect.objectContaining({ to: OWN }), `0x${`ab`.repeat(65)}`, row.id);
    });

    it(`answers a clear refusal on a custody provider that cannot put a transfer on chain`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()], approvals: [withdrawal()] });
        const refused = await refusal(call(routes().withdraw, request, { context: context(prisma) }));
        expect(refused.code).toBe(`PRECONDITION_FAILED`);
        expect(refused.message).toContain(`not supported`);
    });

    it.each([
        [`no approval of it`, none],
        [`an approval of another amount`, [withdrawal({ digest: walletApprovalDigest({ kind: `withdraw`, network: `eip155:8453`, to: OWN, amountUsd: `30.00` }) })]],
        [`an approval of another address`, [withdrawal({ digest: walletApprovalDigest({ kind: `withdraw`, network: `eip155:8453`, to: ADDRESS, amountUsd: `3.00` }) })]],
        [`a payment's approval`, [withdrawal({ kind: `payment` })]],
    ])(`refuses a withdrawal under %s, and moves nothing`, async (_label, approvals) => {
        const custody = relaying();
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()], approvals });
        expect((await refusal(call(routes({ custody, chain: fakeChain({ balance: 10_000_000n }) }).withdraw, request, { context: context(prisma) }))).code).toBe(`FORBIDDEN`);
        expect(custody.signTypedData).not.toHaveBeenCalled();
        expect(payments).toHaveLength(0);
    });

    it(`refuses more than the wallet holds, and a balance the chain cannot say`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()], approvals: [withdrawal()] });
        expect((await refusal(call(routes({ custody: relaying(), chain: fakeChain({ balance: 2_000_000n }) }).withdraw, request, { context: context(prisma) }))).code).toBe(
            `BAD_REQUEST`,
        );
        expect((await refusal(call(routes({ custody: relaying(), chain: fakeChain({ down: true }) }).withdraw, request, { context: context(prisma) }))).code).toBe(
            `SERVICE_UNAVAILABLE`,
        );
    });

    it(`leaves a signed transfer the relayer could not send as \`signed\`, for the chain to settle or expire`, async () => {
        const custody = fakeCustody({
            provider: `cdp`,
            submitAuthorization: async () => {
                throw new Error(`relayer has no ETH`);
            },
        });
        const { prisma, payments } = fakeWalletStore({ wallets: [seededWallet()], approvals: [withdrawal()] });
        const refused = await refusal(call(routes({ custody, chain: fakeChain({ balance: 10_000_000n }) }).withdraw, request, { context: context(prisma) }));
        expect(refused.code).toBe(`BAD_GATEWAY`);
        expect(refused.message).toContain(`relayer has no ETH`);
        expect(payments[0]).toMatchObject({ status: `signed`, transaction: null });
    });
});

describe(`funding`, () => {
    it(`answers Circle's faucet on Base Sepolia`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet({ network: `eip155:84532` })] });
        expect(await call(routes().fund, { network: `eip155:84532` }, { context: context(prisma) })).toEqual({ url: `https://faucet.circle.com/`, kind: `faucet` });
    });

    it(`refuses an onramp on a platform that has none, naming the address to send USDC to`, async () => {
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        const refused = await refusal(call(routes().fund, { network: `eip155:8453` }, { context: context(prisma) }));
        expect(refused.code).toBe(`PRECONDITION_FAILED`);
        expect(refused.message).toContain(ADDRESS);
    });

    it(`answers a Coinbase Onramp session for the wallet's address where the operator turned it on`, async () => {
        const onramp = jest.fn(async () => `https://pay.coinbase.com/buy?sessionToken=t`);
        const config = { ...on, wallet: { ...on.wallet, onramp: true }, cdp: { ...on.cdp, apiKeyId: `id`, apiKeySecret: `secret` } };
        const { prisma } = fakeWalletStore({ wallets: [seededWallet()] });
        expect(await call(routes({ onramp }).fund, { network: `eip155:8453` }, { context: context(prisma, { config }) })).toEqual({
            url: `https://pay.coinbase.com/buy?sessionToken=t`,
            kind: `onramp`,
        });
        expect(onramp).toHaveBeenCalledWith(config, ADDRESS);
    });
});
