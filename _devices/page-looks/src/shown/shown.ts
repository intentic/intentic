// WHETHER A PASSWORD CAN BE READ ON A PAGE NOW, for a computer that keeps pictures of its screen and is to keep none of that
// (Intentic OS, `ic os past`). A field for a password shows dots; what makes one readable is that the page turns it into an
// ordinary field, or that a page of Intentic's says it shows a secret.

/** What a page of Intentic's says it by, on an element that was there before the secret: @intentic/ui's useShownSecret puts
 *  it on the page's root. */
const SAYS = `data-shows-secret`;
// The one it asks for to sign in is a password whatever the field is. `new-password` is not looked at: sites give it to
// ordinary fields, so that the browser suggests nothing there.
const READ = `[${SAYS}], input[autocomplete~="current-password"]:not([type="password"])`;

const isField = (of: Node): of is HTMLInputElement => of.nodeName === `INPUT`;

/** Says each change of it. Answers how to have it said again, for an ear that came later. */
export const watchShown = (page: Document, says: (shown: boolean) => void): (() => void) => {
    // The fields that were for a password and are none now.
    const turned = new Set<HTMLInputElement>();
    let shown = false;

    const turn = (now: boolean): void => {
        if (now === shown) {
            return;
        }
        shown = now;
        says(now);
        // A form that goes takes its fields with it, and only while there is one is every change of the page looked at.
        goes.disconnect();
        if (now) {
            goes.observe(page, { childList: true, subtree: true });
        }
    };
    const look = (): void => {
        for (const field of turned) {
            if (!field.isConnected || field.type === `password`) {
                turned.delete(field);
            }
        }
        turn(page.visibilityState !== `hidden` && (turned.size > 0 || page.querySelector(READ) !== null));
    };
    const goes = new MutationObserver(look);

    new MutationObserver((changes) => {
        for (const { target, attributeName, oldValue } of changes) {
            if (attributeName === `type` && oldValue?.toLowerCase() === `password` && isField(target)) {
                turned.add(target);
            }
        }
        look();
    }).observe(page, { subtree: true, attributes: true, attributeFilter: [`type`, SAYS], attributeOldValue: true });
    page.addEventListener(`visibilitychange`, look);
    // A frame that is taken out of its page, and a page that is left; either may come back as it was.
    page.defaultView?.addEventListener(`pagehide`, () => turn(false));
    page.defaultView?.addEventListener(`pageshow`, look);
    // A page that puts another field in the place of the first does it at a press.
    page.addEventListener(`click`, () => setTimeout(look), { capture: true, passive: true });
    look();
    return () => says(shown);
};
