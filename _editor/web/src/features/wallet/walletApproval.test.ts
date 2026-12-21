// The owner's yes on the wallet, as the editor gets it from the platform: a plain approval where the wallet asks no
// passkey, a passkey co-signature first where it does, and every way it stops (no passkey pinned, none made here, the
// person cancelled, the platform refused) said in words rather than sent as a yes the platform would refuse. The
// co-signature is made by a fake authenticator holding a real P-256 key, and checked with the contract's own verifier,
// the one the platform runs: so a challenge, a digest or an encoding the editor gets wrong fails here.
import "@intentic/testing/dom";
import type { WalletApproval, WalletApprover, WalletOwnerStatus } from "@intentic/api-contract";
import { type PasskeyCosign, verifyPasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { walletApprovalDigest, type WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { ORPCError } from "@orpc/client";
import { fakeAuthenticator } from "./walletPasskey.testing";

const { approvalRefusal, approveOnWallet, cardSubject, paymentSubject, walletNetworkOf, WalletApprovalRefused } = await import("./walletApproval");
const { cosignWithPasskey, WalletPasskeyError } = await import("./walletPasskey");

const RP = `app.intentic.test`;
const PAYMENT: WalletApprovalSubject = {
    kind: `payment`,
    network: `eip155:84532`,
    payTo: `0xAbC0000000000000000000000000000000000001`,
    amountUsd: `2.5`,
    host: `api.example.com`,
};

const statusOf = (requirePasskey: boolean, approvers: WalletApprover[] = []): WalletOwnerStatus => ({
    network: `eip155:84532`,
    address: `0x1111111111111111111111111111111111111111`,
    perPaymentMaxUsd: `5.00`,
    dailyCapUsd: `20.00`,
    unaskedMaxUsd: `1.00`,
    allowHosts: [],
    denyHosts: [],
    requirePasskey,
    spentTodayUsd: `0.00`,
    balanceUsd: `12.00`,
    approvers,
});

const APPROVAL: WalletApproval = { approvalId: `appr_1`, expiresAt: `2026-12-21T12:10:00.000Z`, method: `session` };

const doorsFor = async (status: WalletOwnerStatus, cosign = (..._args: Parameters<typeof cosignWithPasskey>) => cosignWithPasskey(..._args)) => {
    const approve = jest.fn(async (_input: { sandboxId: string; item: string; subject: WalletApprovalSubject; cosign?: PasskeyCosign }) => APPROVAL);
    const statuses = jest.fn(async (_network: string) => status);
    const cards = jest.fn(async () => ({ requirePasskey: status.requirePasskey, approvers: status.approvers }));
    return { doors: { status: statuses, cards, approve, cosign, rpId: () => RP }, approve, statuses, cards };
};

describe(`a wallet that asks no passkey`, () => {
    it(`asks the platform for an approval of exactly the subject, with no ceremony`, async () => {
        const cosign = jest.fn(cosignWithPasskey);
        const { doors, approve, statuses } = await doorsFor(statusOf(false), cosign);

        expect(await approveOnWallet({ sandboxId: `sbx_1`, item: `pay-1`, subject: PAYMENT }, doors)).toEqual(APPROVAL);

        expect(statuses.mock.calls).toEqual([[`eip155:84532`]]);
        expect(approve.mock.calls).toEqual([[{ sandboxId: `sbx_1`, item: `pay-1`, subject: PAYMENT }]]);
        expect(cosign).not.toHaveBeenCalled();
    });
});

describe(`a wallet that asks a passkey`, () => {
    it(`co-signs the subject's digest with a pinned passkey, which the platform's verifier accepts`, async () => {
        const authenticator = await fakeAuthenticator(RP);
        const approver = await authenticator.approver(`Work laptop`);
        const { doors, approve } = await doorsFor(statusOf(true, [approver]), (challenge, approvers, rpId) =>
            cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials),
        );

        await approveOnWallet({ sandboxId: `sbx_1`, item: `pay-cosign`, subject: PAYMENT }, doors);

        const sent = approve.mock.calls[0]![0];
        const cosign = sent.cosign!;
        expect(sent.item).toBe(`pay-cosign`);
        expect(cosign.challenge).toEqual({ v: 1, sandbox: `sbx_1`, item: `pay-cosign`, digest: walletApprovalDigest(PAYMENT) });
        expect(cosign.credentialId).toBe(approver.credentialId);
        expect(cosign.label).toBe(`Work laptop`);
        expect(await verifyPasskeyCosign(cosign, { sandbox: `sbx_1`, item: `pay-cosign`, digest: walletApprovalDigest(PAYMENT) })).toEqual({
            ok: true,
        });
        // Only the wallet's own passkeys are offered to the browser.
        expect(authenticator.asked().allowCredentials).toEqual([approver.credentialId]);
    });

    it(`says to add a passkey when none is pinned, and asks nothing of the platform`, async () => {
        const { doors, approve } = await doorsFor(statusOf(true));

        const refused = approveOnWallet({ sandboxId: `sbx_1`, item: `pay-1`, subject: PAYMENT }, doors);

        await expect(refused).rejects.toBeInstanceOf(WalletApprovalRefused);
        await expect(refused).rejects.toThrow(`none is added yet`);
        expect(approve).not.toHaveBeenCalled();
    });

    it(`names the host where the pinned passkeys were made, when none was made here`, async () => {
        const elsewhere = await (await fakeAuthenticator(`other.example`)).approver(`Phone`);
        const { doors, approve } = await doorsFor(statusOf(true, [elsewhere]));

        await expect(approveOnWallet({ sandboxId: `sbx_1`, item: `pay-1`, subject: PAYMENT }, doors)).rejects.toThrow(`made on ${RP}`);
        expect(approve).not.toHaveBeenCalled();
    });

    it(`sends nothing when the person cancels the passkey`, async () => {
        const authenticator = await fakeAuthenticator(RP);
        const approver = await authenticator.approver();
        authenticator.refuse(new DOMException(`The operation either timed out or was not allowed.`, `NotAllowedError`));
        const { doors, approve } = await doorsFor(statusOf(true, [approver]), (challenge, approvers, rpId) =>
            cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials),
        );

        const caught = await approveOnWallet({ sandboxId: `sbx_1`, item: `pay-1`, subject: PAYMENT }, doors).then(
            () => undefined,
            (error: Error) => error,
        );

        expect(approve).not.toHaveBeenCalled();
        expect(caught).toBeInstanceOf(DOMException);
        expect(caught === undefined ? undefined : approvalRefusal(caught)).toBe(`The passkey was not used, so nothing was approved.`);
    });

    // The platform makes a passkey approval once per card: a co-signature names no time, so a spent or lapsed one is
    // never made again under the same item. A second ask (the yes failed after the approval, or it lapsed) goes under
    // a fresh item, and the co-signature binds that one.
    it(`asks again under a fresh item, the one the co-signature binds too`, async () => {
        const authenticator = await fakeAuthenticator(RP);
        const approver = await authenticator.approver();
        const { doors, approve } = await doorsFor(statusOf(true, [approver]), (challenge, approvers, rpId) =>
            cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials),
        );
        const ask = { sandboxId: `sbx_1`, item: `pay-again`, subject: PAYMENT };

        await approveOnWallet(ask, doors);
        await approveOnWallet(ask, doors);

        const [first, second] = approve.mock.calls.map(([input]) => input);
        expect(first?.item).toBe(`pay-again`);
        expect(first?.cosign?.challenge.item).toBe(`pay-again`);
        expect(second?.item).toMatch(/^pay-again#\d+$/u);
        expect(second?.cosign?.challenge.item).toBe(second?.item);
        const digest = walletApprovalDigest(PAYMENT);
        expect(await verifyPasskeyCosign(second!.cosign!, { sandbox: `sbx_1`, item: second!.item, digest })).toEqual({ ok: true });
        // Nor could the platform take the second co-signature for the first card's item.
        expect((await verifyPasskeyCosign(second!.cosign!, { sandbox: `sbx_1`, item: `pay-again`, digest })).ok).toBe(false);
    });

    it(`says to press again when the platform already spent this card's approval, and the press after asks anew`, async () => {
        const authenticator = await fakeAuthenticator(RP);
        const approver = await authenticator.approver();
        const { doors, approve } = await doorsFor(statusOf(true, [approver]), (challenge, approvers, rpId) =>
            cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials),
        );
        approve.mockRejectedValueOnce(
            new ORPCError(`CONFLICT`, { message: `this card was already approved once and that approval is spent or lapsed` }),
        );
        const ask = { sandboxId: `sbx_1`, item: `pay-spent`, subject: PAYMENT };

        const caught = await approveOnWallet(ask, doors).then(
            () => undefined,
            (error: Error) => error,
        );
        expect(caught).toBeInstanceOf(WalletApprovalRefused);
        expect(caught === undefined ? undefined : approvalRefusal(caught)).toBe(
            `This payment's approval was already used. Press again to approve it anew.`,
        );

        expect(await approveOnWallet(ask, doors)).toEqual(APPROVAL);
        expect(approve.mock.calls[1]?.[0].item).toMatch(/^pay-spent#\d+$/u);
    });

    it(`keeps the card's own item for a repeated approval over the session, which the platform hands back while it stands`, async () => {
        const { doors, approve } = await doorsFor(statusOf(false));
        const ask = { sandboxId: `sbx_1`, item: `pay-session`, subject: PAYMENT };

        await approveOnWallet(ask, doors);
        await approveOnWallet(ask, doors);

        expect(approve.mock.calls.map(([input]) => input.item)).toEqual([`pay-session`, `pay-session`]);
    });

    it(`refuses a passkey that answered but is not one of the wallet's`, async () => {
        const pinned = await (await fakeAuthenticator(RP)).approver();
        const stranger = await fakeAuthenticator(RP);
        await stranger.approver();
        const challenge = { v: 1 as const, sandbox: `sbx_1`, item: `pay-1`, digest: walletApprovalDigest(PAYMENT) };

        await expect(cosignWithPasskey(challenge, [pinned], RP, stranger.credentials)).rejects.toBeInstanceOf(WalletPasskeyError);
    });
});

