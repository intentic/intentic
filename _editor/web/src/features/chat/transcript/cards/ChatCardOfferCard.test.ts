// Needs jsdom: a card purchase the agent asks for. The merchant's host is shown whole with the page and the card's limit;
// the owner's Approve is an approval of exactly this purchase on the platform first (features/wallet/walletApproval.ts,
// subject `card`), with their passkey where the cards ask one, against a fake platform and a fake authenticator here, and
// its id goes with the yes; whatever stops it leaves the card waiting, saying why. Once answered, the card says whether
// the card was made.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WalletApproval, WalletApprover, WalletCardsOwner } from "@intentic/api-contract";
import { type PasskeyCosign, verifyPasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { walletApprovalDigest, type WalletApprovalSubject } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { IconStub } from "@intentic/ui/testing";
import { ORPCError } from "@orpc/client";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { activeSandboxScope, SANDBOX_SCOPE } from "../../../../client/sandbox/scope/useSandboxScope";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { CARD_APPROVER } from "../../../wallet/cards/cardApprover";
import { WALLET_APPROVAL_DOORS, type WalletApprovalDoors } from "../../../wallet/walletApproval";
import { type Credentials, cosignWithPasskey } from "../../../wallet/walletPasskey";
import { fakeAuthenticator } from "../../../wallet/walletPasskey.testing";
import ChatCardOfferCard from "./ChatCardOfferCard.vue";

// Who is looking: the sandbox's tier as the card asks it (CARD_APPROVER).
const role = ref<MemberTier>(`owner`);

// The platform's cards and this browser's passkeys, as the card reaches them (WALLET_APPROVAL_DOORS).
const policy = ref<Pick<WalletCardsOwner, `requirePasskey` | `approvers`>>({ requirePasskey: false, approvers: [] });
const approve = jest.fn(
    async (_input: { sandboxId: string; item: string; subject: WalletApprovalSubject; cosign?: PasskeyCosign }): Promise<WalletApproval> => ({
        approvalId: `appr_card`,
        expiresAt: `2026-12-21T12:10:00.000Z`,
        method: `session`,
    }),
);
const status = jest.fn(async (_network: string) => {
    throw new Error(`a card purchase never reads a network's wallet`);
});
const cards = jest.fn(async () => policy.value);
let passkeys: Credentials | undefined;
const doors: WalletApprovalDoors = {
    status,
    cards,
    approve,
    cosign: (challenge, approvers, rpId) => cosignWithPasskey(challenge, approvers, rpId, passkeys),
    rpId: () => location.hostname,
};

const CARD: ChatMessage = {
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
            why: `To buy the replacement charger the ticket asks for.`,
        },
    },
};
const SUBJECT: WalletApprovalSubject = {
    kind: `card`,
    rail: `issuing`,
    merchantHost: `checkout.shop.example.com`,
    amountMinor: 2340,
    currency: `eur`,
};

// Each label and value the facts list holds, in reading order.
const factWords = (element: HTMLElement): string[] =>
    [...element.querySelectorAll(`[data-card-facts] > *`)].map((part) => part.textContent?.trim() ?? ``);

let app: App | undefined;
const sent: CardAnswer[] = [];
const mount = (message: ChatMessage = CARD): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () =>
            h(ChatCardOfferCard, {
                message,
                settling: false,
                reply: async (answer: CardAnswer) => {
                    sent.push(answer);
                },
            }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(SANDBOX_SCOPE, { ...activeSandboxScope, id: ref(`sbx_1`) });
    app.provide(WALLET_APPROVAL_DOORS, doors);
    app.provide(
        CARD_APPROVER,
        computed(() => role.value === `owner`),
    );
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
    cards.mockClear();
    policy.value = { requirePasskey: false, approvers: [] };
    passkeys = undefined;
});

const buttons = (element: HTMLElement): string[] => [...element.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``);
const press = (element: HTMLElement, words: string): void =>
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(words))?.click();
const withOffer = (change: Partial<NonNullable<ChatMessage[`cardOffer`]>>): ChatMessage => ({
    ...CARD,
    cardOffer: { ...CARD.cardOffer!, ...change },
});

describe(`a card purchase waiting on the owner`, () => {
    it(`shows the merchant's host whole, the page, the card's limit and the rail, under the agent's case`, () => {
        const element = mount();

        expect(element.textContent).toContain(`Pay 23.40 EUR by card?`);
        expect(element.querySelector(`[data-agent-case]`)?.textContent).toContain(`To buy the replacement charger the ticket asks for.`);
        expect(factWords(element)).toEqual([
            `Merchant`,
            `checkout.shop.example.com`,
            `Page`,
            `https://checkout.shop.example.com/cart/7f2c?step=pay`,
            `Card limit`,
            `24.57 EUR, buffer included`,
            `Card`,
            `Virtual card for this purchase`,
        ]);
        expect(element.querySelector(`[data-card-link-asks]`)).toBeNull();
        expect(buttons(element)).toEqual([`Don't buy`, `Approve 23.40 EUR`]);
    });

    it(`says Link asks again in its own app, for a card from the owner's Link wallet`, () => {
        const element = mount(withOffer({ offer: { ...CARD.cardOffer!.offer, rail: `link` } }));

        expect(factWords(element)).toContain(`From your Link wallet`);
        expect(element.querySelector(`[data-card-link-asks]`)?.textContent?.trim()).toBe(`Link asks you again in its app before the card works.`);
    });

    it(`offers a maintainer no answer, and says whose it is`, () => {
        role.value = `maintainer`;
        const element = mount();

        expect(buttons(element)).toEqual([]);
        expect(element.textContent).toContain(`Only this sandbox's owner can approve a card purchase`);
    });
});

