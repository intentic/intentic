import { scrollBox } from "../laneBox";

// A lane's header is outside its scrollport. Inheriting the stacked board's header pin here dropped a hovered card's
// toolbar 2rem into the card as soon as its lane moved off the top.
it.each([false, true])(`pins a hovered card's bar to its own lane's clip (scrolled: %s)`, (scrolled) => {
    expect(scrollBox(scrolled)).toContain(`[--card-bar-pin:0px]`);
});

it.each([false, true])(`clips the cards at the header without cutting the native scrollbar (scrolled: %s)`, (scrolled) => {
    expect(scrollBox(scrolled)).toContain(`calc(100%_-_6px)_0`);
});
