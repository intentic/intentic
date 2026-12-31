import { roomIn, scrollBox } from "../laneBox";

// A lane's header is outside its scrollport. Inheriting the stacked board's header pin here dropped a hovered card's
// toolbar 2rem into the card as soon as its lane moved off the top.
it.each([false, true])(`pins a hovered card's bar to its own lane's clip (scrolled: %s)`, (scrolled) => {
    expect(scrollBox(scrolled)).toContain(`[--card-bar-pin:0px]`);
});

it.each([false, true])(`clips the cards at the header without cutting the native scrollbar (scrolled: %s)`, (scrolled) => {
    expect(scrollBox(scrolled)).toContain(`calc(100%_-_6px)_0`);
});

// The board's own scroller keeps no gutter beside lanes in columns, so the bar's width is a lane box's to say: read off the
// scroller it came to nothing, and each lane's bar took its width out of the cards.
it(`reads the scrollbar's width off a lane that scrolls, not off the board`, () => {
    const sized = (outer: number, inner: number): HTMLElement => {
        const el = document.createElement(`div`);
        Object.defineProperties(el, { offsetWidth: { value: outer }, clientWidth: { value: inner } });
        return el;
    };
    const lanes = document.createElement(`div`);
    lanes.style.padding = `0 26px`;
    // The gap is a share of the board, which is all `column-gap` says of it: 40px here, by the columns drawn.
    lanes.style.columnGap = `3.1%`;
    lanes.style.gridTemplateColumns = `400px 400px`;
    Object.defineProperty(lanes, `clientWidth`, { value: 892 });
    // One lane cut to its corner, which draws no bar, beside one that scrolls.
    for (const box of [sized(400, 400), sized(428, 418)]) {
        box.setAttribute(`data-lane-box`, ``);
        lanes.append(box);
    }
    document.body.append(lanes);
    const { edge, inner } = roomIn(sized(900, 900), lanes);
    lanes.remove();
    expect(edge).toEqual({ reach: 18, pad: 8 });
    expect(inner).toEqual({ reach: 18, pad: 8 });
});
