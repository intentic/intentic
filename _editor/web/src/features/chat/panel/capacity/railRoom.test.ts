import "@intentic/testing/dom";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { slidBy, useRailRoom } from "./railRoom";

// Pins how a pane's column makes room for the rail: from where its text stood, its width held, and with no transform over
// it, which would take every ground in it that is pinned to the window (skins/sunset.css, silver.css) off the window.

describe(`the column making room for the rail`, () => {
    const slides: { readonly el: Element; readonly keyframes: Keyframe[] }[] = [];
    let left = 300;

    beforeEach(() => {
        slides.length = 0;
        left = 300;
        Object.defineProperty(Element.prototype, `animate`, {
            configurable: true,
            value(this: Element, keyframes: Keyframe[]) {
                slides.push({ el: this, keyframes });
            },
        });
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(() => DOMRect.fromRect({ x: left, y: 0, width: 600, height: 40 }));
    });
    afterEach(() => {
        Reflect.deleteProperty(Element.prototype, `animate`);
        jest.restoreAllMocks();
    });

    it(`slides the pane's content from where it stood, by margins that hold its width`, async () => {
        const rail = ref(false);
        const app = createApp(
            defineComponent(() => {
                const panel = ref<HTMLElement>();
                useRailRoom(
                    panel,
                    () => rail.value,
                    () => {
                        left = 234;
                    },
                );
                return () => h(`div`, { ref: panel }, h(`div`, { class: `chat-pane` }, h(`main`, h(`footer`, { "data-lane-floor": `` }))));
            }),
        );
        const host = document.body.appendChild(document.createElement(`div`));
        app.mount(host);
        rail.value = true;
        await nextTick();

        const content = host.querySelector(`main`)!;
        expect(slides).toEqual([
            {
                el: content,
                keyframes: [
                    { marginLeft: `66px`, marginRight: `-66px` },
                    { marginLeft: `0px`, marginRight: `0px` },
                ],
            },
        ]);

        // What reads the column's box on the way (barLine.ts) takes this much off it.
        content.style.marginLeft = `66px`;
        expect(slidBy(content)).toBe(66);
        content.style.marginLeft = ``;
        expect(slidBy(content)).toBe(0);

        app.unmount();
        host.remove();
    });
});
