import { coversOf, overlaps } from "./coverOf";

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

it(`finds what the page draws over itself: a menu on the body, a list marked in place, and not the app or a tooltip`, () => {
    const app = surface(`app`);
    const list = surface(`list`);
    list.dataset[`overPage`] = ``;
    app.append(list);
    const tip = surface(`tip`);
    tip.className = `ui-tooltip`;
    document.body.append(app, surface(`menu`), tip, surface(`shut`, ``, 0), surface(`hidden`, `visibility: hidden`));
    expect(coversOf(document).map((found) => found.id)).toEqual([`menu`, `list`]);
});

it(`counts a lane that lets presses through by what stands in it`, () => {
    const lane = surface(`lane`, `pointer-events: none`);
    lane.append(surface(`toast`, `pointer-events: auto`));
    document.body.append(lane);
    expect(coversOf(document).map((found) => found.id)).toEqual([`toast`]);
});
