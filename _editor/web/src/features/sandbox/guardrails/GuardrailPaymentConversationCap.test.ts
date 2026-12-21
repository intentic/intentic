// A day's ceiling per conversation on the wallet, beside the cap for payments made unasked and written the same way: an
// amount saves when the box is left, an empty box removes the ceiling, a typo is said and not saved, a reader who may
// not change the guardrails reads it, and a daemon older than its route draws no row at all.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { guardrailsFake } from "../../../testing/guardrailsFake";

const guardrails = guardrailsFake();

const { GUARDRAILS_MODEL } = await import("../../../models/sandbox/guardrails/useGuardrails");
const { default: GuardrailPaymentConversationCap } = await import("./GuardrailPaymentConversationCap.vue");

const mount = () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(GuardrailPaymentConversationCap) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(GUARDRAILS_MODEL, guardrails.model());
    app.mount(el);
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
    return {
        el,
        input,
        type,
        done: (): void => {
            app.unmount();
            el.remove();
        },
    };
};

beforeEach(() => {
    guardrails.document.value = { posture: `comfort`, useCases: {}, items: {}, paymentCapUsd: `10` };
    guardrails.canSet.value = true;
    guardrails.served.value = true;
    guardrails.writes.length = 0;
});

it(`saves an amount, and removes the ceiling when the box is emptied`, async () => {
    const { input, type, done } = mount();
    expect(input()?.value).toBe(``);
    expect(input()?.placeholder).toBe(`No limit`);

    await type(`$2.50`);
    expect(guardrails.writes).toEqual([{ kind: `conversationCap`, paymentConversationCapUsd: `2.50` }]);
    expect(guardrails.document.value.paymentConversationCapUsd).toBe(`2.50`);

    await type(``);
    expect(guardrails.writes.at(-1)).toEqual({ kind: `conversationCap`, paymentConversationCapUsd: undefined });
    expect(guardrails.document.value.paymentConversationCapUsd).toBeUndefined();
    done();
});

it(`says a typo rather than saving it`, async () => {
    const { el, type, done } = mount();
    await type(`two dollars`);
    expect(guardrails.writes).toEqual([]);
    expect(el.textContent).toContain(`An amount in dollars, like 10 or 2.50.`);
    done();
});

it(`shows a reader who may not change it the amount alone, and draws nothing for a daemon without the route`, async () => {
    guardrails.document.value = { ...guardrails.document.value, paymentConversationCapUsd: `3` };
    guardrails.canSet.value = false;
    const reader = mount();
    expect(reader.input()).toBeNull();
    expect(reader.el.querySelector(`[data-guardrails-conversation-cap]`)?.textContent).toContain(`$3`);
    reader.done();

    guardrails.served.value = false;
    const older = mount();
    expect(older.el.querySelector(`[data-guardrails-conversation-cap]`)).toBeNull();
    older.done();
});
