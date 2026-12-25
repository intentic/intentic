// The owner's yes on the wallet, as the editor gets it from the platform: a plain approval where the wallet asks no
// passkey, a passkey co-signature first where it does, and every way it stops said rather than sent as a yes the platform
// would refuse. The co-signature is made by a fake authenticator holding a real P-256 key, and checked with the contract's
// own verifier, the one the platform runs: so a challenge, a digest or an encoding the editor gets wrong fails here.
import "@intentic/testing/dom";
import type { WalletApproval, WalletApprover } from "@intentic/api-contract";
import type { PasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { verifyPasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { walletApprovalDigest, type WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { unstubbed } from "@intentic/testing";
import { ORPCError } from "@orpc/client";
import { approvalRefusal, approveOnWallet, cardSubject, paymentSubject, type WalletApprovalAsk, type WalletApprovalDoors } from "./walletApproval";
import { cosignWithPasskey } from "./walletPasskey";
import { type FakeAuthenticator, fakeAuthenticator } from "./walletPasskey.testing";

const RP = `app.intentic.test`;
const PAYMENT: WalletApprovalSubject = {
    kind: `payment`,
    network: `eip155:84532`,
    payTo: `0xAbC0000000000000000000000000000000000001`,
    amountUsd: `2.5`,
    host: `api.example.com`,
};
const CARD: WalletApprovalSubject = { kind: `card`, rail: `link`, merchantHost: `shop.example.com`, amountMinor: 2340, currency: `eur` };
const APPROVAL: WalletApproval = { approvalId: `appr_1`, expiresAt: `2026-12-21T12:10:00.000Z`, method: `session` };

type Policy = Awaited<ReturnType<WalletApprovalDoors[`cards`]>>;
const wallet = (policy: Policy, authenticator?: FakeAuthenticator) => {
    const approve = jest.fn(async (_input: { sandboxId: string; item: string; subject: WalletApprovalSubject; cosign?: PasskeyCosign }) => APPROVAL);
    const read: string[] = [];
    const doors: WalletApprovalDoors = {
        status: async (network) => {
            read.push(network);
            return unstubbed(`wallet status`, policy);
        },
        // A card moves on no network: its passkey policy is the cards' to say, never one network's wallet.
        cards: async () => {
            read.push(`cards`);
            return policy;
        },
        approve,
        cosign: (challenge, approvers, rpId) => {
            if (authenticator === undefined) {
                throw new Error(`no passkey was to be asked`);
            }
            return cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials);
        },
        rpId: () => RP,
    };
    return { doors, approve, read };
};
const pinned = async (): Promise<ReturnType<typeof wallet> & { authenticator: FakeAuthenticator; approver: WalletApprover }> => {
    const authenticator = await fakeAuthenticator(RP);
    const approver = await authenticator.approver(`Work laptop`);
    return { ...wallet({ requirePasskey: true, approvers: [approver] }, authenticator), authenticator, approver };
};
const ask = (item: string, subject: WalletApprovalSubject = PAYMENT): WalletApprovalAsk => ({ sandboxId: `sbx_1`, item, subject });
const refusalOf = (asked: Promise<unknown>): Promise<string> => asked.then(() => `approved`, approvalRefusal);

it.each([[PAYMENT, `eip155:84532`], [CARD, `cards`]] as const)(
    `asks for an approval of exactly what was shown, with no passkey where none is asked and the same item each time`,
    async (subject, policy) => {
        const { doors, approve, read } = wallet({ requirePasskey: false, approvers: [] });
        expect(await approveOnWallet(ask(`pay-1`, subject), doors)).toEqual(APPROVAL);
        await approveOnWallet(ask(`pay-1`, subject), doors);
        expect(approve.mock.calls).toEqual([[ask(`pay-1`, subject)], [ask(`pay-1`, subject)]]);
        expect(read).toEqual([policy, policy]);
    },
);

it.each([[PAYMENT, { ...PAYMENT, amountUsd: `2.6` }], [CARD, { ...CARD, merchantHost: `shop.example.co` }]] as const)(
    `co-signs exactly what was shown with a pinned passkey, which the platform's verifier accepts for nothing else`,
    async (subject, other) => {
        const { doors, approve, authenticator, approver } = await pinned();
        const item = `cosign-${subject.kind}`;
        await approveOnWallet(ask(item, subject), doors);

        const { cosign, ...sent } = approve.mock.calls[0]![0];
        expect(sent).toEqual(ask(item, subject));
        const verified = (digest: string) => verifyPasskeyCosign(cosign!, { sandbox: `sbx_1`, item, digest });
        expect(await verified(walletApprovalDigest(subject))).toEqual({ ok: true });
        expect((await verified(walletApprovalDigest(other))).ok).toBe(false);
        // Only the wallet's own passkeys are offered to the browser.
        expect(authenticator.asked().allowCredentials).toEqual([approver.credentialId]);
    },
);

it(`sends nothing without a passkey made here, or once the person cancels it`, async () => {
    const elsewhere = await (await fakeAuthenticator(`other.example`)).approver();
    for (const [approvers, said] of [[[], `none is added yet`], [[elsewhere], `made on ${RP}`]] as const) {
        const { doors, approve } = wallet({ requirePasskey: true, approvers: [...approvers] });
        expect(await refusalOf(approveOnWallet(ask(`pay-1`), doors))).toContain(said);
        expect(approve).not.toHaveBeenCalled();
    }
    const { doors, approve, authenticator } = await pinned();
    authenticator.refuse(new DOMException(`The operation either timed out or was not allowed.`, `NotAllowedError`));
    expect(await refusalOf(approveOnWallet(ask(`pay-1`), doors))).toBe(`The passkey was not used, so nothing was approved.`);
    expect(approve).not.toHaveBeenCalled();
});

it(`refuses a passkey that answered but is not one of the wallet's`, async () => {
    const { approver } = await pinned();
    const stranger = await fakeAuthenticator(RP);
    await stranger.approver();
    const { doors, approve } = wallet({ requirePasskey: true, approvers: [approver] }, stranger);
    expect(await refusalOf(approveOnWallet(ask(`pay-1`), doors))).not.toBe(`approved`);
    expect(approve).not.toHaveBeenCalled();
});

// The platform makes a passkey approval once per card: a co-signature names no time, so a spent or lapsed one is never
// made again under the same item. A second ask goes under a fresh item, and the co-signature binds that one.
it(`asks again under a fresh item once this card's approval was made, or the platform says it was already spent`, async () => {
    const { doors, approve } = await pinned();
    approve.mockRejectedValueOnce(new ORPCError(`CONFLICT`, { message: `that approval is spent or lapsed` }));
    expect(await refusalOf(approveOnWallet(ask(`pay-again`), doors))).toBe(`This payment's approval was already used. Press again to approve it anew.`);
    expect(await approveOnWallet(ask(`pay-again`), doors)).toEqual(APPROVAL);

    const [first, second] = approve.mock.calls.map(([input]) => input);
    expect(first?.item).toBe(`pay-again`);
    expect(second?.item).toMatch(/^pay-again#\d+$/u);
    const digest = walletApprovalDigest(PAYMENT);
    expect(await verifyPasskeyCosign(second!.cosign!, { sandbox: `sbx_1`, item: second!.item, digest })).toEqual({ ok: true });
    expect((await verifyPasskeyCosign(second!.cosign!, { sandbox: `sbx_1`, item: `pay-again`, digest })).ok).toBe(false);
});

it.each([
    [`base-sepolia`, `eip155:84532`],
    [`solana`, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`],
])(`binds a payment on %s to the network the platform signs on, and a card to its currency as the platform spells it`, (network, bound) => {
    expect(paymentSubject({ network, payTo: `0xabc`, amountUsd: `0.10`, host: `api.example.com` })).toMatchObject({ network: bound });
    expect(cardSubject({ rail: `link`, merchantHost: `shop.example.com`, amountMinor: 2340, currency: `EUR` })).toEqual(CARD);
});

it(`refuses a payment on a network the wallet does not use before asking anyone`, async () => {
    const { doors, read } = wallet({ requirePasskey: false, approvers: [] });
    expect(await refusalOf(approveOnWallet(ask(`pay-1`, { ...PAYMENT, network: `solana:mainnet` }), doors))).toContain(`a network the wallet does not use`);
    expect(read).toEqual([]);
});
