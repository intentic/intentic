import "@intentic/testing/dom";
import { mayLeave } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { mounting } from "../testing/mounting";
import InstallStickForm from "./InstallStickForm.vue";

// The network a stick is told of is typed once and kept nowhere, its password being a secret: left with one typed, the
// form asks, whether or not the password was reached. Once it is in the file there is nothing left to lose.

const draw = mounting();

it(`asks before a typed network is left, and not once it went into the file`, async () => {
    const el = draw(InstallStickForm, { saving: false, note: `` }, { plugins: [(app) => app.use(PrimeVue)] });
    expect(mayLeave()).toBe(true);
    const name = el.querySelector<HTMLInputElement>(`input[autocomplete="off"]`)!;
    name.value = `office`;
    name.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(mayLeave()).not.toBe(true);
    el.querySelector(`form`)!.dispatchEvent(new Event(`submit`));
    await nextTick();
    expect(mayLeave()).toBe(true);
});
