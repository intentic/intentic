// A TITLE TRAVELS BETWEEN THE PLACE ITS PROMPT ROLLED UP AT AND ITS OWN, where those are apart: with the chat's bar over the
// transcript (panel/line/barLine.css) the prompt rolls up under the bar and its title stands on it. Anywhere else the two are
// one place and it only fades. Two rects are read once as it comes or goes; the rest is chat.css, on the compositor.

// Further than this the prompt is not at its fold: the reader jumped here, and a title flying across the pane says nothing.
const REACH_PX = 80;
// Less than this is no travelling.
const APART_PX = 1;

/** Writes how far `prompt`, its words where it was sent, stands from the title in `track` (chat.css `.chat-title-enter-from`). */
export const glide = (track: Element, prompt: HTMLElement | null): void => {
    const line = track.querySelector<HTMLElement>(`.chat-title-line`);
    const words = line?.querySelector<HTMLElement>(`.chat-prompt-text`);
    // Turned round on its way, it goes back to where it set off from.
    if (!line || !words || prompt === null || (line.getAnimations?.().length ?? 0) > 0) {
        return;
    }
    // Reading a place settles the styles it is read in, and a title just drawn wears its transition already: what is written
    // here is where it sets off from, not somewhere to go first.
    line.style.transition = `none`;
    const [from, to] = [prompt.getBoundingClientRect(), words.getBoundingClientRect()];
    // By the first line of words, which the two share, not by their boxes: a title on the bar is padded less.
    const inset = (element: HTMLElement): number => Number.parseFloat(getComputedStyle(element).paddingTop) || 0;
    const [x, y] = [from.left - to.left, from.top + inset(prompt) - (to.top + inset(words))];
    const apart = Math.hypot(x, y);
    const travels = Math.abs(y) <= REACH_PX && apart > APART_PX;
    line.style.setProperty(`--glide-x`, `${travels ? x : 0}px`);
    line.style.setProperty(`--glide-y`, `${travels ? y : 0}px`);
    line.style.setProperty(`--glide-ink`, travels ? `1` : `0`);
    void line.offsetWidth;
    line.style.transition = ``;
};