describe(`what is said when an approval does not happen`, () => {
    it(`passes the platform's refusal on, and says a failure it cannot read plainly`, () => {
        expect(approvalRefusal(new ORPCError(`FORBIDDEN`, { message: `this wallet asks a passkey for every approval` }))).toBe(
            `The platform refused: this wallet asks a passkey for every approval`,
        );
        expect(approvalRefusal(new TypeError(`Failed to fetch`))).toBe(`Could not reach the platform to approve this.`);
    });
});

describe(`the subject a card or a need is approved as`, () => {
    it(`names the network the CAIP-2 way whichever spelling the payment used`, () => {
        expect(walletNetworkOf(`base`)).toBe(`eip155:8453`);
        expect(walletNetworkOf(`eip155:84532`)).toBe(`eip155:84532`);
        expect(walletNetworkOf(`solana`)).toBe(`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`);
        expect(walletNetworkOf(`solana-devnet`)).toBe(`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`);
        expect(walletNetworkOf(`ethereum`)).toBeUndefined();
        expect(paymentSubject({ network: `base-sepolia`, payTo: `0xabc`, amountUsd: `0.10`, host: `api.example.com` })).toEqual({
            kind: `payment`,
            network: `eip155:84532`,
            payTo: `0xabc`,
            amountUsd: `0.10`,
            host: `api.example.com`,
        });
    });

    it(`refuses a payment on a network the wallet does not use before asking anyone`, async () => {
        const { doors, statuses } = await doorsFor(statusOf(false));
        const subject: WalletApprovalSubject = { ...PAYMENT, network: `solana:mainnet` };

        await expect(approveOnWallet({ sandboxId: `sbx_1`, item: `pay-1`, subject }, doors)).rejects.toThrow(`a network the wallet does not use`);
        expect(statuses).not.toHaveBeenCalled();
    });
});

