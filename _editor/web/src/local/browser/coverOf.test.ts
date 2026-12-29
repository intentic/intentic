import "@intentic/testing/dom";
import { coversOf, coversOver, overlaps } from "./coverOf";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

// happy-dom lays nothing out: a surface says its own place and size.
const surface = (id: string, style = ``, at: readonly [number, number, number, number] = [0, 0, 100, 100]): HTMLElement => {
    const element = document.createElement(`div`);
    element.id = id;
    element.style.cssText = style;
    element.getBoundingClientRect = () => new DOMRect(...at);
    return element;
};
const covers = (): string[] => coversOf(document).map(({ id }) => id);

afterEach(() => document.body.replaceChildren());

it(`says two boxes overlap only where they share more than an edge`, () => {
    expect([box(5, 5, 20, 20), box(10, 0, 20, 10), box(0, 11, 10, 20)].map((other) => overlaps(box(0, 0, 10, 10), other))).toEqual([
        true,
        false,
        false,
    ]);
});

it(`finds what the page draws over itself, and not the app, what is unseen, or what closed and is only kept to be seen`, () => {
    const app = surface(`app`);
    const list = surface(`list`);
    list.dataset[`overPage`] = ``;
    app.append(list);
    const tip = surface(`tip`, `pointer-events: none`);
    tip.className = `ui-tooltip`;
    const gone = surface(`gone`);
    gone.dataset[`leaving`] = ``;
    // A lane that lets presses through is only as big as what stands in it.
    const lane = surface(`lane`, `pointer-events: none`);
    lane.append(surface(`toast`, `pointer-events: auto`));
    document.body.append(app, surface(`menu`), tip, surface(`shut`, ``, [0, 0, 0, 0]), surface(`hidden`, `visibility: hidden`), gone, lane);
    expect(covers()).toEqual([`menu`, `tip`, `toast`, `list`]);
});

it(`counts a list opened out of a menu beside the menu it hangs off, and not the menu's own`, () => {
    const list = (id: string, at: readonly [number, number, number, number]) => {
        const element = surface(id, ``, at);
        element.role = `menu`;
        return element;
    };
    const menu = surface(`menu`);
    menu.append(list(`own`, [2, 2, 96, 96]), list(`nested`, [100, 20, 100, 60]));
    document.body.append(menu);
    expect(covers()).toEqual([`menu`, `nested`]);
});

const stage = box(0, 100, 1000, 700);

it(`cuts the page along what lies over it, rounded as the plate that fills it, and leaves what is beside it alone`, () => {
    const menu = surface(`menu`, `border-top-left-radius: 8px`, [40, 80, 200, 300]);
    const anchor = surface(`anchor`, ``, [40, 80, 200, 300]);
    anchor.append(surface(`plate`, `border-top-left-radius: 13px`, [40, 80, 200, 300]));
    const plain = surface(`plain`, ``, [400, 80, 200, 300]);
    plain.append(surface(`row`, `border-top-left-radius: 9px`, [410, 90, 180, 30]));
    const above = surface(`above`, ``, [0, 0, 200, 100]);
    document.body.append(menu, anchor, plain, above);
    const { whole, cuts } = coversOver(stage, [menu, anchor, plain, above]);
    expect(whole).toBe(false);
    expect(cuts[0]).toEqual({ x: 40, y: 80, width: 200, height: 300, round: 8 });
    expect(cuts.map(({ round }) => round)).toEqual([8, 13, 0]);
});

it(`takes a dialog's shade for the whole of it`, () => {
    expect(coversOver(stage, [surface(`shade`, ``, [0, 0, 1000, 700])]).whole).toBe(true);
    expect(coversOver(stage, [surface(`panel`, ``, [0, 0, 1000, 500])]).whole).toBe(false);
});
