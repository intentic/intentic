import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { mounting } from "../../testing/mounting";
import PageRestart from "./PageRestart.vue";

const mount = mounting();

it(`starts the browser again now or not, and says why it cannot`, async () => {
    const answers: boolean[] = [];
    const restart = async (now: boolean): Promise<void> => {
        answers.push(now);
        if (now) {
            throw new Error(`A download is still on its way.`);
        }
    };
    const place = mount(PageRestart, { host: { restart } }, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    const press = (label: string): void => [...place.querySelectorAll(`button`)].find((one) => one.textContent?.includes(label))?.click();
    press(`Restart browser`);
    await waitFor(() => expect(place.querySelector(`[role=alert]`)?.textContent).toBe(`A download is still on its way.`));
    press(`Later`);
    await waitFor(() => expect(answers).toEqual([true, false]));
    await waitFor(() => expect(place.querySelector(`[role=alert]`)).toBeNull());
});
