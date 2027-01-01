import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { FOLD_EASE, FOLD_MS } from "@intentic/ui/motion";
import { cutCards, showCards, trimCards } from "../cornerCut";

interface Played {
    readonly target: HTMLElement;
    readonly el: string | undefined;
    readonly keyframes: Keyframe[];
    readonly duration: unknown;
    readonly easing: unknown;
    readonly finish: () => void;
    startTime: number | null;
    onfinish: (() => void) | null;
    // How far along it is, where a test stops it on its way; none once it is called off or over.
    at: number | undefined;
}

// An emptied sheet gives back the gap under it (styles.css, `.lane-sheet`).
const GIVEN_BACK = -24;

describe(`the cut's motion`, () => {
    const played: Played[] = [];
    // Slides of the lane's own (laneMotion.ts): drawn that far from where the layout has it.
    const slid = new Map<Element, number>();
    const inFlow = (el: HTMLElement): boolean => el.style.display !== `none` && el.style.position !== `absolute`;
    const isColumn = (el: Element): boolean => el.matches(`[data-name="cards"]`);
    const px = (frame: Keyframe | undefined, name: `height` | `marginBottom`): number => Number.parseFloat(String(frame?.[name]));
    const travelOf = (el: HTMLElement, name: `height` | `marginBottom`): number | undefined => {
        const run = played.findLast(({ target, at }) => target === el && at !== undefined);
        if (run === undefined) {
            return undefined;
        }
        const [from, to] = [px(run.keyframes[0], name), px(run.keyframes.at(-1), name)];
        return from + (to - from) * run.at!;
    };
    // Cards 100 tall in a column of their own, then the routines 200 tall; what is out of the flow takes no room in it.
    const heightOf = (el: HTMLElement): number => {
        if (isColumn(el)) {
            return travelOf(el, `height`) ?? ([...el.children] as HTMLElement[]).filter(inFlow).length * 100;
        }
        return el.matches(`[data-routines]`) ? 200 : el.matches(`[data-fold-unit]`) ? 100 : 0;
    };
    const marginOf = (column: HTMLElement): number =>
        travelOf(column, `marginBottom`) ?? (([...column.children] as HTMLElement[]).some(inFlow) ? 0 : GIVEN_BACK);
    const topOf = (el: HTMLElement): number => {
        if (el.style.position === `absolute`) {
            return Number.parseFloat(el.style.top);
        }
        if (!el.matches(`[data-fold-unit], [data-routines]`)) {
            return 0;
        }
        const before = ([...el.parentElement!.children] as HTMLElement[]).slice(0, [...el.parentElement!.children].indexOf(el));
        return before.filter(inFlow).reduce((sum, other) => sum + heightOf(other) + (isColumn(other) ? marginOf(other) : 0), 0);
    };

    beforeEach(() => {
        played.length = 0;
        slid.clear();
        Object.defineProperty(Element.prototype, `animate`, {
            configurable: true,
            value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation {
                let over = (): void => {};
                const finished = new Promise<void>((resolve) => {
                    over = resolve;
                });
                const run = {
                    target: this,
                    el: this.dataset[`name`],
                    keyframes,
                    duration: options.duration,
                    easing: options.easing,
                    startTime: null,
                    onfinish: null,
                    at: 0,
                    finished,
                    finish: () => {
                        run.at = undefined;
                        over();
                        run.onfinish?.();
                    },
                    play: () => {
                        run.at ??= 0;
                    },
                    cancel: () => {
                        run.at = undefined;
                    },
                } as Played & { finished: Promise<void>; play: () => void; cancel: () => void };
                played.push(run);
                return run as unknown as Animation;
            },
        });
        const real = globalThis.getComputedStyle.bind(globalThis);
        jest.spyOn(globalThis, `getComputedStyle`).mockImplementation((el: Element) =>
            isColumn(el) ? ({ marginBottom: `${marginOf(el as HTMLElement)}px` } as CSSStyleDeclaration) : real(el),
        );
        jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockImplementation(function (this: HTMLElement) {
            return heightOf(this);
        });
        jest.spyOn(HTMLElement.prototype, `offsetWidth`, `get`).mockReturnValue(100);
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            return topOf(this);
        });
        jest.spyOn(HTMLElement.prototype, `offsetParent`, `get`).mockReturnValue(null);
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
            const top = topOf(this as HTMLElement) + (slid.get(this) ?? 0);
            const height = heightOf(this as HTMLElement);
            return { left: 0, top, right: 100, bottom: top + height, width: 100, height, x: 0, y: top, toJSON: () => ({}) };
        });
    });
    afterEach(() => {
        Reflect.deleteProperty(Element.prototype, `animate`);
        jest.restoreAllMocks();
        unstubAllGlobals();
        document.body.innerHTML = ``;
    });

    const lane = (): HTMLElement => {
        document.body.innerHTML = `<section data-lane="finished"><div data-box><div data-name="cards">${[1, 2, 3, 4].map((at) => `<div data-fold-unit data-name="card ${at}"></div>`).join(``)}</div><div data-routines data-name="routines"></div></div></section>`;
        return document.querySelector<HTMLElement>(`[data-box]`)!;
    };
    const named = (box: HTMLElement, name: string): HTMLElement => box.querySelector<HTMLElement>(`[data-name="${name}"]`)!;
    // Room above the corner for `cards` of them, over the routines and the list's own padding.
    const lines = (cards: number) => ({ full: cards * 100 + 200 + 10, slim: 2_000 });
    const cut = (box: HTMLElement, cards: number, seen: ReadonlySet<HTMLElement> = new Set()) => cutCards(box, lines(cards), false, false, seen);
    const out = (box: HTMLElement): string[] =>
        [...box.querySelectorAll<HTMLElement>(`[data-fold-unit]`)]
            .filter((unit) => unit.style.display === `none`)
            .map((unit) => unit.dataset[`name`]!);
    const moves = () => played.map(({ el, keyframes, duration, easing }) => ({ el, keyframes, duration, easing }));
    const travel = (): Played => played.findLast(({ el }) => el === `cards`)!;
    const routinesAt = (box: HTMLElement): number => named(box, `routines`).getBoundingClientRect().top;
    // What a cut writes on a card or their column, which none of them keeps.
    const held = (box: HTMLElement): string[] =>
        [...box.querySelectorAll<HTMLElement>(`[data-name="cards"], [data-fold-unit]`)]
            .filter(
                (el) =>
                    [...el.attributes].some(({ name }) => [`data-crossing`, `data-bare`].includes(name)) ||
                    [...el.style].some((name) => name !== `display`),
            )
            .map((el) => el.dataset[`name`]!);
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const foot = (from: number, to: number): Keyframe[] => [from, to].map((height) => ({ height: `${height}px`, marginBottom: `0px` }));
    const TIMING = { duration: FOLD_MS, easing: FOLD_EASE };

    it(`takes out what no frame has drawn at once, and moves nothing`, () => {
        const box = lane();
        const { cut: folded, seen } = cut(box, 3);
        expect([folded, out(box), played]).toEqual([1, [`card 4`], []]);
        // Read again with nothing changed.
        cut(box, 3, seen);
        expect(played).toEqual([]);
    });

    it(`brings the cards' foot up over the one it takes, the routines standing on it in every frame`, () => {
        const box = lane();
        const { seen } = cut(box, 3);
        expect(routinesAt(box)).toBe(300);
        cut(box, 2, seen);

        // On the fold's own time, and the routines on no time of their own.
        expect(moves()).toEqual([
            { el: `cards`, keyframes: foot(300, 200), ...TIMING },
            { el: `card 3`, keyframes: [{ opacity: 1 }, { opacity: 0 }], ...TIMING },
        ]);
        const card = named(box, `card 3`);
        // In its place, and cut where the column ends.
        expect([card.style.position, card.style.top, card.style.maxHeight, card.style.pointerEvents]).toEqual([
            `absolute`,
            `200px`,
            `calc(100% - 200px)`,
            `none`,
        ]);
        expect([card.hasAttribute(`data-crossing`), named(box, `card 2`).style.flexGrow]).toEqual([true, `1`]);
        const along = [0, 0.5, 1].map((at) => {
            travel().at = at;
            return routinesAt(box);
        });
        expect(along).toEqual([300, 250, 200]);

        travel().finish();
        expect([out(box), held(box), routinesAt(box)]).toEqual([[`card 3`, `card 4`], [], 200]);
    });

    it(`goes down off the one it gives back`, () => {
        const box = lane();
        const { seen } = cut(box, 2);
        cut(box, 3, seen);
        expect(moves()).toEqual([
            { el: `cards`, keyframes: foot(200, 300), ...TIMING },
            { el: `card 3`, keyframes: [{ opacity: 0 }, { opacity: 1 }], ...TIMING },
        ]);
        expect([named(box, `card 3`).style.position, named(box, `card 2`).style.flexGrow, routinesAt(box)]).toEqual([`absolute`, `1`, 200]);
        travel().finish();
        expect([out(box), held(box), routinesAt(box)]).toEqual([[`card 4`], [], 300]);
    });

    it(`goes on with a travel it is read again during, and turns round from where that had come`, () => {
        const box = lane();
        const first = cut(box, 3);
        const second = cut(box, 2, first.seen);
        const begun = travel();
        begun.startTime = 1_000;
        begun.at = 0.5;

        // Called off while the lane is read, the browser keeps no start; it goes on from the one it had.
        const cancel = jest.spyOn(begun as unknown as Animation, `cancel`).mockImplementation(() => {
            begun.at = undefined;
            begun.startTime = null;
        });
        Object.defineProperty(begun, `startTime`, {
            configurable: true,
            get: () => 1_000,
            set: (value: number | null) => {
                begun.at = value === 1_000 ? 0.5 : undefined;
            },
        });
        const third = cut(box, 2, second.seen);
        expect([cancel.mock.calls.length, played.length, begun.at, routinesAt(box)]).toEqual([1, 2, 0.5, 250]);
        expect(named(box, `card 3`).style.position).toBe(`absolute`);

        named(box, `card 3`).style.opacity = `0.4`;
        cut(box, 3, third.seen);
        expect(moves().slice(2)).toEqual([
            { el: `cards`, keyframes: foot(250, 300), ...TIMING },
            { el: `card 3`, keyframes: [{ opacity: 0.4 }, { opacity: 1 }], ...TIMING },
        ]);
        // The travel it turned from takes nothing out when its time is up.
        begun.onfinish?.();
        expect(travel().at).toBe(0);
        named(box, `card 3`).style.opacity = ``;
        travel().finish();
        expect([out(box), held(box)]).toEqual([[`card 4`], []]);
    });

    it(`empties the sheet before it closes the gap under it, and opens that first on the way back`, () => {
        const box = lane();
        const { seen } = cut(box, 2);
        const emptied = cut(box, 0, seen);
        const [whole, gone, closed] = [
            { height: `200px`, marginBottom: `0px` },
            { height: `0px`, marginBottom: `0px` },
            { height: `0px`, marginBottom: `${GIVEN_BACK}px` },
        ];
        expect(travel().keyframes).toEqual([whole, { ...gone, offset: 200 / 224 }, closed]);
        // No row stays to carry the stone.
        expect(named(box, `cards`).hasAttribute(`data-bare`)).toBe(true);
        travel().finish();
        expect([held(box), routinesAt(box)]).toEqual([[], GIVEN_BACK]);

        cut(box, 2, emptied.seen);
        expect(travel().keyframes).toEqual([closed, { ...gone, offset: 24 / 224 }, whole]);
    });

    it(`fades a card pushed out at the bottom by one arriving at the top, the routines staying where they are`, async () => {
        const box = lane();
        const { seen } = cut(box, 3);
        // The lane's own motion has the routines where they were, and slides them to where the layout put them.
        const arrived = document.createElement(`div`);
        arrived.setAttribute(`data-fold-unit`, ``);
        arrived.dataset[`name`] = `card 0`;
        named(box, `cards`).prepend(arrived);
        const routines = named(box, `routines`);
        slid.set(routines, -100);
        Object.assign(routines, { getAnimations: () => [{ id: `fold-slide`, cancel: () => slid.delete(routines) }] });

        cut(box, 3, seen);
        expect(moves().map(({ el, duration }) => [el, duration])).toEqual([[`card 3`, FOLD_MS / 2]]);
        expect([named(box, `card 3`).style.top, routinesAt(box)]).toEqual([`300px`, 300]);
        played[0]!.finish();
        await flush();
        expect([out(box), held(box)]).toEqual([[`card 3`, `card 4`], []]);
    });

    it(`is over at once when every card is shown, or a drag takes its own cards out`, () => {
        const box = lane();
        const { seen } = cut(box, 3);
        cut(box, 2, seen);
        showCards(box);
        expect([out(box), held(box), travel().at]).toEqual([[], [], undefined]);

        const dragged = lane();
        cut(dragged, 2, cut(dragged, 3).seen);
        trimCards(dragged, false, false);
        expect([held(dragged), travel().at]).toEqual([[], undefined]);
    });

    it(`does not count a card on its way off the lane, so the next takes its place at once`, () => {
        const box = lane();
        const { seen } = cut(box, 2);
        const first = named(box, `card 1`);
        first.classList.add(`lane-leave-active`);
        first.style.position = `absolute`;
        cut(box, 2, seen);
        travel()?.finish();
        expect(out(box)).toEqual([`card 4`]);
    });

    // A <Fold> says where it will stop (`data-folds-to`); drawn, it is only passing.
    it(`cuts for the height the routines, or a card's own notices, are on their way to, and for no fold in a tray`, () => {
        const room = (into: string, fold: string): string[] => {
            const box = lane();
            named(box, into).innerHTML = fold;
            // Three cards and 40 over, which is the line a shut tray is kept (36) and less than the fold's 60.
            cutCards(box, { full: lines(3).full + 40, slim: 2_000 }, false, false, new Set());
            return out(box);
        };
        const folding = `<div data-folds-to="60"></div>`;
        expect(room(`routines`, folding)).toEqual([`card 3`, `card 4`]);
        expect(room(`card 1`, folding)).toEqual([`card 3`, `card 4`]);
        expect(room(`card 1`, `<div data-tray>${folding}</div>`)).toEqual([`card 4`]);
        // What it held is drawn over it while it shuts, and counts for nothing.
        expect(room(`routines`, `<div data-fold-picture>${folding}</div>`)).toEqual([`card 4`]);
    });

    it(`cuts at once for a reader who asked for less motion`, () => {
        stubGlobal(`matchMedia`, (query: string) => ({ matches: query === `(prefers-reduced-motion: reduce)`, media: query }));
        const box = lane();
        const { seen } = cut(box, 3);
        cut(box, 2, seen);
        expect([out(box), held(box), played]).toEqual([[`card 3`, `card 4`], [], []]);
    });
});
