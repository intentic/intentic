/* HOW FAR A DOCUMENT IS READ: the part at the top of the view and how much of that is above it, so the same words are there
   again whatever the width of the window has made of their lines. */

/** How much of its room a part leaves free above it: at the very start of a part, its first line is what is read. */
const HEAD = 24;

type Box = Pick<Element, `getBoundingClientRect`>;

export const readTo = (parts: ArrayLike<Box>, view: Box & { readonly scrollTop: number }): number => {
    if (view.scrollTop <= 0) {
        return 0;
    }
    const top = view.getBoundingClientRect().top + HEAD;
    for (let at = 0; at < parts.length; at += 1) {
        const box = parts[at]?.getBoundingClientRect();
        if (box !== undefined && box.bottom > top) {
            return at + Math.min(1, Math.max(0, top - box.top) / Math.max(1, box.height));
        }
    }
    return parts.length;
};

/** Where `view` is to be scrolled to for `at` to be at its top. */
export const placeAt = (parts: ArrayLike<Box>, view: Box & { readonly scrollTop: number }, at: number): number => {
    const box = parts[Math.min(parts.length - 1, Math.floor(at))]?.getBoundingClientRect();
    if (box === undefined) {
        return 0;
    }
    const within = at >= parts.length ? 1 : at - Math.floor(at);
    return Math.max(0, view.scrollTop + box.top - view.getBoundingClientRect().top + within * box.height - HEAD);
};
