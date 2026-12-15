// The one choice over every guardrail, a row like every other setting on the page: a press on the other posture saves it
// and its line becomes the row's description, the line under it counts what answers otherwise, and a reader who may not
// change the guardrails reads which posture it is without a control to flip it.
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
    app.directive(`tooltip`, {});
    app.mount(el);
    const row = (): HTMLElement => {
        const found = el.querySelector<HTMLElement>(`[data-guardrails-posture]`);
        if (found === null) {
            throw new Error(`no posture row`);
        }
        return found;
    };
    const pill = (word: string): HTMLButtonElement => {
        const found = [...row().querySelectorAll<HTMLButtonElement>(`[role="tab"]`)].find((tab) => tab.textContent?.trim() === word);
        if (found === undefined) {
            throw new Error(`no ${word} pill`);
        }
        return found;
    };
    const done = (): void => {
        app.unmount();
        el.remove();
    };
    return { el, row, pill, done };
};

beforeEach(() => {
    guardrails.document.value = { posture: `comfort`, useCases: {}, items: {}, paymentCapUsd: `10` };
    guardrails.canSet.value = true;
    guardrails.writes.length = 0;
});

it(`saves Secure when it is pressed and says what it means, without summarising answers that simply follow it`, async () => {
    const { el, row, pill, done } = mount();
    expect(pill(`Comfort`).getAttribute(`aria-selected`)).toBe(`true`);
    expect(row().textContent).toContain(`Work continues; only a few risky steps queue for your yes.`);
    expect(el.querySelector(`[data-guardrails-differ]`)).toBeNull();

    pill(`Secure`).click();
    await nextTick();

    expect(guardrails.writes).toEqual([{ kind: `posture`, posture: `secure` }]);
    expect(pill(`Secure`).getAttribute(`aria-selected`)).toBe(`true`);
    expect(row().textContent).toContain(`Agents ask you before each step listed below.`);
    expect(el.querySelector(`[data-guardrails-differ]`)).toBeNull();
    done();
});

it(`counts the use cases set apart from the posture`, () => {
    guardrails.document.value = { posture: `comfort`, useCases: { "sandbox.installs": `ask`, payments: `never` }, items: {}, paymentCapUsd: `10` };
    const { el, done } = mount();
    expect(el.querySelector(`[data-guardrails-differ]`)?.textContent).toContain(`2 of 16 answers below differ from Comfort.`);
    done();
});

it(`writes nothing for a press on the posture already chosen, and gives a reader who may not change it no control`, async () => {
    const { pill, done } = mount();
    pill(`Comfort`).click();
    await nextTick();
    expect(guardrails.writes).toEqual([]);
    done();

    guardrails.canSet.value = false;
    const reader = mount();
    expect(reader.row().querySelector(`[role="tab"]`)).toBeNull();
    expect(reader.row().textContent).toContain(`Comfort`);
    reader.done();
});
