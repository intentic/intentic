import "@intentic/testing/dom";
import { ref } from "vue";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { mounting } from "../../../../testing/mounting";

const presentedEmail = ref<string | undefined>();
jest.doMock("../../../../client/session/sandboxSession", () => ({ useSandboxSession: () => ({ presentedEmail }) }));
const { default: ChatCredentialCard } = await import("./ChatCredentialCard.vue");

const mount = mounting();
const offer = { subject: `DATABASE_URL`, kind: `secret`, lane: `shell`, approvers: [`Bob@corp.com`, `grace@acme.dev`], scope: `use` } as const;
const release = (answered: Partial<NonNullable<ChatMessage[`credentialOffer`]>> = {}): ChatMessage => ({
    id: 2,
    role: `assistant`,
    text: ``,
    credentialOffer: { requestId: `k1`, status: `pending`, offer: { ...offer, approvers: [...offer.approvers] }, ...answered },
});

// Declining is the approvers' too, or anyone with a session could stop someone else's turn.
it(`takes an answer from its named approvers alone, whatever case their address is in`, () => {
    const sent: CardAnswer[] = [];
    const presses = (email: string): HTMLButtonElement[] => {
        presentedEmail.value = email;
        return [...mount(ChatCredentialCard, { message: release(), settling: false, reply: async (answer: CardAnswer) => void sent.push(answer) }).querySelectorAll(`button`)];
    };
    expect(presses(`eve@corp.com`).map((button) => button.disabled)).toEqual([true, true]);
    const [skip, yes] = presses(`bob@corp.com`);
    skip!.click();
    yes!.click();
    expect(sent).toEqual([
        { kind: `credential_offer`, approve: false },
        { kind: `credential_offer`, approve: true },
    ]);
});

it(`names the approver who answered, unless it was the reader`, () => {
    presentedEmail.value = `bob@corp.com`;
    const answerer = (approvedBy: string): string | undefined =>
        mount(ChatCredentialCard, { message: release({ status: `approved`, receipt: { outcome: `released`, approvedBy } }), settling: false, reply: async () => {} })
            .querySelector(`[data-card-person]`)
            ?.textContent?.trim();
    expect(answerer(`grace@acme.dev`)).toContain(`grace@acme.dev`);
    expect(answerer(`bob@corp.com`)).toBeUndefined();
});
