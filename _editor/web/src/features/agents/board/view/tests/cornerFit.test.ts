import { barRoom } from "../cornerFit";

// Finished's scrollbar stands beside its cards, never in their column: what the box reaches past the lane is exactly the
// bar and what is left for the cards' shadows, so opening the lane changes no card's width.
it(`puts the bar in the board's padding and keeps the cards' width`, () => {
    expect(barRoom(10, 26)).toEqual({ reach: 18, pad: 8 });
    // A slim board's padding holds the bar and less of a shadow.
    expect(barRoom(10, 13)).toEqual({ reach: 13, pad: 3 });
    // An overlay bar takes no room.
    expect(barRoom(0, 26)).toEqual({ reach: 8, pad: 8 });
    for (const [bar, side] of [[10, 26], [10, 13], [10, 9], [0, 9]] as const) {
        const { reach, pad } = barRoom(bar, side);
        expect(reach - bar - pad).toBe(0);
    }
});
