import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { mounting } from "../../testing/mounting";
import PageBusy from "./PageBusy.vue";

const mount = mounting();
const pressed = (rests: boolean): { readonly asked: unknown[]; readonly text: string | null } => {
    const asked: unknown[] = [];
    const place = mount(
        PageBusy,
        { busy: { tab: 7, rests }, name: `News`, act: (act: unknown) => void asked.push(act) },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    place.querySelectorAll(`button`).forEach((button) => button.click());
    return { asked, text: place.textContent };
};

it(`says which tab it is, and goes to it, puts it to sleep or says no more of it`, () => {
    const { asked, text } = pressed(true);
    expect(text).toContain(`News is slowing this computer down`);
    expect(asked).toEqual([
        { do: `select`, id: 7 },
        { do: `busy`, id: 7, rests: true },
        { do: `busy`, id: 7, rests: false },
    ]);
});

it(`puts none to sleep that would lose something by it`, () => {
    expect(pressed(false).asked).toEqual([
        { do: `select`, id: 7 },
        { do: `busy`, id: 7, rests: false },
    ]);
});
