// WHERE THE READER STANDS IN A CONVERSATION, on a pane whose days are laid out by hand: which day the bar over it says.
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, ref } from "vue";
import { useTimelineScroll } from "./useTimelineScroll";

const HEADING = 40;
const PANE = 500;

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

/** A pane scrolled by `to`, holding days at these heights of its content. */
const timeline = (days: Readonly<Record<number, number>>, height: number) => {
    const pane = document.createElement(`div`);
    const box = (top: number, tall: number): DOMRect => new DOMRect(0, top, 300, tall);
    pane.getBoundingClientRect = () => box(100, PANE);
    Object.defineProperties(pane, { clientHeight: { value: PANE }, scrollHeight: { value: height } });
    for (const [day, top] of Object.entries(days)) {
        const heading = document.createElement(`h3`);
        heading.dataset[`day`] = day;
        heading.getBoundingClientRect = () => box(100 + top - pane.scrollTop, HEADING);
        pane.append(heading);
    }
    document.body.append(pane);
    let scroll: ReturnType<typeof useTimelineScroll> | undefined;
    app = createApp(
        defineComponent({
            setup: () => {
                scroll = useTimelineScroll(
                    ref(pane),
                    ref(null),
                    () => [],
                    () => `ready`,
                );
                return () => h(`div`);
            },
        }),
    );
    app.mount(document.body.appendChild(document.createElement(`div`)));
    if (scroll === undefined) {
        throw new Error(`the timeline was not set up`);
    }
    const { day, atBottom, onScroll } = scroll;
    return {
        at: (top: number) => {
            pane.scrollTop = top;
            onScroll();
            return { day: day.value, atBottom: atBottom.value };
        },
    };
};

it(`says the day being read from when its heading has gone up to the newest message, where the reader stays`, () => {
    const { at } = timeline({ 1: 8, 2: 1000 }, 2000);
    expect(at(0)).toEqual({ day: undefined, atBottom: false });
    expect(at(200)).toEqual({ day: 1, atBottom: false });
    expect(at(1200)).toEqual({ day: 2, atBottom: false });
    expect(at(1500)).toEqual({ day: 2, atBottom: true });
});

it(`leaves it to a day's own heading while that is at the top, and to the day before it until then`, () => {
    const { at } = timeline({ 1: 8, 2: 1000 }, 2000);
    expect(at(960).day).toBe(1);
    expect(at(1000).day).toBeUndefined();
    expect(at(1040).day).toBe(2);
});
