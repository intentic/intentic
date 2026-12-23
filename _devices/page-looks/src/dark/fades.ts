// COLOURS ON THEIR WAY. A page may fade from one colour to the next, and what an element says of itself meanwhile is
// neither: read then, a page that is turning dark is still a light one.

const COLOUR = /color|fill|stroke|shadow/;

/** The fades of colours running on one element, or everywhere in a page. */
const fadesOf = (from: Element | Document | ShadowRoot): readonly CSSTransition[] =>
    from.getAnimations().filter((one): one is CSSTransition => one instanceof CSSTransition && COLOUR.test(one.transitionProperty));

/** An element's surface and ink, each as it will be once it is there. */
export const coloursOf = (element: Element): { readonly surface: string; readonly ink: string } => {
    const { backgroundColor, color } = getComputedStyle(element);
    const colours = { backgroundColor, color };
    for (const { effect } of fadesOf(element)) {
        const end = effect instanceof KeyframeEffect ? effect.getKeyframes().at(-1) : undefined;
        for (const which of [`backgroundColor`, `color`] as const) {
            const there = end?.[which];
            if (typeof there === `string` && there !== ``) {
                colours[which] = there;
            }
        }
    }
    return { surface: colours.backgroundColor, ink: colours.color };
};

/** A fade ended may start the next one, in an element that takes its colour from the first. */
const WITHIN = 4;

/** Puts every fading colour where it is going, so that a page changes all at once and no words are lost on the way. */
export const endFades = (roots: Iterable<Document | ShadowRoot>): void => {
    for (const root of roots) {
        for (let [fades, times] = [fadesOf(root), 0]; fades.length > 0 && times < WITHIN; fades = fadesOf(root), times += 1) {
            fades.forEach((fade) => fade.finish());
        }
    }
};
