// A PHONE'S BACK CLOSES A POPOVER an extension opens (a branch list, a pipeline's stage, a share link): it left the page
// under it, or did nothing one could see (2026-12-26).
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

// The device is read as the kit loads.
const real = window.matchMedia.bind(window);
const phone = Object.assign(real(`(max-width: 767.98px)`), {});
Object.defineProperty(phone, `matches`, { value: true });
Object.defineProperty(globalThis, `matchMedia`, { configurable: true, value: (query: string) => (query.includes(`767.98px`) ? phone : real(query)) });
const { Popover } = await import("@intentic/extension-ui");

const mount = mounting();

it(`closes on back, and spends its entry when its own button closes it`, async () => {
    const panel = ref<InstanceType<typeof Popover>>();
    const el = mount(
        defineComponent({
            setup: () => () => [h(`button`, { onClick: (event: Event) => panel.value?.toggle(event) }, `Share`), h(Popover, { ref: panel }, () => h(`p`, `Anyone with the link`))],
        }),
        {},
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    await nextTick();
    history.replaceState({ position: 4 }, ``);
    const shown = (): boolean => document.body.textContent.includes(`Anyone with the link`);
    const press = (): void => el.querySelector(`button`)?.click();

    press();
    await waitFor(() => expect(shown()).toBe(true));
    await waitFor(() => expect(history.state).not.toEqual({ position: 4 }));
    history.back();
    await waitFor(() => expect(shown()).toBe(false));
    expect(history.state).toEqual({ position: 4 });

    press();
    await waitFor(() => expect(history.state).not.toEqual({ position: 4 }));
    press();
    await waitFor(() => expect(shown()).toBe(false));
    await waitFor(() => expect(history.state).toEqual({ position: 4 }));
});
