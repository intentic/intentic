import "@intentic/testing/dom";
import { readSeat, type Seat } from "./titleSeat";

// What a bubble is told of the title it turns into: how far in its sides go, and where the title is carried in from.
const boxed = (box: { left: number; right: number; top?: number; bottom?: number }, className = ``): HTMLElement => {
    const element = document.createElement(`div`);
    element.className = className;
    element.getBoundingClientRect = () => new DOMRect(box.left, box.top ?? 0, box.right - box.left, (box.bottom ?? 0) - (box.top ?? 0));
    return element;
};
const seat = (over: Partial<Seat> = {}): Seat => ({
    turn: boxed({ left: 0, right: 400, top: 100, bottom: 900 }),
    dock: boxed({ left: 60, right: 390, top: 110, bottom: 260 }),
    frame: boxed({ left: 60, right: 390, top: 130, bottom: 260 }),
    track: boxed({ left: 0, right: 400 }),
    surface: boxed({ left: 15, right: 320 }),
    ...over,
});
const told = ({ dock, track }: Seat): string[] => [
    dock.style.getPropertyValue(`--chat-dock-left`),
    dock.style.getPropertyValue(`--chat-dock-right`),
    track.style.getPropertyValue(`--chat-foot`),
];

it(`tells the bubble how far its sides are from the title's, and the title where the bubble ends`, () => {
    const here = seat();
    readSeat(here);
    expect(told(here)).toEqual([`-45px`, `70px`, `160px`]);
});

it(`seats a title of only pictures at the end of its row, with no bubble to bring there`, () => {
    const here = seat({ frame: null, surface: null });
    readSeat(here);
    expect(told(here)).toEqual([``, ``, `160px`]);
});

it(`keeps what it read while the title is open, which is wider than its line, or the chat is not on screen`, () => {
    const here = seat();
    readSeat(here);
    here.track.append(boxed({ left: 0, right: 0 }, `chat-prompt-open`));
    readSeat({ ...here, surface: boxed({ left: 0, right: 320 }) });
    readSeat({ ...here, frame: boxed({ left: 0, right: 0 }) });
    expect(told(here)).toEqual([`-45px`, `70px`, `160px`]);
});
