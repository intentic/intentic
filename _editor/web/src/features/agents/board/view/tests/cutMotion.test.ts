import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { FOLD_MS } from "@intentic/ui/motion";
import { cutCards, showCards } from "../cornerCut";

interface Played {
    readonly el: string | undefined;
    readonly keyframes: Keyframe[];
    readonly duration: unknown;
    readonly finish: () => void;
    cancelled: boolean;
}

describe(`the cut's motion`, () => {
    const played: Played[] = [];
    // Cards 100 tall in a column, then the routines 200 tall; whatever is out of the flow takes no room in it.
    const heightOf = (el: HTMLElement): number => (el.matches(`[data-routines]`) ? 200 : el.matches(`[data-fold-unit]`) ? 100 : 0);
    const topOf = (el: HTMLElement): number => {
        if (el.style.position === `absolute`) {
            return Number.parseFloat(el.style.top);
        }
        const before = el.matches(`[data-fold-unit], [data-routines]`)
            ? [...el.parentElement!.children].slice(0, [...el.parentElement!.children].indexOf(el))
            : [];
        return (before as HTMLElement[])
            .filter((other) => other.style.display !== `none` && other.style.position !== `absolute`)
            .reduce((sum, other) => sum + heightOf(other), 0);
    };

    beforeEach(() => {
        played.length = 0;
        Object.defineProperty(Element.prototype, `animate`, {
            configurable: true,
            value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation {
                let finish = (): void => {};
                const finished = new Promise<void>((resolve) => {
                    finish = resolve;
                });
                const run: Played = { el: this.dataset[`name`], keyframes, duration: options.duration, finish: () => finish(), cancelled: false };
                played.push(run);
                return { finished, cancel: () => (run.cancelled = true) } as unknown as Animation;
            },
        });
        jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockImplementation(function (this: HTMLElement) {
            return heightOf(this);
        });
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            return topOf(this);
        });
        jest.spyOn(HTMLElement.prototype, `offsetParent`, `get`).mockReturnValue(null);
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
            const top = topOf(this as HTMLElement);
            return { left: 0, top, right: 100, bottom: top, width: 100, height: 0, x: 0, y: top, toJSON: () => ({}) };
        });
    });
    afterEach(() => {
        Reflect.deleteProperty(Element.prototype, `animate`);
        jest.restoreAllMocks();
        unstubAllGlobals();
        document.body.innerHTML = ``;
    });

    const lane = (): HTMLElement => {
        document.body.innerHTML = `<section data-lane="finished"><div data-box>${[1, 2, 3, 4].map((at) => `<div data-fold-unit data-name="card ${at}"></div>`).join(``)}<div data-routines data-name="routines"></div></div></section>`;
        return document.querySelector<HTMLElement>(`[data-box]`)!;
    };
    // Room above the corner for `cards` of them, over the routines and the list's own padding.
    const lines = (cards: number) => ({ full: cards * 100 + 200 + 10, slim: 2_000 });
    const cut = (box: HTMLElement, cards: number, seen: ReadonlySet<HTMLElement> = new Set()) => cutCards(box, lines(cards), false, false, seen);
    const out = (box: HTMLElement): string[] =>
        [...box.querySelectorAll<HTMLElement>(`[data-fold-unit]`)]
            .filter((unit) => unit.style.display === `none`)
            .map((unit) => unit.dataset[`name`]!);
    const moves = () => played.map(({ el, keyframes, duration }) => ({ el, from: keyframes[0], to: keyframes.at(-1), duration }));
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it(`takes out what no frame has drawn at once, and moves nothing`, () => {
        const box = lane();
        const { cut: folded, seen } = cut(box, 3);
        expect([folded, out(box), played]).toEqual([1, [`card 4`], []]);
        // Read again with nothing changed.
        cut(box, 3, seen);
        expect(played).toEqual([]);
    });

    it(`fades a card where it stood while the routines slide up over it`, async () => {
        const box = lane();
        const { seen } = cut(box, 3);
        cut(box, 2, seen);

        const card = box.querySelector<HTMLElement>(`[data-name="card 3"]`)!;
        expect([card.style.position, card.style.top, card.style.pointerEvents]).toEqual([`absolute`, `200px`, `none`]);
        expect(moves()).toEqual([
            { el: `card 3`, from: { opacity: 0 }, to: { opacity: 0 }, duration: FOLD_MS / 2 },
            { el: `routines`, from: { translate: `0 100px` }, to: { translate: `0 0` }, duration: FOLD_MS },
        ]);
        played[0]!.finish();
        await flush();
        expect([out(box), card.style.position, card.style.top]).toEqual([[`card 3`, `card 4`], ``, ``]);
    });

    it(`goes on with a fade it is read again during, and turns round a card it gives back`, async () => {
        const box = lane();
        const first = cut(box, 3);
        const second = cut(box, 2, first.seen);
        played.length = 0;
        const card = box.querySelector<HTMLElement>(`[data-name="card 3"]`)!;

        const third = cut(box, 2, second.seen);
        expect([played.length, card.style.position]).toEqual([0, `absolute`]);

        card.style.opacity = `0.4`;
        cut(box, 3, third.seen);
        expect(played.find(({ el }) => el === `card 3`)?.keyframes).toEqual([{ opacity: 0.4 }, { opacity: 1 }]);
        expect([card.style.display, card.style.position]).toEqual([``, ``]);
        // The fade it was on ends without taking it out again.
        await flush();
        expect(out(box)).toEqual([`card 4`]);
    });

    it(`puts back a card still fading when every card is shown`, () => {
        const box = lane();
        const { seen } = cut(box, 3);
        cut(box, 2, seen);
        showCards(box);
        expect([...box.querySelectorAll<HTMLElement>(`[data-fold-unit]`)].map((unit) => [unit.style.display, unit.style.position])).toEqual(
            Array.from({ length: 4 }, () => [``, ``]),
        );
    });

    it(`does not count a card on its way off the lane, so the next takes its place at once`, () => {
        const box = lane();
        const { seen } = cut(box, 2);
        const first = box.querySelector<HTMLElement>(`[data-name="card 1"]`)!;
        first.classList.add(`lane-leave-active`);
        first.style.position = `absolute`;
        cut(box, 2, seen);
        expect(out(box)).toEqual([`card 4`]);
    });

    // A <Fold> says where it will stop (`data-folds-to`); drawn, it is only passing.
    it(`cuts for the height the routines, or a card's own notices, are on their way to, and for no fold in a tray`, () => {
        const room = (into: string, fold: string): string[] => {
            const box = lane();
            box.querySelector(`[data-name="${into}"]`)!.innerHTML = fold;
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
        expect([out(box), played]).toEqual([[`card 3`, `card 4`], []]);
    });
});
