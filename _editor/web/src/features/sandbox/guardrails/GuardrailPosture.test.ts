// The one switch over every guardrail: a press on the other posture saves it, the line under it counts what answers
// otherwise, and a reader who may not change the guardrails reads which posture it is without being able to flip it.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { guardrailsFake } from "../../../testing/guardrailsFake";

const guardrails = guardrailsFake();
jest.mock(`../../../models/sandbox/guardrails/useGuardrails`, () => ({ useGuardrails: () => guardrails.model() }));

const { default: GuardrailPosture } = await import("./GuardrailPosture.vue");

const mount = () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(GuardrailPosture) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.mount(el);
    const radio = (posture: string): HTMLButtonElement => {
        const found = el.querySelector<HTMLButtonElement>(`[role="radio"][data-posture="${posture}"]`);
        if (found === null) {
            throw new Error(`no ${posture} choice`);
        }
        return found;
    };
    const done = (): void => {
        app.unmount();
        el.remove();
    };
    return { el, radio, done };
};

beforeEach(() => {
    guardrails.document.value = { posture: `comfort`, useCases: {}, items: {}, paymentCapUsd: `10` };
    guardrails.canSet.value = true;
    guardrails.writes.length = 0;
});

it(`saves Secure when it is pressed, and says every answer matches it`, async () => {
    const { el, radio, done } = mount();
    expect(radio(`comfort`).getAttribute(`aria-checked`)).toBe(`true`);
    expect(el.querySelector(`[data-guardrails-differ]`)?.textContent).toContain(`Every answer below matches Comfort.`);

    radio(`secure`).click();
    await nextTick();

    expect(guardrails.writes).toEqual([{ kind: `posture`, posture: `secure` }]);
    expect(radio(`secure`).getAttribute(`aria-checked`)).toBe(`true`);
    expect(el.querySelector(`[data-guardrails-differ]`)?.textContent).toContain(`Every answer below matches Secure.`);
    done();
});

it(`counts the use cases set apart from the posture`, () => {
    guardrails.document.value = { posture: `comfort`, useCases: { "sandbox.installs": `ask`, payments: `never` }, items: {}, paymentCapUsd: `10` };
    const { el, done } = mount();
    expect(el.querySelector(`[data-guardrails-differ]`)?.textContent).toContain(`2 of 16 answers below differ from Comfort.`);
    done();
});

it(`writes nothing for a press on the posture already chosen, or from a reader who may not change it`, async () => {
    const { radio, done } = mount();
    radio(`comfort`).click();
    await nextTick();
    expect(guardrails.writes).toEqual([]);
    done();

    guardrails.canSet.value = false;
    const reader = mount();
    expect(reader.radio(`secure`).disabled).toBe(true);
    reader.radio(`secure`).click();
    await nextTick();
    expect(guardrails.writes).toEqual([]);
    reader.done();
});

it(`says where a queued step waits while something queues, and not where nothing does`, () => {
    const comfort = mount();
    expect(comfort.el.querySelector(`[data-guardrails-queued]`)?.textContent?.trim()).toBe(
        `A step set to Queue waits for your yes in the chat that queued it and on its agent's card on the board, for as long as it takes.`,
    );
    comfort.done();

    // Secure queues only acting as you: set to Ask, nothing queues.
    guardrails.document.value = { posture: `secure`, useCases: { "outward.actions": `ask` }, items: {}, paymentCapUsd: `10` };
    const secure = mount();
    expect(secure.el.querySelector(`[data-guardrails-queued]`)).toBeNull();
    secure.done();
});
