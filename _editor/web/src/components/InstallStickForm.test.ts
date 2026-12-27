import "@intentic/testing/dom";
import { mayLeave } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { mounting } from "../testing/mounting";
import type { StickOptions } from "./installStick";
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

it(`says nothing of the PC's own sandbox unless it is to have none`, async () => {
    const saved: StickOptions[] = [];
    const el = draw(
        InstallStickForm,
        { saving: false, note: ``, ownOffered: true, onSave: (options: StickOptions) => void saved.push(options) },
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    const save = (): boolean | undefined => el.querySelector(`form`)?.dispatchEvent(new Event(`submit`));
    save();
    [...el.querySelectorAll(`label`)]
        .find((one) => one.textContent?.includes(`Without a sandbox of its own`))
        ?.querySelector(`input`)
        ?.click();
    await nextTick();
    save();
    expect(saved.map(({ extras }) => extras)).toEqual([{}, { ownSandbox: false }]);
});
