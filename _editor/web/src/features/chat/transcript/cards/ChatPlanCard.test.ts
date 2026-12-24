import "@intentic/testing/dom";
import { type Need, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import { computed, ref, shallowRef } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { mounting } from "../../../../testing/mounting";

const open = ref<readonly Need[]>([]);
jest.doMock("../../../../models/conversations/panel/useChat-view", () => ({ usePaneView: () => ({ conversation: shallowRef({ conversationId: `conv-plan`, scope: ref(undefined) }) }) }));
jest.doMock("../../../../models/needs/useNeeds", () => ({ useNeeds: () => ({ openFor: () => computed(() => open.value) }) }));
const { default: ChatPlanCard } = await import("./ChatPlanCard.vue");

const mount = mounting();
const plan = (status: `pending` | `approved`): HTMLElement => {
    const message: ChatMessage = { id: 2, role: `assistant`, text: ``, plan: { requestId: `p1`, status, text: `# Add Stripe checkout\n\n1. Create the session route.` } };
    return mount(ChatPlanCard, { message, settling: false, reply: async () => {} });
};

// Its two answers are the dock's over the composer, where they carry the box's notes; what people still owe it is said
// beside it, so both are answered in one sitting.
it(`names what a pending plan still waits on people for, draws no answers of its own, and drops both once answered`, () => {
    open.value = [NeedSchema.parse({ id: `n1`, conversationId: `conv-plan`, subject: { kind: `secret`, name: `STRIPE_SECRET_KEY` }, title: `The STRIPE_SECRET_KEY secret`, status: `open`, createdAt: 1, updatedAt: 1 })];
    const pending = plan(`pending`);
    expect(pending.textContent).toContain(`Create the session route.`);
    expect(pending.textContent).toContain(`The STRIPE_SECRET_KEY secret`);
    expect(pending.querySelectorAll(`button`)).toHaveLength(0);
    expect(plan(`approved`).textContent).not.toContain(`The STRIPE_SECRET_KEY secret`);
});
