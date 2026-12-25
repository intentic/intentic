// Pins what a phone's screens inside one page do to its scroll: the next opens at its top, and the list is found where it
// was left; a screen that is not one to come back to never is.
import { useScrollPlaces } from "@intentic/ui";
import { createApp, defineComponent, h, nextTick, ref } from "vue";

it(`opens a screen at its top and gives a list its place back`, async () => {
    const scrollport = document.createElement(`div`);
    scrollport.style.overflowY = `auto`;
    // happy-dom lays nothing out, and a box no taller than its frame is no scrollport.
    Object.defineProperties(scrollport, { scrollHeight: { value: 2000 }, clientHeight: { value: 800 } });
    document.body.append(scrollport);
    const screen = ref(`list`);
    const app = createApp(
        defineComponent(() => {
            const root = ref<HTMLElement>();
            useScrollPlaces(
                root,
                () => screen.value,
                (key) => key === `list`,
            );
            return () => h(`div`, { ref: root }, screen.value);
        }),
    );
    app.mount(scrollport);
    const show = async (next: string): Promise<number> => {
        screen.value = next;
        await nextTick();
        await nextTick();
        return scrollport.scrollTop;
    };

    scrollport.scrollTop = 640;
    expect(await show(`entry`)).toBe(0);
    scrollport.scrollTop = 300;
    expect(await show(`list`)).toBe(640);
    expect(await show(`entry`)).toBe(0);

    app.unmount();
    scrollport.remove();
});