// A card purchase moves on no network: whether its approval asks a passkey, and which ones may give it, is the cards'
// to say (api `wallet.cards`), never one network's wallet, which a card has none of.
describe(`a card purchase`, () => {
    const CARD: WalletApprovalSubject = { kind: `card`, rail: `link`, merchantHost: `shop.example.com`, amountMinor: 2340, currency: `eur` };

    it(`asks the platform for an approval of exactly the purchase, reading the cards rather than a wallet`, async () => {
        const { doors, approve, statuses, cards } = await doorsFor(statusOf(false));

        expect(await approveOnWallet({ sandboxId: `sbx_1`, item: `card-1`, subject: CARD }, doors)).toEqual(APPROVAL);

        expect(cards).toHaveBeenCalledTimes(1);
        expect(statuses).not.toHaveBeenCalled();
        expect(approve.mock.calls).toEqual([[{ sandboxId: `sbx_1`, item: `card-1`, subject: CARD }]]);
    });

    it(`co-signs the purchase's digest with a pinned passkey where the cards ask one`, async () => {
        const authenticator = await fakeAuthenticator(RP);
        const approver = await authenticator.approver(`Phone`);
        const { doors, approve, statuses } = await doorsFor(statusOf(true, [approver]), (challenge, approvers, rpId) =>
            cosignWithPasskey(challenge, approvers, rpId, authenticator.credentials),
        );

        await approveOnWallet({ sandboxId: `sbx_1`, item: `card-cosign`, subject: CARD }, doors);

        const cosign = approve.mock.calls[0]![0].cosign!;
        expect(statuses).not.toHaveBeenCalled();
        expect(cosign.challenge).toEqual({ v: 1, sandbox: `sbx_1`, item: `card-cosign`, digest: walletApprovalDigest(CARD) });
        expect(await verifyPasskeyCosign(cosign, { sandbox: `sbx_1`, item: `card-cosign`, digest: walletApprovalDigest(CARD) })).toEqual({
            ok: true,
        });
        // Nor could the platform take it for the same purchase at another shop.
        const elsewhere = walletApprovalDigest({ ...CARD, merchantHost: `shop.example.co` });
        expect((await verifyPasskeyCosign(cosign, { sandbox: `sbx_1`, item: `card-cosign`, digest: elsewhere })).ok).toBe(false);
    });

    it(`says to add a passkey when the cards ask one and none is pinned, and asks nothing of the platform`, async () => {
        const { doors, approve } = await doorsFor(statusOf(true));

        await expect(approveOnWallet({ sandboxId: `sbx_1`, item: `card-1`, subject: CARD }, doors)).rejects.toThrow(`none is added yet`);
        expect(approve).not.toHaveBeenCalled();
    });

    it(`is the subject an offer or a queued need shows, its currency spelled as the platform spells it`, () => {
        const offer = {
            merchantUrl: `https://shop.example.com/cart`,
            merchantHost: `shop.example.com`,
            rail: `link` as const,
            amountMinor: 2340,
            currency: `EUR`,
            limit: `24.57`,
        };
        expect(cardSubject(offer)).toEqual(CARD);
        expect(walletApprovalDigest(cardSubject(offer))).toBe(walletApprovalDigest(CARD));
    });
});
