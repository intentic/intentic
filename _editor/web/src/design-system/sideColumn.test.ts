import "@intentic/testing/dom";
import { SideColumn, SplitView } from "@intentic/ui";
import { toScreenPx } from "@intentic/ui/app-pixels";
import { createApp, defineComponent, h, nextTick, onMounted, ref } from "vue";

// A column beside a page is sized by its edge and tucked into a bar by drawing that edge in. Pinned here: where a drag
// stops being a width and becomes the bar, that the same drag undoes it, that the column comes back as it was left, and
// that a drawer over the page does neither.

const MIN = 200;
const MAX = 480;
const RESET = 272;

const apps: { unmount: () => void }[] = [];
let runFrames = (): void => {};
const { requestAnimationFrame: realFrame, cancelAnimationFrame: realCancel } = globalThis;

beforeEach(() => {
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    globalThis.requestAnimationFrame = (callback) => {
        next += 1;
        frames.set(next, callback);
        return next;
    };
    globalThis.cancelAnimationFrame = (id) => void frames.delete(id);
    runFrames = () => {
        const due = [...frames.values()];
        frames.clear();
        for (const run of due) {
            run(0);
        }
    };
});
afterEach(() => {
    for (const app of apps.splice(0)) {
        app.unmount();
    }
    document.body.replaceChildren();
    globalThis.requestAnimationFrame = realFrame;
    globalThis.cancelAnimationFrame = realCancel;
});

const mountColumn = (options: { readonly tucked?: boolean; readonly resizable?: boolean } = {}) => {
    const width = ref(RESET);
    const tucked = ref(options.tucked ?? false);
    let mounts = 0;
    const Inside = defineComponent(() => {
        onMounted(() => (mounts += 1));
        return () => h(`input`, { "data-inside": `` });
    });
    const host = document.body.appendChild(document.createElement(`div`));
    const app = createApp(() =>
        h(
            SideColumn,
            {
                width: width.value,
                "onUpdate:width": (next: number) => (width.value = next),
                tucked: tucked.value,
                "onUpdate:tucked": (next: boolean) => (tucked.value = next),
                title: `Settings`,
                min: MIN,
                max: MAX,
                reset: RESET,
                keep: 100,
                resizable: options.resizable ?? true,
            },
            { default: ({ tuckAway }: { tuckAway: () => void }) => [h(Inside), h(`button`, { "data-tuck": ``, onClick: tuckAway })] },
        ),
    );
    app.component(`Icon`, () => h(`i`));
    app.directive(`tooltip`, {});
    app.mount(host);
    apps.push(app);
    const seam = (): HTMLElement | null => host.querySelector<HTMLElement>(`[role="separator"]`);
    const point = (type: string, x: number): void => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
        Object.defineProperty(event, `pointerId`, { value: 1 });
        const at = seam()!;
        at.setPointerCapture = () => {};
        at.hasPointerCapture = () => false;
        at.dispatchEvent(event);
    };
    return {
        width,
        tucked,
        mounts: () => mounts,
        seam,
        bar: () => host.querySelector<HTMLButtonElement>(`button[aria-expanded="false"]`),
        inside: () => host.querySelector<HTMLInputElement>(`[data-inside]`),
        tuckButton: () => host.querySelector<HTMLButtonElement>(`[data-tuck]`)!,
        press: () => point(`pointerdown`, 0),
        // By app pixels, as the widths are held; the pointer speaks screen pixels.
        drag: async (by: number) => {
            point(`pointermove`, toScreenPx(by));
            runFrames();
            await nextTick();
        },
        release: async () => {
            point(`pointerup`, 0);
            await nextTick();
        },
    };
};

describe(`a side column`, () => {
    it(`takes the width its edge is let go at, held to its bounds`, async () => {
        const column = mountColumn();
        column.press();
        await column.drag(60);
        // Drawn while dragged, stored once on release.
        expect(column.width.value).toBe(RESET);
        await column.release();
        expect(column.width.value).toBeCloseTo(RESET + 60, -1);

        column.press();
        await column.drag(2000);
        await column.release();
        expect(column.width.value).toBe(MAX);
    });

    it(`stops at its floor, and past half of it tucks into a bar that wears its name`, async () => {
        const column = mountColumn();
        column.press();
        await column.drag(MIN - RESET - 40);
        expect(column.tucked.value).toBe(false);
        await column.drag(MIN / 2 - RESET - 10);
        expect(column.tucked.value).toBe(true);
        expect(column.bar()?.textContent).toContain(`Settings`);
        await column.release();
        expect(column.tucked.value).toBe(true);
        // The width it had is what it comes back at.
        expect(column.width.value).toBe(RESET);
    });

    it(`undoes itself when the same drag goes back out`, async () => {
        const column = mountColumn();
        column.press();
        await column.drag(-260);
        expect(column.tucked.value).toBe(true);
        await column.drag(-20);
        expect(column.tucked.value).toBe(false);
        expect(column.bar()).toBeNull();
        await column.release();
        expect(column.width.value).toBeCloseTo(RESET - 20, -1);
    });

    it(`comes back from its bar as it was left, whether pressed or drawn out`, async () => {
        const column = mountColumn();
        column.inside()!.value = `half a search`;
        column.tuckButton().click();
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(column.bar());

        column.bar()!.click();
        await nextTick();
        expect(column.tucked.value).toBe(false);
        expect(column.inside()!.value).toBe(`half a search`);
        expect(column.mounts()).toBe(1);

        column.tucked.value = true;
        await nextTick();
        column.press();
        await column.drag(RESET);
        await column.release();
        expect(column.tucked.value).toBe(false);
        expect(column.width.value).toBeGreaterThan(MIN);
    });

    it(`draws nothing it would hide until it is first brought out`, async () => {
        const column = mountColumn({ tucked: true });
        expect(column.inside()).toBeNull();
        column.bar()!.click();
        await nextTick();
        expect(column.mounts()).toBe(1);
    });

    it(`is only its content as a drawer, however the column was left`, () => {
        const column = mountColumn({ tucked: true, resizable: false });
        expect(column.inside()).not.toBeNull();
        expect(column.seam()).toBeNull();
        expect(column.bar()).toBeNull();
    });
});

describe(`a view's index`, () => {
    const mountView = (title: string) => {
        const host = document.body.appendChild(document.createElement(`div`));
        const app = createApp(() => h(SplitView, { title }, { rail: () => h(`p`, { "data-rail": `` }), detail: () => h(`p`) }));
        app.component(`Icon`, () => h(`i`));
        app.directive(`tooltip`, {});
        app.mount(host);
        const bar = (): HTMLButtonElement | null => host.querySelector(`button[aria-expanded="false"]`);
        return { bar, tuck: host.querySelector<HTMLButtonElement>(`aside header button`), unmount: () => app.unmount() };
    };

    it(`is tucked away on its own, and stays so for the next visit`, async () => {
        const settings = mountView(`Settings`);
        settings.tuck!.click();
        await nextTick();
        expect(settings.bar()).not.toBeNull();
        settings.unmount();

        const messages = mountView(`Messages`);
        expect(messages.bar()).toBeNull();
        messages.unmount();

        const again = mountView(`Settings`);
        expect(again.bar()).not.toBeNull();
        again.bar()!.click();
        await nextTick();
        expect(again.bar()).toBeNull();
        again.unmount();
    });
});
