// A day's ceiling per conversation on the wallet, beside the cap for payments made unasked and written the same way: an
// amount saves when the box is left, an empty box removes the ceiling, and a typo is said and not saved.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { guardrailsFake } from "../../../testing/guardrailsFake";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

const guardrails = guardrailsFake();

const { GUARDRAILS_MODEL } = await import("../../../models/sandbox/guardrails/useGuardrails");
const { default: GuardrailPaymentConversationCap } = await import("./GuardrailPaymentConversationCap.vue");

const mount = () => {
    const el = draw(GuardrailPaymentConversationCap, {}, { plugins: [(app) => app.use(PrimeVue)], provides: [provided(GUARDRAILS_MODEL, guardrails.model())] });
    const input = (): HTMLInputElement | null => el.querySelector(`[data-guardrails-conversation-cap] input`);
    const type = async (value: string): Promise<void> => {
        const box = input();
        if (box === null) {
            throw new Error(`no amount box`);
        }
        box.value = value;
        box.dispatchEvent(new Event(`input`));
        box.dispatchEvent(new Event(`change`));
        await nextTick();
    };
    return { el, input, type };
};

beforeEach(() => {
    guardrails.document.value = { posture: `comfort`, useCases: {}, items: {}, paymentCapUsd: `10` };
    guardrails.canSet.value = true;
    guardrails.served.value = true;
    guardrails.writes.length = 0;
});

it(`saves an amount, and removes the ceiling when the box is emptied`, async () => {
    const { input, type } = mount();
    expect(input()?.value).toBe(``);
    expect(input()?.placeholder).toBe(`No limit`);

    await type(`$2.50`);
    expect(guardrails.writes).toEqual([{ kind: `conversationCap`, paymentConversationCapUsd: `2.50` }]);
    expect(guardrails.document.value.paymentConversationCapUsd).toBe(`2.50`);

    await type(``);
    expect(guardrails.writes.at(-1)).toEqual({ kind: `conversationCap`, paymentConversationCapUsd: undefined });
    expect(guardrails.document.value.paymentConversationCapUsd).toBeUndefined();
});

it(`says a typo rather than saving it`, async () => {
    const { el, type } = mount();
    await type(`two dollars`);
    expect(guardrails.writes).toEqual([]);
    expect(el.textContent).toContain(`An amount in dollars, like 10 or 2.50.`);
});
