import { coversOf, coversOver, overlaps } from "./coverOf";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

// happy-dom lays nothing out: a surface says its own size.
const surface = (id: string, style = ``, size = 100): HTMLElement => {
    const element = document.createElement(`div`);
    element.id = id;
    element.style.cssText = style;
    element.getBoundingClientRect = () => new DOMRect(0, 0, size, size);
    return element;
};

afterEach(() => document.body.replaceChildren());

it(`says two boxes overlap only where they share more than an edge`, () => {
    expect(overlaps(box(0, 0, 10, 10), box(5, 5, 20, 20))).toBe(true);
    expect(overlaps(box(0, 0, 10, 10), box(10, 0, 20, 10))).toBe(false);
    expect(overlaps(box(0, 0, 10, 10), box(0, 11, 10, 20))).toBe(false);
});

it(`finds what the page draws over itself: a menu on the body, a tooltip, a list marked in place, and not the app`, () => {
    const app = surface(`app`);
    const list = surface(`list`);
    list.dataset[`overPage`] = ``;
    app.append(list);
    const tip = surface(`tip`);
    tip.className = `ui-tooltip`;
    tip.style.pointerEvents = `none`;
    document.body.append(app, surface(`menu`), tip, surface(`shut`, ``, 0), surface(`hidden`, `visibility: hidden`));
    expect(coversOf(document).map((found) => found.id)).toEqual([`menu`, `tip`, `list`]);
});

it(`counts a lane that lets presses through by what stands in it`, () => {
    const lane = surface(`lane`, `pointer-events: none`);
    lane.append(surface(`toast`, `pointer-events: auto`));
    document.body.append(lane);
    expect(coversOf(document).map((found) => found.id)).toEqual([`toast`]);
});

const at = (id: string, x: number, y: number, width: number, height: number, style = ``): HTMLElement => {
    const element = surface(id, style);
    element.getBoundingClientRect = () => new DOMRect(x, y, width, height);
    return element;
};

it(`counts a list opened out of a menu beside the menu it hangs off`, () => {
    const menu = at(`menu`, 0, 0, 100, 100);
    const own = document.createElement(`ul`);
    own.getBoundingClientRect = () => new DOMRect(2, 2, 96, 96);
    const nested = document.createElement(`ul`);
    nested.id = `nested`;
    nested.getBoundingClientRect = () => new DOMRect(100, 20, 100, 60);
    menu.append(own, nested);
    document.body.append(menu);
    expect(coversOf(document).map((found) => found.id)).toEqual([`menu`, `nested`]);
});

it(`looks past what closed and is only kept to be seen`, () => {
    const card = surface(`card`);
    card.dataset[`leaving`] = ``;
    document.body.append(card, surface(`menu`));
    expect(coversOf(document).map((found) => found.id)).toEqual([`menu`]);
});

const stage = box(0, 100, 1000, 700);

it(`cuts the page along what lies over it, corners and all, and leaves what is beside it alone`, () => {
    const menu = at(`menu`, 40, 80, 200, 300, `border-top-left-radius: 8px`);
    expect(coversOver(stage, [menu, at(`above`, 0, 0, 200, 100)])).toMatchObject({ whole: false, cuts: [{ x: 40, y: 80, width: 200, height: 300, round: 8 }] });
});

it(`rounds the hole as the plate that fills a square anchor is rounded, and by nothing smaller in it`, () => {
    const anchor = at(`anchor`, 40, 80, 200, 300);
    anchor.append(at(`plate`, 40, 80, 200, 300, `border-top-left-radius: 13px`));
    const plain = at(`plain`, 400, 80, 200, 300);
    plain.append(at(`row`, 410, 90, 180, 30, `border-top-left-radius: 9px`));
    expect(coversOver(stage, [anchor, plain]).cuts.map(({ round }) => round)).toEqual([13, 0]);
});

it(`takes a dialog's shade for the whole of it`, () => {
    expect(coversOver(stage, [at(`shade`, 0, 0, 1000, 700)]).whole).toBe(true);
    expect(coversOver(stage, [at(`panel`, 0, 0, 1000, 500)]).whole).toBe(false);
});
