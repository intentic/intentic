import "@intentic/testing/dom";
import { glide } from "./titleGlide";

// Where a title sets off from as it comes, and goes back to: the place of the prompt's own first line, while that is near.
const placed = (at: { readonly left: number; readonly top: number; readonly pad: string }): HTMLElement => {
    const words = document.createElement(`div`);
    words.className = `chat-prompt-text`;
    words.style.paddingTop = at.pad;
    words.getBoundingClientRect = () => new DOMRect(at.left, at.top, 0, 0);
    document.body.append(words);
    return words;
};
const setsOff = (prompt: { left: number; top: number; pad: string }): string[] => {
    const track = document.createElement(`div`);
    const line = document.createElement(`div`);
    line.className = `chat-title-line`;
    line.append(placed({ left: 60, top: 6, pad: `4px` }));
    track.append(line);
    document.body.append(track);
    glide(track, placed(prompt));
    expect(line.style.transition).toBe(``);
    return [`x`, `y`, `ink`].map((name) => line.style.getPropertyValue(`--glide-${name}`));
};

it(`travels by the first line of words, solid, from a prompt rolled up apart from it`, () => {
    expect(setsOff({ left: 104, top: 44, pad: `10px` })).toEqual([`44px`, `44px`, `1`]);
});

it(`fades in where it stands over the prompt's own line, or after a jump that left the prompt far off`, () => {
    expect(setsOff({ left: 60, top: 0, pad: `10px` })).toEqual([`0px`, `0px`, `0`]);
    expect(setsOff({ left: 104, top: -900, pad: `10px` })).toEqual([`0px`, `0px`, `0`]);
});
