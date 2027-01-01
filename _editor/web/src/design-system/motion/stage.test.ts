// A stage never shows a view on the way to being made: the one left stands on it, as the elements it was, until the next is
// whole, and fades off it once. A view nobody has seen gives its place without a word, and nothing stays behind.
import "@intentic/testing/dom";
import { SegmentedControl, Stage } from "@intentic/ui";
import { isStaged, leaveLook, useSeen, withoutStage } from "@intentic/ui/motion";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { regionWaits } from "../../../../ui/src/components/feedback/regionsOut";

const after = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// What the browser does with a fade: runs it until the test says it is done.
let fades: { readonly of: HTMLElement; readonly end: () => Promise<void> }[] = [];
let tall = 400;
let unmount: (() => void) | undefined;

const unseen: string[] = [];
// The views that ask for something as they are made, until the test answers it.
const asking = new Map<string, object>();
const waits = (name: string) => {
    const region = {};
    asking.set(name, region);
    return { answer: () => regionWaits(region, false) };
};
const View = defineComponent({
    props: { name: { type: String, required: true } },
    setup: ({ name }) => {
        const { isUnseen } = useSeen();
        unseen.push(`${name}:${String(isUnseen())}`);
        const region = asking.get(name);
        if (region !== undefined) {
            regionWaits(region, true);
        }
        return () => h(`section`, { "data-view": name }, name);
    },
});
const mount = async (first = `a`) => {
    const at = ref(first);
    const el = document.body.appendChild(document.createElement(`div`));
    const app = createApp({ render: () => h(Stage, { at: at.value }, { default: () => h(View, { name: at.value, key: at.value }) }) });
    app.mount(el);
    unmount = () => app.unmount();
    await nextTick();
    const stage = el.querySelector<HTMLElement>(`[data-stage]`)!;
    return {
        stage,
        go: async (to: string) => {
            at.value = to;
            await nextTick();
            await nextTick();
        },
        // In the order they lie, the top one last.
        shown: () =>
            [...stage.children]
                .filter((child) => child instanceof HTMLElement && !child.hidden && child.textContent !== ``)
                .toSorted((one, other) => Number((one as HTMLElement).style.zIndex) - Number((other as HTMLElement).style.zIndex))
                .map((child) => child.textContent),
        isShaded: () => stage.querySelector(`:scope > [aria-hidden]`)?.hasAttribute(`hidden`) === false,
    };
};

beforeEach(() => {
    fades = [];
    tall = 400;
    unseen.length = 0;
    asking.clear();
    Object.defineProperty(document, `visibilityState`, { configurable: true, value: `visible` });
    jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(() => ({
        left: 0,
        top: 0,
        right: 300,
        bottom: tall,
        width: 300,
        height: tall,
        x: 0,
        y: 0,
        toJSON: () => ``,
    }));
    Object.assign(Element.prototype, {
        animate(this: HTMLElement) {
            const { promise, resolve } = Promise.withResolvers<void>();
            const end = (): Promise<void> => {
                resolve();
                return after();
            };
            fades.push({ of: this, end });
            return { finished: promise, cancel: () => undefined };
        },
    });
    document.dispatchEvent(new Event(`pointerdown`));
});
afterEach(() => {
    unmount?.();
    unmount = undefined;
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, `animate`);
});

it(`leaves the view on it until the next is drawn, which is whole at once, and fades it off`, async () => {
    const { stage, go, shown, isShaded } = await mount();
    const was = stage.querySelector(`[data-view="a"]`);
    await go(`b`);
    expect([shown(), isShaded(), fades.length]).toEqual([[`b`, `a`], false, 1]);
    // The very element.
    expect([stage.querySelector(`[data-view="a"]`) === was, was?.closest(`[data-stage-left]`) === fades[0]?.of]).toEqual([true, true]);
    await fades[0]?.end();
    expect([shown(), stage.querySelectorAll(`[data-stage-left]`).length, stage.getAttribute(`style`) || null]).toEqual([[`b`], 0, null]);
});

