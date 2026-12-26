// A PHONE'S BACK CLOSES THE PANEL IT LOOKS AT, as it closes a sheet: a site's facts and a bookmark's form over the phone's
// browser hung from their buttons as at a desk, and back left the page under them (2026-12-26).
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { defineComponent, h, ref } from "vue";
import { mounting } from "../../testing/mounting";

// The device is read as the kit loads.
const real = window.matchMedia.bind(window);
const phone = Object.assign(real(`(max-width: 767.98px)`), {});
Object.defineProperty(phone, `matches`, { value: true });
Object.defineProperty(globalThis, `matchMedia`, { configurable: true, value: (query: string) => (query.includes(`767.98px`) ? phone : real(query)) });
const { AnchoredOverlay } = await import("@intentic/ui");

const mount = mounting();

it(`closes on back, and spends its entry when it closes any other way`, async () => {
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(8, 8, 100, 40));
    const open = ref(false);
    const anchor = ref<HTMLElement>();
    mount(
        defineComponent({
            setup: () => () => [
                h(`button`, { ref: anchor }, `Site information`),
                h(AnchoredOverlay, { anchor: anchor.value, modelValue: open.value, "onUpdate:modelValue": (up: boolean) => void (open.value = up) }, () => h(`p`, `Connection is secure`)),
            ],
        }),
    );
    history.replaceState({ position: 4 }, ``);
    const panel = (): Element | null => document.querySelector(`.ui-anchored`);

    open.value = true;
    await waitFor(() => expect(panel()).not.toBeNull());
    history.back();
    await waitFor(() => expect(panel()).toBeNull());
    expect(history.state).toEqual({ position: 4 });

    open.value = true;
    await waitFor(() => expect(panel()).not.toBeNull());
    document.body.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    await waitFor(() => expect(history.state).toEqual({ position: 4 }));
    expect(panel()).toBeNull();
});
