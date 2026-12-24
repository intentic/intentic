import { type CornerHold, holdCorner } from "../cornerHeight";

// The height Finished is cut to while Usage left stands under it: the panel draws the account of the chat beside it, so
// going between two routines on two accounts must not take a card out and put it back at every press.

const at = (height: number, by: string, lane = `4 cards`): CornerHold => ({ height, by, lane });

it(`makes room for a corner that grew, and gives nothing back because another chat is read`, () => {
    const short = holdCorner(undefined, at(300, `x-live`));
    const tall = holdCorner(short, at(372, `x-studio`));
    expect(tall.height).toBe(372);
    const back = holdCorner(tall, at(300, `x-live`));
    expect(back.height).toBe(372);
    expect(holdCorner(back, at(372, `x-studio`)).height).toBe(372);
    expect(holdCorner(back, at(410, `x-grow`)).height).toBe(410);
});

it(`gives the room back once the corner shrinks beside the same chat, or the lane itself changes`, () => {
    const tall = at(372, `x-studio`);
    expect(holdCorner(tall, at(300, `x-studio`)).height).toBe(300);
    expect(holdCorner(tall, at(300, `x-live`, `5 cards`)).height).toBe(300);
});

it(`reads a pixel or two as the same corner`, () => {
    const held = at(300, `x-live`);
    expect(holdCorner(held, at(302, `x-live`))).toBe(held);
    expect(holdCorner(held, at(298, `x-live`))).toBe(held);
});
