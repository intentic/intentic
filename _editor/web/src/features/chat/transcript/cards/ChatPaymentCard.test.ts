// Needs jsdom: a payment's Pay button was drawn for every reader, while the sandbox takes a payment's answer from the
// owner alone (wallet/payment-offer.ts), so anyone else pressed a button that could only be refused. Since 2026-12-21 the
// owner's Pay is an approval on the platform first (features/wallet/walletApproval.ts), with their passkey where the
// wallet asks one, against a fake platform and a fake authenticator here; whatever stops it leaves the card waiting.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WalletApproval, WalletApprover, WalletOwnerStatus } from "@intentic/api-contract";
import { type PasskeyCosign, verifyPasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { walletApprovalDigest, type WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { IconStub } from "@intentic/ui/testing";
import { ORPCError } from "@orpc/client";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { WalletApprovalDoors } from "../../../wallet/walletApproval";
import type { Credentials } from "../../../wallet/walletPasskey";
import { fakeAuthenticator } from "../../../wallet/walletPasskey.testing";

const role = ref<MemberTier>(`owner`);
jest.doMock(`../../../../client/sandbox/useTier`, () => ({ useTier: () => ({ isOwner: computed(() => role.value === `owner`) }) }));

// The platform's wallet and this browser's passkeys, as the card reaches them (WALLET_APPROVAL_DOORS): what the wallet
// holds, the approvals it was asked for, and the authenticator a test made.
const wallet = ref<WalletOwnerStatus | undefined>(undefined);
const approve = jest.fn(
    async (_input: { sandboxId: string; item: string; subject: WalletApprovalSubject; cosign?: PasskeyCosign }): Promise<WalletApproval> => ({
        approvalId: `appr_1`,
        expiresAt: `2026-12-21T12:10:00.000Z`,
        method: `session`,
    }),
);
const status = jest.fn(async (_network: string) => wallet.value!);
let passkeys: Credentials | undefined;
const doors: WalletApprovalDoors = {
    status,
    cards: async () => {
        throw new Error(`a payment never reads the cards`);
    },
    approve,
    cosign: (challenge, approvers, rpId) => cosignWithPasskey(challenge, approvers, rpId, passkeys),
    rpId: () => location.hostname,
};

const { activeSandboxScope, SANDBOX_SCOPE } = await import("../../../../client/sandbox/scope/useSandboxScope");
const { WALLET_APPROVAL_DOORS } = await import("../../../wallet/walletApproval");
const { cosignWithPasskey } = await import("../../../wallet/walletPasskey");
const { default: ChatPaymentCard } = await import("./ChatPaymentCard.vue");

const CARD: ChatMessage = {
    id: 3,
    role: `assistant`,
    text: ``,
    paymentOffer: {
        requestId: `pay-1`,
        status: `pending`,
        offer: {
            url: `https://api.example.com/report`,
            payTo: `0xabc`,
            network: `eip155:8453`,
            asset: `0xusdc`,
            assetName: `USDC`,
            amountUsd: `0.10`,
            spentTodayUsd: `0.00`,
            dailyCapUsd: `5.00`,
        },
    },
};

// Each label and value the facts list holds, in reading order.
const factWords = (element: HTMLElement): string[] => [...element.querySelectorAll(`[data-card-facts] > *`)].map((part) => part.textContent?.trim() ?? ``);

let app: App | undefined;
const sent: CardAnswer[] = [];
const mount = (message: ChatMessage = CARD): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () =>
            h(ChatPaymentCard, {
                message,
                settling: false,
                reply: async (answer: CardAnswer) => {
                    sent.push(answer);
                },
            }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.provide(SANDBOX_SCOPE, { ...activeSandboxScope, id: ref(`sbx_1`) });
    app.provide(WALLET_APPROVAL_DOORS, doors);
    app.mount(element);
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    sent.length = 0;
    role.value = `owner`;
    approve.mockClear();
    status.mockClear();
    wallet.value = undefined;
    passkeys = undefined;
});

const buttons = (element: HTMLElement): string[] => [...element.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``);

it(`offers the owner Pay and Skip`, () => {
    const element = mount();
    expect(buttons(element)).toEqual([`Skip: free`, `Pay $0.10`]);
});

it(`offers a maintainer no answer, and says whose it is`, () => {
    role.value = `maintainer`;
    const element = mount();
    expect(buttons(element)).toEqual([]);
    expect(element.textContent).toContain(`Only this sandbox's owner can approve a payment: the wallet that pays is theirs.`);
});

// Paid, the card is history: the receipt on one line, and where the money went one press away.
it(`folds a paid payment to its receipt`, async () => {
    const offer = CARD.paymentOffer!;
    const element = mount({
        ...CARD,
        paymentOffer: { ...offer, status: `approved`, receipt: { outcome: `paid`, amountUsd: `0.10`, transaction: `0x4be1`, network: `base` } },
    });
    expect(buttons(element)).toEqual([`Details`]);
    expect(element.textContent).toContain(`Paid $0.10`);
    expect(element.querySelector(`[data-card-facts]`)).toBeNull();
    element.querySelector<HTMLButtonElement>(`[data-card-outcome-toggle]`)?.click();
    await nextTick();
    expect(factWords(element)).toEqual([`Endpoint`, `https://api.example.com/report`, `Pays to`, `0xabc`, `Spent today`, `$0.00 of $5.00`]);
});

// The card as a daemon from 2026-12-21 on draws it: with the host its approval binds to.
const HOSTED: ChatMessage = { ...CARD, paymentOffer: { ...CARD.paymentOffer!, offer: { ...CARD.paymentOffer!.offer, host: `api.example.com` } } };
const SUBJECT: WalletApprovalSubject = { kind: `payment`, network: `eip155:8453`, payTo: `0xabc`, amountUsd: `0.10`, host: `api.example.com` };

const walletOf = (requirePasskey: boolean, approvers: WalletApprover[] = []): WalletOwnerStatus => ({
    network: `eip155:8453`,
    address: `0x1111111111111111111111111111111111111111`,
    perPaymentMaxUsd: `1.00`,
    dailyCapUsd: `5.00`,
    unaskedMaxUsd: `0.05`,
    allowHosts: [],
    denyHosts: [],
    requirePasskey,
    spentTodayUsd: `0.00`,
    balanceUsd: `3.00`,
    approvers,
});

const press = (element: HTMLElement, words: string): void => [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(words))?.click();

describe(`the owner's Pay`, () => {
    it(`is an approval of exactly this payment on the platform, whose id goes with the yes`, async () => {
        wallet.value = walletOf(false);
        const element = mount(HOSTED);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        expect(approve.mock.calls).toEqual([[{ sandboxId: `sbx_1`, item: `pay-1`, subject: SUBJECT }]]);
        expect(sent).toEqual([{ kind: `payment_offer`, approve: true, approvalId: `appr_1` }]);
    });

    it(`carries the owner's passkey where the wallet asks one, over this payment's digest`, async () => {
        const authenticator = await fakeAuthenticator(location.hostname);
        const approver = await authenticator.approver(`Laptop`);
        passkeys = authenticator.credentials;
        wallet.value = walletOf(true, [approver]);
        const element = mount(HOSTED);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        const cosign = approve.mock.calls[0]?.[0].cosign;
        expect(cosign?.credentialId).toBe(approver.credentialId);
        expect(cosign && (await verifyPasskeyCosign(cosign, { sandbox: `sbx_1`, item: `pay-1`, digest: walletApprovalDigest(SUBJECT) }))).toEqual({ ok: true });
        expect(sent).toEqual([{ kind: `payment_offer`, approve: true, approvalId: `appr_1` }]);
    });

    // A passkey approval is made once per card: the platform answers CONFLICT for one already spent or lapsed, and the
    // next press asks under a fresh item that the passkey signs as well.
    it(`asks again under a fresh item after the platform says this card's passkey approval is spent`, async () => {
        const authenticator = await fakeAuthenticator(location.hostname);
        const approver = await authenticator.approver(`Laptop`);
        passkeys = authenticator.credentials;
        wallet.value = walletOf(true, [approver]);
        approve.mockRejectedValueOnce(new ORPCError(`CONFLICT`, { message: `this card was already approved once and that approval is spent or lapsed` }));
        const card: ChatMessage = { ...HOSTED, paymentOffer: { ...HOSTED.paymentOffer!, requestId: `pay-retry` } };
        const element = mount(card);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(element.querySelector(`[data-payment-refusal]`)).not.toBeNull());
        expect(element.querySelector(`[data-payment-refusal]`)?.textContent).toContain(`Press again to approve it anew.`);
        expect(sent).toEqual([]);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        const [first, second] = approve.mock.calls.map(([input]) => input);
        expect(first?.item).toBe(`pay-retry`);
        expect(second?.item).toMatch(/^pay-retry#\d+$/u);
        expect(second?.cosign?.challenge.item).toBe(second?.item);
        const verified = second?.cosign && (await verifyPasskeyCosign(second.cosign, { sandbox: `sbx_1`, item: second.item, digest: walletApprovalDigest(SUBJECT) }));
        expect(verified).toEqual({ ok: true });
        expect(sent).toEqual([{ kind: `payment_offer`, approve: true, approvalId: `appr_1` }]);
    });

    it(`leaves the card waiting, saying why, when the wallet asks a passkey and none is pinned`, async () => {
        wallet.value = walletOf(true);
        const element = mount(HOSTED);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(element.querySelector(`[data-payment-refusal]`)).not.toBeNull());

        expect(approve).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
        expect(element.querySelector(`[data-payment-refusal]`)?.textContent).toContain(`none is added yet`);
        expect(buttons(element)).toEqual([`Skip: free`, `Pay $0.10`]);
    });

    it(`leaves the card waiting when the platform refuses the approval`, async () => {
        wallet.value = walletOf(false);
        approve.mockRejectedValueOnce(new ORPCError(`FORBIDDEN`, { message: `this host is on the wallet's deny list` }));
        const element = mount(HOSTED);

        press(element, `Pay $0.10`);
        await waitFor(() => expect(element.querySelector(`[data-payment-refusal]`)).not.toBeNull());

        expect(sent).toEqual([]);
        expect(element.querySelector(`[data-payment-refusal]`)?.textContent).toContain(`The platform refused: this host is on the wallet's deny list`);
    });

    it(`is the bare yes for a daemon that names no host, as before, and asks the platform nothing`, async () => {
        const element = mount();

        press(element, `Pay $0.10`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        expect(status).not.toHaveBeenCalled();
        expect(sent).toEqual([{ kind: `payment_offer`, approve: true }]);
    });

    it(`never needs an approval to skip`, async () => {
        const element = mount(HOSTED);

        press(element, `Skip: free`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        expect(status).not.toHaveBeenCalled();
        expect(sent).toEqual([{ kind: `payment_offer`, approve: false }]);
    });
});

// The signature left and the endpoint never said: the chain decides, so the card neither claims the money moved nor
// that nothing was spent, and points at the wallet's history, which says what the chain decided.
it(`says an uncertain payment may have gone through, with the wallet's history one press away`, () => {
    const offer = CARD.paymentOffer!;
    const element = mount({ ...CARD, paymentOffer: { ...offer, status: `approved`, receipt: { outcome: `uncertain`, amountUsd: `0.10` } } });

    const said = element.querySelector(`[data-payment-uncertain]`);
    expect(said?.textContent).toContain(`May have gone through: the endpoint never confirmed it.`);
    expect(said?.querySelector(`a`)?.textContent).toBe(`Wallet history`);
    expect(element.textContent).not.toContain(`nothing was spent`);
});
