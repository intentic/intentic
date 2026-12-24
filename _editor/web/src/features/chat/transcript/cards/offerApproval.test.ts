import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WalletApproval } from "@intentic/api-contract";
import type { WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { ORPCError } from "@orpc/client";
import { type Component, computed, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { CARD_APPROVER } from "../../../wallet/cards/cardApprover";
import { WALLET_APPROVAL_DOORS, type WalletApprovalDoors } from "../../../wallet/walletApproval";
import ChatCardOfferCard from "./ChatCardOfferCard.vue";
import ChatPaymentCard from "./ChatPaymentCard.vue";

// A payment and a card purchase the agent asks for: the owner's yes is an approval of exactly that on the platform, whose
// id goes with it, and whatever stops the approval leaves the card waiting. The ceremony itself, passkeys and the retry of
// a spent approval included, is walletApproval.test's.

const owner = ref(true);

const approve = jest.fn(
    async (_input: { sandboxId: string; item: string; subject: WalletApprovalSubject }): Promise<WalletApproval> => ({
        approvalId: `appr_1`,
        expiresAt: `2026-12-21T12:10:00.000Z`,
        method: `session`,
    }),
);
const doors: WalletApprovalDoors = {
    status: async (network) => ({
        network,
        address: `0x1`,
        perPaymentMaxUsd: `5`,
        dailyCapUsd: `20`,
        unaskedMaxUsd: `1`,
        allowHosts: [],
        denyHosts: [],
        requirePasskey: false,
        spentTodayUsd: `0`,
        approvers: [],
    }),
    cards: async () => ({ requirePasskey: false, approvers: [] }),
    approve,
    cosign: async () => {
        throw new Error(`this wallet asks no passkey`);
    },
    rpId: () => `localhost`,
};

const PAYMENT: ChatMessage = {
    id: 3,
    role: `assistant`,
    text: ``,
    paymentOffer: {
        requestId: `pay-1`,
        status: `pending`,
        offer: {
            url: `https://api.example.com/report`,
            host: `api.example.com`,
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
const PURCHASE: ChatMessage = {
    id: 4,
    role: `assistant`,
    text: ``,
    cardOffer: {
        requestId: `card-1`,
        status: `pending`,
        offer: {
            merchantUrl: `https://checkout.shop.example.com/cart/7f2c?step=pay`,
            merchantHost: `checkout.shop.example.com`,
            rail: `issuing`,
            amount: `23.40`,
            amountMinor: 2340,
            currency: `eur`,
            limit: `24.57`,
        },
    },
};

const mount = mounting();
const draw = (card: Component, message: ChatMessage) => {
    activeSandboxId.value = `sbx_1`;
    const sent: CardAnswer[] = [];
    const reply = async (answer: CardAnswer): Promise<void> => void sent.push(answer);
    const element = mount(
        card,
        { message, settling: false, reply },
        {
            provides: [provided(WALLET_APPROVAL_DOORS, doors), provided(CARD_APPROVER, computed(() => owner.value))],
            plugins: [(app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }))],
        },
    );
    const labels = (): string[] => [...element.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``);
    const press = (label: string): void => [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!.click();
    return { element, sent, labels, press };
};

afterEach(() => {
    owner.value = true;
    approve.mockClear();
});

const CARDS = [
    [`payment`, ChatPaymentCard, PAYMENT, `Pay $0.10`, `Skip: free`, `payment_offer`, { item: `pay-1`, subject: { kind: `payment`, network: `eip155:8453`, payTo: `0xabc`, amountUsd: `0.10`, host: `api.example.com` } }],
    [
        `card purchase`,
        ChatCardOfferCard,
        PURCHASE,
        `Approve 23.40 EUR`,
        `Don't buy`,
        `card_offer`,
        { item: `card-1`, subject: { kind: `card`, rail: `issuing`, merchantHost: `checkout.shop.example.com`, amountMinor: 2340, currency: `eur` } },
    ],
] as const;

describe.each(CARDS)(`a %s`, (_name, card, message, yes, no, kind, asked) => {
    it(`shows whom it pays whole, and sends the yes with the approval of exactly what it showed`, async () => {
        const { element, sent, press } = draw(card, message);
        // A cut host is how a lookalike gets paid.
        expect(element.textContent).toContain(`paymentOffer` in message ? `https://api.example.com/report` : `checkout.shop.example.com`);
        press(yes);
        await waitFor(() => expect(sent).toEqual([{ kind, approve: true, approvalId: `appr_1` }]));
        expect(approve.mock.calls).toEqual([[{ sandboxId: `sbx_1`, ...asked }]]);
    });

    it(`stays waiting, saying why, when the platform refuses the approval`, async () => {
        approve.mockRejectedValueOnce(new ORPCError(`FORBIDDEN`, { message: `this host is on the wallet's deny list` }));
        const { element, sent, labels, press } = draw(card, message);
        press(yes);
        await waitFor(() => expect(element.textContent).toContain(`The platform refused: this host is on the wallet's deny list`));
        expect(sent).toEqual([]);
        expect(labels()).toEqual([no, yes]);
    });

    it(`needs no approval to be skipped`, () => {
        const { sent, press } = draw(card, message);
        press(no);
        expect(sent).toEqual([{ kind, approve: false }]);
        expect(approve).not.toHaveBeenCalled();
    });

    // The sandbox takes the answer from the owner alone, so anyone else pressed a button that could only be refused.
    it(`offers a maintainer no answer, and says whose it is`, () => {
        owner.value = false;
        const { element, labels } = draw(card, message);
        expect(labels()).toEqual([]);
        expect(element.textContent).toContain(`Only this sandbox's owner`);
    });
});

it(`takes the bare yes for a payment from a daemon that names no host, asking the platform nothing`, () => {
    const { host: _none, ...offer } = PAYMENT.paymentOffer!.offer;
    const { sent, press } = draw(ChatPaymentCard, { ...PAYMENT, paymentOffer: { ...PAYMENT.paymentOffer!, offer } });
    press(`Pay $0.10`);
    expect(sent).toEqual([{ kind: `payment_offer`, approve: true }]);
    expect(approve).not.toHaveBeenCalled();
});

// The signature left and the endpoint never said: the chain decides, so the card claims neither that money moved nor that
// none did. A card the rail refused buys nothing, whatever was approved.
it(`never reads an unsettled answer as settled`, () => {
    const uncertain = draw(ChatPaymentCard, { ...PAYMENT, paymentOffer: { ...PAYMENT.paymentOffer!, status: `approved`, receipt: { outcome: `uncertain`, amountUsd: `0.10` } } });
    expect(uncertain.element.textContent).toContain(`May have gone through`);
    const failed = draw(ChatCardOfferCard, { ...PURCHASE, cardOffer: { ...PURCHASE.cardOffer!, status: `approved`, receipt: { outcome: `failed`, reason: `the cardholder is not active yet` } } });
    expect(failed.element.textContent).toContain(`No card made: the cardholder is not active yet`);
    expect(failed.element.textContent).not.toContain(`Approved`);
});
