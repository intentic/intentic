import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { mounting } from "../../testing/mounting";
import PageHiding from "./PageHiding.vue";

const mount = mounting();
const row = (picking: number) => {
    const asked: unknown[] = [];
    const place = mount(
        PageHiding,
        { tab: 3, picking, act: (act: unknown) => void asked.push(act) },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    return { asked, place, buttons: [...place.querySelectorAll(`button`)] };
};

it(`says to point at something, and ends`, () => {
    const { asked, place, buttons } = row(0);
    expect(place.textContent).toContain(`Click what you want to hide`);
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(asked).toEqual([{ do: `hide`, id: 3, how: `done` }]);
});

it(`takes more with what went, or brings it back, once something went`, () => {
    const { asked, place, buttons } = row(2);
    expect(place.textContent).toContain(`2 hidden`);
    buttons.forEach((button) => button.click());
    expect(asked).toEqual([`wider`, `undo`, `done`].map((how) => ({ do: `hide`, id: 3, how })));
});