describe(`the owner's Approve`, () => {
    it(`is an approval of exactly this purchase on the platform, read against the cards, whose id goes with the yes`, async () => {
        const element = mount();

        press(element, `Approve 23.40 EUR`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        expect(cards).toHaveBeenCalledTimes(1);
        expect(status).not.toHaveBeenCalled();
        expect(approve.mock.calls).toEqual([[{ sandboxId: `sbx_1`, item: `card-1`, subject: SUBJECT }]]);
        expect(sent).toEqual([{ kind: `card_offer`, approve: true, approvalId: `appr_card` }]);
    });

    it(`carries the owner's passkey where the cards ask one, over this purchase's digest`, async () => {
        const authenticator = await fakeAuthenticator(location.hostname);
        const approver: WalletApprover = await authenticator.approver(`Laptop`);
        passkeys = authenticator.credentials;
        policy.value = { requirePasskey: true, approvers: [approver] };
        const element = mount(withOffer({ requestId: `card-passkey` }));

        press(element, `Approve 23.40 EUR`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        const cosign = approve.mock.calls[0]?.[0].cosign;
        expect(cosign?.credentialId).toBe(approver.credentialId);
        const verified =
            cosign && (await verifyPasskeyCosign(cosign, { sandbox: `sbx_1`, item: `card-passkey`, digest: walletApprovalDigest(SUBJECT) }));
        expect(verified).toEqual({ ok: true });
        expect(sent).toEqual([{ kind: `card_offer`, approve: true, approvalId: `appr_card` }]);
    });

    it(`leaves the card waiting, saying why, when the platform refuses the approval`, async () => {
        approve.mockRejectedValueOnce(new ORPCError(`FORBIDDEN`, { message: `cards are not set up for this account` }));
        const element = mount();

        press(element, `Approve 23.40 EUR`);
        await waitFor(() => expect(element.querySelector(`[data-card-refusal]`)).not.toBeNull());

        expect(sent).toEqual([]);
        expect(element.querySelector(`[data-card-refusal]`)?.textContent).toContain(`The platform refused: cards are not set up for this account`);
        expect(buttons(element)).toEqual([`Don't buy`, `Approve 23.40 EUR`]);
    });

    it(`leaves the card waiting when the cards ask a passkey and none is pinned`, async () => {
        policy.value = { requirePasskey: true, approvers: [] };
        const element = mount();

        press(element, `Approve 23.40 EUR`);
        await waitFor(() => expect(element.querySelector(`[data-card-refusal]`)).not.toBeNull());

        expect(approve).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
        expect(element.querySelector(`[data-card-refusal]`)?.textContent).toContain(`none is added yet`);
    });

    it(`never needs an approval to skip`, async () => {
        const element = mount();

        press(element, `Don't buy`);
        await waitFor(() => expect(sent).not.toHaveLength(0));

        expect(cards).not.toHaveBeenCalled();
        expect(approve).not.toHaveBeenCalled();
        expect(sent).toEqual([{ kind: `card_offer`, approve: false }]);
    });
});

describe(`a card purchase answered`, () => {
    it(`folds to the card made, by its last four digits, with the ask one press away`, async () => {
        const element = mount(withOffer({ status: `approved`, receipt: { outcome: `issued`, last4: `4242` } }));

        expect(buttons(element)).toEqual([`Details`]);
        expect(element.querySelector(`[data-card-issued]`)?.textContent?.trim()).toBe(`Card •••• 4242 made`);
        expect(element.textContent).toContain(`Approved`);
        expect(element.querySelector(`[data-card-facts]`)).toBeNull();
        element.querySelector<HTMLButtonElement>(`[data-card-outcome-toggle]`)?.click();
        await nextTick();
        expect(factWords(element)).toContain(`checkout.shop.example.com`);
    });

    it(`says no card was made, and why, where the rail refused`, () => {
        const element = mount(withOffer({ status: `approved`, receipt: { outcome: `failed`, reason: `the cardholder is not active yet` } }));

        expect(element.querySelector(`[data-card-failed]`)?.textContent?.trim()).toBe(`No card made: the cardholder is not active yet`);
        expect(element.textContent).toContain(`No card`);
        expect(element.textContent).not.toContain(`Approved`);
    });

    it(`says skipped for a purchase the owner skipped, with what was asked one press away and no answer left`, () => {
        const element = mount(withOffer({ status: `skipped` }));

        expect(element.textContent).toContain(`Skipped`);
        expect(buttons(element)).toEqual([`Details`]);
    });
});
