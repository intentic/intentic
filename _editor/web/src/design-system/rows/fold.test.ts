import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { Fold } from "@intentic/ui";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";

// Pins the one way a fold on the board opens and shuts, whatever stands in it: its height travels from what it was to what
// it will be, the rows that come and go fade under its edge, and a row drawn both ways slides without fading.

interface Played {
    readonly el: HTMLElement;
    readonly keyframes: Keyframe[];
    readonly finish: () => void;
    cancelled: boolean;
}

const HEAD = 40;

describe(`a fold`, () => {
    const played: Played[] = [];
    let app: App | undefined;
    // Mid-way, what a box is drawn at in place of what it holds.
    let passing: number | undefined;

    // A stack: a row is as tall as it says, the head 40, and a box as what stands in it; a picture lies over it all.
    const heightOf = (el: HTMLElement): number => {
        if (el.dataset[`h`] !== undefined) {
            return Number(el.dataset[`h`]);
        }
        if (el.matches(`button`)) {
            return HEAD;
        }
        return ([...el.children] as HTMLElement[]).filter((child) => !child.hasAttribute(`data-fold-picture`)).reduce((sum, child) => sum + heightOf(child), 0);
    };
    const topOf = (el: HTMLElement, box: Element): number => {
        if (el === box || el.parentElement === null) {
            return 0;
        }
        const before = [...el.parentElement.children].slice(0, [...el.parentElement.children].indexOf(el)) as HTMLElement[];
        return before.reduce((sum, other) => sum + heightOf(other), 0) + topOf(el.parentElement, box);
    };

    beforeEach(() => {
        played.length = 0;
        passing = undefined;
        Object.defineProperty(Element.prototype, `animate`, {
            configurable: true,
            value(this: HTMLElement, keyframes: Keyframe[]): Animation {
                let finish = (): void => {};
                const finished = new Promise<void>((resolve) => {
                    finish = resolve;
                });
                const run: Played = { el: this, keyframes, finish: () => finish(), cancelled: false };
                played.push(run);
                return { finished, cancel: () => (run.cancelled = true) } as unknown as Animation;
            },
        });
        jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockImplementation(function (this: HTMLElement) {
            return this.hasAttribute(`data-folds-to`) && passing !== undefined ? passing : heightOf(this);
        });
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            return topOf(this, this.closest(`.relative`) ?? document.body);
        });
    });
    afterEach(() => {
        app?.unmount();
        app = undefined;
        Reflect.deleteProperty(Element.prototype, `animate`);
        jest.restoreAllMocks();
        unstubAllGlobals();
        document.body.innerHTML = ``;
    });

    // What is drawn shut and open, a row each: `open` need not start with what `shut` holds.
    const mount = ({ shut = [], open }: { shut?: string[]; open: string[] }, turned = false) => {
        const rows = ref(open);
        app = createApp(
            defineComponent({
                setup: () => {
                    const opened = ref(turned);
                    return () =>
                        h(
                            Fold,
                            { open: opened.value, "onUpdate:open": (next: boolean) => (opened.value = next), drawn: rows.value.length },
                            {
                                head: () => `Can wait`,
                                default: ({ open: isOpen }: { open: boolean }) => (isOpen ? rows.value : shut).map((name) => h(`p`, { key: name, "data-h": 100, "data-row": name }, name)),
                            },
                        );
                },
            }),
        );
        const port = document.createElement(`section`);
        port.style.overflowY = `auto`;
        document.body.append(port);
        app.mount(port);
        const press = port.querySelector(`button`)!;
        return {
            press,
            box: press.parentElement!,
            port,
            rows,
            turn: async (): Promise<void> => {
                press.click();
                await nextTick();
            },
        };
    };
    const heights = (): unknown[] => played.filter(({ keyframes }) => keyframes[0]?.[`height`] !== undefined).map(({ keyframes }) => keyframes.map(({ height }) => height));
    const nameOf = (el: HTMLElement): string => `${el.closest(`[data-fold-picture]`) === null ? `` : `picture of `}${el.dataset[`row`] ?? el.tagName.toLowerCase()}`;
    const faded = (): unknown[] => played.filter(({ keyframes }) => keyframes[0]?.[`opacity`] !== undefined).map(({ el, keyframes }) => [nameOf(el), ...keyframes.map(({ opacity }) => opacity)]);
    const slid = (): unknown[] => played.filter(({ keyframes }) => keyframes[0]?.[`translate`] !== undefined).map(({ el, keyframes }) => [nameOf(el), ...keyframes.map(({ translate }) => translate)]);
    const picture = (port: HTMLElement): HTMLElement | null => port.querySelector(`[data-fold-picture]`);
    const land = async (): Promise<void> => {
        played.forEach(({ finish }) => finish());
        await new Promise((resolve) => setTimeout(resolve));
    };

    it(`opens from its head to its full height, the rows fading in, and is as it was laid out once there`, async () => {
        const { press, box, turn } = mount({ open: [`a`, `b`] });
        expect(press.getAttribute(`aria-expanded`)).toBe(`false`);
        await turn();
        expect(press.getAttribute(`aria-expanded`)).toBe(`true`);
        expect(heights()).toEqual([[`40px`, `240px`]]);
        expect(faded()).toEqual([
            [`a`, 0, undefined],
            [`b`, 0, undefined],
        ]);
        // Whatever makes room for it reads where it will come to rest.
        expect(box.getAttribute(`data-folds-to`)).toBe(`240`);
        await land();
        expect([box.hasAttribute(`data-folds-to`), box.style.overflowY]).toEqual([false, ``]);
    });

    it(`shuts the same way back, what it held drawn under its edge as a picture nobody can reach`, async () => {
        const { press, box, port, turn } = mount({ open: [`a`, `b`] }, true);
        press.focus();
        await turn();
        expect(heights()).toEqual([[`240px`, `40px`]]);
        expect(faded()).toEqual([
            [`picture of a`, 1, 0],
            [`picture of b`, 1, 0],
        ]);
        expect([picture(port)?.getAttribute(`aria-hidden`), picture(port)?.inert, document.activeElement === press]).toEqual([`true`, true, true]);
        await land();
        expect([picture(port), box.querySelectorAll(`[data-row]`).length]).toEqual([null, 0]);
    });

    it(`slides a row drawn both ways from its one place to its other, and never fades it`, async () => {
        const { port, turn } = mount({ shut: [`mine`], open: [`first`, `mine`, `last`] });
        const mine = port.querySelector(`[data-row="mine"]`);
        await turn();
        expect(port.querySelector(`[data-row="mine"]`)).toBe(mine);
        expect(faded()).toEqual([
            [`first`, 0, undefined],
            [`last`, 0, undefined],
        ]);
        // The row after it comes with it.
        expect(slid()).toEqual([
            [`mine`, `0 -100px`, `0 0`],
            [`last`, `0 -100px`, `0 0`],
        ]);
    });

    it(`turns back from the height it had reached, with one travel at a time`, async () => {
        const { port, turn } = mount({ open: [`a`, `b`] });
        await turn();
        passing = 130;
        await turn();
        expect(heights()).toEqual([
            [`40px`, `240px`],
            [`130px`, `40px`],
        ]);
        expect(played.filter(({ keyframes }) => keyframes[0]?.[`height`] !== undefined).map(({ cancelled }) => cancelled)).toEqual([true, false]);
        expect(port.querySelectorAll(`[data-fold-picture]`).length).toBe(1);
    });

    it(`moves the same for rows that come while it is open`, async () => {
        const { rows } = mount({ open: [`a`] }, true);
        rows.value = [`a`, `b`, `c`];
        await nextTick();
        expect(heights()).toEqual([[`140px`, `340px`]]);
        expect(faded()).toEqual([
            [`b`, 0, undefined],
            [`c`, 0, undefined],
        ]);
    });

    // "Changes in other shops" reads its other rows as it opens: its pace, put in over the first ones, was drawn across them.
    it(`keeps a row under the edge of the next while more of them come on the way`, async () => {
        const { box, rows, turn } = mount({ shut: [`mine`], open: [`over`, `mine`] });
        const over = (): HTMLElement => box.querySelector<HTMLElement>(`[data-row="over"]`)!;
        const clips = (): unknown[] => played.filter(({ el, keyframes }) => el === over() && keyframes[0]?.[`clipPath`] !== undefined).map(({ keyframes }) => keyframes.map(({ clipPath }) => clipPath));
        await turn();
        expect(clips()).toEqual([[`inset(-3rem -3rem 100px -3rem)`, `inset(-3rem -3rem 0px -3rem)`]]);
        // Forty of the hundred down.
        jest.spyOn(window, `getComputedStyle`).mockImplementation((el) => ({ translate: (el as HTMLElement).dataset[`row`] === `mine` ? `0px -60px` : `none`, opacity: `1`, overflowY: `` }) as CSSStyleDeclaration);
        rows.value = [`over`, `mine`, `last`];
        await nextTick();
        expect(clips().at(-1)).toEqual([`inset(-3rem -3rem 60px -3rem)`, `inset(-3rem -3rem 0px -3rem)`]);
    });

    // A line and its presses, cards two abreast: what stands beside a row covers none of it.
    it(`clips a row by the next one under it, never by one beside it`, async () => {
        const { box, turn } = mount({ shut: [`mine`], open: [`over`, `beside`, `mine`] });
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            const open = box.querySelector(`[data-row="over"]`) !== null;
            return { over: 40, beside: 140, mine: open ? 140 : 40 }[this.dataset[`row`] ?? ``] ?? 0;
        });
        jest.spyOn(HTMLElement.prototype, `offsetLeft`, `get`).mockImplementation(function (this: HTMLElement) {
            return this.dataset[`row`] === `mine` && box.querySelector(`[data-row="over"]`) !== null ? 300 : 0;
        });
        await turn();
        expect(played.filter(({ keyframes }) => keyframes[0]?.[`clipPath`] !== undefined).map(({ el }) => nameOf(el))).toEqual([`over`]);
        // To its other column with it.
        expect(slid()).toEqual([[`mine`, `-300px -100px`, `0 0`]]);
    });

    // An ask's line and its Review: the words the press made room for ran on under it while it faded.
    it(`holds a line's old edge while the press beside it goes, and a label that only got longer has none`, async () => {
        const { box, turn } = mount({ shut: [`line`, `press`], open: [`line`, `body`] });
        let beside = 200;
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            return { line: 40, press: 40, body: 140 }[this.dataset[`row`] ?? ``] ?? 0;
        });
        jest.spyOn(HTMLElement.prototype, `offsetLeft`, `get`).mockImplementation(function (this: HTMLElement) {
            return this.dataset[`row`] === `press` ? beside : 0;
        });
        jest.spyOn(HTMLElement.prototype, `offsetWidth`, `get`).mockImplementation(function (this: HTMLElement) {
            return this.dataset[`row`] === `line` ? (box.querySelector(`[data-row="press"]`) === null ? 300 : 200) : 100;
        });
        const clips = (): unknown[] => played.flatMap(({ el, keyframes }) => (keyframes[0]?.[`clipPath`] === undefined ? [] : [[nameOf(el), ...keyframes.map(({ clipPath }) => clipPath)]]));
        await turn();
        expect(clips()).toEqual([[`line`, `inset(-3rem 100px -3rem -3rem)`, `inset(-3rem 100px -3rem -3rem)`, `inset(-3rem 0px -3rem -3rem)`]]);
        await turn();
        await land();
        played.length = 0;
        // Under it, as where the card is too narrow for both.
        beside = 0;
        await turn();
        expect(clips()).toEqual([]);
    });

    // Rows put in over one that stays had the browser hold that one in its place, and the pressed head went up by them.
    it(`has what scrolls it hold still while it moves, and no longer`, async () => {
        const { port, turn } = mount({ open: [`a`] });
        await turn();
        expect(port.style.getPropertyValue(`overflow-anchor`)).toBe(`none`);
        await land();
        expect(port.style.getPropertyValue(`overflow-anchor`)).toBe(``);
    });

    it(`plays nothing where less motion is asked for`, async () => {
        stubGlobal(`matchMedia`, (query: string) => ({ matches: query === `(prefers-reduced-motion: reduce)`, media: query }));
        const { port, press, turn } = mount({ open: [`a`] });
        await turn();
        expect([played.length, press.getAttribute(`aria-expanded`), port.querySelectorAll(`[data-row]`).length]).toEqual([0, `true`, 1]);
        await turn();
        expect([played.length, picture(port), port.querySelectorAll(`[data-row]`).length]).toEqual([0, null, 0]);
    });
});