it(`holds it for what the next one waits for, and shows nothing of that meanwhile`, async () => {
    const [page, { stage, go, shown, isShaded }] = [waits(`b`), await mount()];
    await go(`b`);
    expect([shown(), isShaded(), fades.length, unseen]).toEqual([[`b`, `a`], true, 0, [`a:false`, `b:true`]]);
    // A longer one is not seen past the end of the one that stands over it.
    expect([stage.style.height, stage.style.clipPath !== ``]).toEqual([`400px`, true]);
    tall = 900;
    page.answer();
    await after(40);
    expect([isShaded(), fades.length, stage.style.height, fades[0]?.of.style.height]).toEqual([
        false,
        1,
        ``,
        `${String(Math.min(900, globalThis.innerHeight))}px`,
    ]);
});

it(`never shows a view that another took the place of before it was seen`, async () => {
    const [page, { go, shown }] = [waits(`b`), await mount()];
    await go(`b`);
    await go(`c`);
    expect([shown(), fades.length]).toEqual([[`c`, `a`], 0]);
    page.answer();
    await after(40);
    expect([shown(), fades.map(({ of }) => of.textContent)]).toEqual([[`c`, `a`], [`a`]]);
    await fades[0]?.end();
    expect(shown()).toEqual([`c`]);
});

it(`lets what is asked for in the middle of a fade lie under it`, async () => {
    const { go, shown } = await mount();
    await go(`b`);
    await go(`c`);
    expect([shown(), fades.map(({ of }) => of.textContent)]).toEqual([
        [`c`, `b`, `a`],
        [`a`, `b`],
    ]);
    await fades[0]?.end();
    await fades[1]?.end();
    expect(shown()).toEqual([`c`]);
});

it(`waits for what a key asked for as well, and then puts it up without a fade`, async () => {
    const [page, { go, shown }] = [waits(`b`), await mount()];
    document.dispatchEvent(new Event(`keydown`));
    await go(`b`);
    expect(shown()).toEqual([`b`, `a`]);
    page.answer();
    await after(40);
    expect([shown(), fades.length]).toEqual([[`b`], 0]);
});

it(`changes at once where nobody sees it, or the browser has drawn the way already`, async () => {
    const { go, shown } = await mount();
    await withoutStage(() => go(`b`));
    expect([shown(), fades.length]).toEqual([[`b`], 0]);
    tall = 0;
    await go(`c`);
    expect([shown(), fades.length]).toEqual([[`c`], 0]);
});

it(`is known by what it shows for as long as it is there`, async () => {
    const { go } = await mount(`people`);
    expect([isStaged(`people`), isStaged(`roles`)]).toEqual([true, false]);
    await go(`roles`);
    expect([isStaged(`people`), isStaged(`roles`)]).toEqual([false, true]);
    unmount?.();
    unmount = undefined;
    expect(isStaged(`roles`)).toBe(false);
});

it.each([
    [`on a stage`, true, 0],
    [`without one`, false, 1],
])(`turns the window for a tab only where what it opens is %s`, async (_name, isOnStage, turns) => {
    let asked = 0;
    const done = Promise.resolve();
    Object.assign(document, {
        startViewTransition: () => {
            asked += 1;
            return { ready: done, finished: done, updateCallbackDone: done, skipTransition: () => undefined };
        },
    });
    const at = ref(`people`);
    const el = document.body.appendChild(document.createElement(`div`));
    const body = () => h(View, { name: at.value, key: at.value });
    const app = createApp({
        render: () => [
            h(SegmentedControl as never, {
                variant: `underline`,
                options: [
                    { label: `People`, value: `people` },
                    { label: `Roles`, value: `roles` },
                ],
                modelValue: at.value,
                "onUpdate:modelValue": (to: string) => (at.value = to),
            }),
            isOnStage ? h(Stage, { at: at.value }, { default: body }) : body(),
        ],
    });
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => app.unmount();
    await nextTick();
    [...el.querySelectorAll<HTMLElement>(`[role="tab"]`)][1]?.click();
    await after();
    expect([asked, at.value]).toEqual([turns, `roles`]);
    Reflect.deleteProperty(document, `startViewTransition`);
});

it(`keeps the look of a widget that empties its box, where that is part of a view that stands on`, () => {
    document.body.innerHTML = `<div data-stage-leaves><pre>const a = 1;</pre></div><pre>const b = 2;</pre>`;
    const [staying, going] = [document.querySelectorAll(`pre`)[0]!, document.querySelectorAll(`pre`)[1]!];
    leaveLook(staying, () => staying.replaceChildren());
    leaveLook(going, () => going.replaceChildren());
    expect([staying.textContent, going.textContent]).toEqual([`const a = 1;`, ``]);
});
