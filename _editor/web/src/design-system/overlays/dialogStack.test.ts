import "@intentic/testing/dom";
import { Modal } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

/* ONE ESCAPE, ONE DIALOG. PrimeVue hands the key to every open dialog at once, so a question asked over a form closed the form
   with it (2026-12-30). */

const draw = mounting();
const settle = async (): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await nextTick();
};
const escape = async (): Promise<void> => {
    document.dispatchEvent(new KeyboardEvent(`keydown`, { code: `Escape`, key: `Escape`, bubbles: true }));
    await settle();
};

it(`Escape closes the dialog on top, and the next one the dialog it stood over`, async () => {
    const form = ref(true);
    const question = ref(false);
    draw({
        setup: () => () => [
            h(Modal, { open: form.value, header: `Form`, "onUpdate:open": (up: boolean) => (form.value = up) }, () => `form`),
            h(Modal, { open: question.value, header: `Sure?`, "onUpdate:open": (up: boolean) => (question.value = up) }, () => `question`),
        ],
    }, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await settle();
    question.value = true;
    await settle();

    await escape();
    expect([form.value, question.value]).toEqual([true, false]);
    await escape();
    expect([form.value, question.value]).toEqual([false, false]);
});

it(`Escape closes nothing under a dialog that waits for a decision`, async () => {
    const form = ref(true);
    draw({
        setup: () => () => [
            h(Modal, { open: form.value, header: `Form`, "onUpdate:open": (up: boolean) => (form.value = up) }, () => `form`),
            h(Modal, { open: true, header: `Signing in`, dismissable: false }, () => `wait`),
        ],
    }, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await settle();

    await escape();
    expect(form.value).toBe(true);
});
