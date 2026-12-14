import { footSwipe, REVEAL_PX } from "./footReveal";

describe(`the sandbox bar's swipe`, () => {
    it(`comes up for a finger drawn up from the board's foot, once it has gone far enough`, () => {
        expect(footSwipe(`foot`, 0, -4)).toBeUndefined();
        expect(footSwipe(`foot`, 2, -(REVEAL_PX - 1))).toBeUndefined();
        expect(footSwipe(`foot`, 2, -REVEAL_PX)).toBe(`open`);
    });

    it(`goes away for a finger drawn down on the bar`, () => {
        expect(footSwipe(`bar`, 0, REVEAL_PX - 1)).toBeUndefined();
        expect(footSwipe(`bar`, -3, REVEAL_PX)).toBe(`close`);
    });

    it(`leaves a sideways finger to the bar's own scroll, and a wrong-way one to the board`, () => {
        expect(footSwipe(`bar`, 40, 5)).toBe(`drop`);
        expect(footSwipe(`foot`, -40, -5)).toBe(`drop`);
        expect(footSwipe(`foot`, 0, 12)).toBe(`drop`);
        expect(footSwipe(`bar`, 0, -12)).toBe(`drop`);
    });
});
