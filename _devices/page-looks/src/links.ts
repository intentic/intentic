// A LINK OPENED BESIDE THE PAGE, with the middle button or Ctrl: behind it, as in every browser, and in front with Shift.
// The engines tell the app that a page asks for a tab and not how it was asked, so the press is heard here first.

type Link = HTMLAnchorElement | HTMLAreaElement;
const pressedOf = (event: MouseEvent): Link | undefined => {
    const link = event.composedPath().find((one): one is Link => one instanceof HTMLAnchorElement || one instanceof HTMLAreaElement);
    return link !== undefined && /^https?:$/.test(link.protocol) ? link : undefined;
};
const linkOf = (event: MouseEvent): string | undefined => pressedOf(event)?.href;

/** The link a press asks to be opened beside the page, once the page itself has left it alone. */
export const besideOf = (event: MouseEvent): { readonly url: string; readonly front: boolean } | undefined => {
    const beside = event.button === 1 || (event.button === 0 && (event.ctrlKey || event.metaKey));
    const url = event.isTrusted && !event.defaultPrevented && beside && !event.altKey ? linkOf(event) : undefined;
    return url === undefined ? undefined : { url, front: event.shiftKey };
};

/** The link to another site a press may be about to follow. */
export const awayOf = (event: MouseEvent): string | undefined => {
    const url = event.isTrusted && event.button === 0 ? linkOf(event) : undefined;
    return url === undefined || new URL(url).host === location.host ? undefined : url;
};

/** A link to another site that is about to be followed goes where `freed` says, once nobody else has a say in it. */
export const follow = (event: MouseEvent, freed: (url: string) => string): void => {
    const link = event.isTrusted && !event.defaultPrevented ? pressedOf(event) : undefined;
    const to = link === undefined || link.host === location.host ? undefined : freed(link.href);
    if (link !== undefined && to !== undefined && to !== link.href) {
        link.href = to;
    }
};

/** A link whose menu is asked for says what `passedOn` makes of it, for as long as the engine takes to read it: "Copy link" is
 *  the engine's own row, on Windows as much as in our Chromium, and copies what the link says at that moment. */
export const lend = (event: MouseEvent, passedOn: (url: string) => string): void => {
    const link = event.isTrusted && !event.defaultPrevented ? pressedOf(event) : undefined;
    const own = link?.getAttribute(`href`);
    const to = link === undefined ? undefined : passedOn(link.href);
    if (link === undefined || to === undefined || own === null || own === undefined || to === link.href) {
        return;
    }
    link.setAttribute(`href`, to);
    setTimeout(() => link.getAttribute(`href`) === to && link.setAttribute(`href`, own));
};

/** `toward` hears of a link to another site as it is pressed, which is a moment before the page leaves for it; `freed` says
 *  where a link goes in the end, and `passedOn` how it is copied. Listens each time what it answers is called, and never twice over. */
export const hearLinks = (
    open: (url: string, front: boolean) => void,
    toward: (url: string) => void,
    freed: (url: string) => string,
    passedOn: (url: string) => string,
): (() => void) => {
    const heard = (event: MouseEvent): void => {
        const beside = besideOf(event);
        if (beside !== undefined) {
            event.preventDefault();
            open(freed(beside.url), beside.front);
        } else {
            follow(event, freed);
        }
    };
    const asked = (event: MouseEvent): void => lend(event, passedOn);
    const pressed = (event: PointerEvent): void => {
        const url = awayOf(event);
        if (url !== undefined) {
            toward(freed(url));
        }
    };
    return () => {
        addEventListener(`pointerdown`, pressed, { capture: true, passive: true });
        addEventListener(`click`, heard);
        addEventListener(`auxclick`, heard);
        addEventListener(`contextmenu`, asked);
    };
};
