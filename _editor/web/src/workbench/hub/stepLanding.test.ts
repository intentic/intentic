// Pins that an address naming a step by its anchor lands on it however late its card is drawn, and once per arrival:
// the links that say "update ready" and "rebuild needed" are nothing but this landing.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { useStepLanding } from "./stepLanding";

const scrolled: Element[] = [];
const original = Element.prototype.scrollTo;
beforeEach(() => {
    // The pane that was scrolled; the test DOM lays nothing out, so only that a landing asked for one is measured here.
    Element.prototype.scrollTo = function scrollTo(this: Element): void {
        scrolled.push(this);
    };
});
afterEach(() => {
    Element.prototype.scrollTo = original;
    Reflect.deleteProperty(Element.prototype, `checkVisibility`);
    Reflect.deleteProperty(globalThis, `ResizeObserver`);
});

const drawn = ref(false);
const button = ref(true);
const mountAt = async (hash: string, routed = true): Promise<HTMLElement> => {
    scrolled.length = 0;
    drawn.value = false;
    button.value = true;
    const host = document.createElement(`div`);
    document.body.replaceChildren(host);
    const app = createApp(
        defineComponent({
            setup() {
                const step = ref<HTMLElement>();
                useStepLanding(`the-step`, step);
                return () =>
                    drawn.value
                        ? h(`div`, { ref: step, id: `the-step`, tabindex: -1 }, [
                              h(`button`, { type: `button` }, `Copy`),
                              button.value ? h(`button`, { type: `button`, class: `p-button` }, `Update now`) : null,
                          ])
                        : null;
            },
        }),
    );
    if (routed) {
        const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:pathMatch(.*)*`, component: defineComponent({ render: () => null }) }] });
        await router.push(`/settings${hash}`);
        app.use(router);
    }
    app.mount(host);
    return host;
};

it(`lands on the step's button once the card is drawn, however late`, async () => {
    const host = await mountAt(`#the-step`);
    expect(scrolled).toEqual([]);

    drawn.value = true;
    await waitFor(() => expect(document.activeElement?.textContent).toBe(`Update now`));
    expect(scrolled).toHaveLength(1);

    // Drawn again under the same address (its read came back changed) is not a second arrival.
    drawn.value = false;
    await nextTick();
    drawn.value = true;
    await nextTick();
    await nextTick();
    expect(scrolled).toHaveLength(1);
    host.remove();
});

// A page may hold what it has drawn behind its outline until every read answers, and a hidden button takes no focus.
it(`waits for a step that is drawn hidden to be shown`, async () => {
    let shown = false;
    let resized: () => void = () => undefined;
    Element.prototype.checkVisibility = () => shown;
    globalThis.ResizeObserver = class {
        constructor(changed: ResizeObserverCallback) {
            resized = () => changed([], this);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    };
    await mountAt(`#the-step`);
    drawn.value = true;
    await nextTick();
    await nextTick();
    expect(scrolled).toEqual([]);

    shown = true;
    resized();
    expect(document.activeElement?.textContent).toBe(`Update now`);
    expect(scrolled).toHaveLength(1);
});

it(`lands on the step itself where there is nothing to press`, async () => {
    await mountAt(`#the-step`);
    button.value = false;
    drawn.value = true;
    await waitFor(() => expect(document.activeElement?.id).toBe(`the-step`));
});

it(`moves nothing for another address, nor where there is no page around it`, async () => {
    for (const routed of [true, false]) {
        await mountAt(`#something-else`, routed);
        drawn.value = true;
        await nextTick();
        await nextTick();
        expect(scrolled).toEqual([]);
        expect(document.activeElement).toBe(document.body);
    }
});
