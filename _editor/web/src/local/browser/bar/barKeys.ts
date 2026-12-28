import { isTypingTarget } from "@intentic/ui";
import type { LocalBrowserBarUnder } from "../../../app/environments/localHost";

/** Whether the person is writing on this page, in the address or anywhere else on it. A sandbox's page may ask for the
 *  keyboard in its field (the app's browser/bar.rs `wants_keys`), and never while this holds: no page has what is typed for
 *  the browser typed to it. */
export const isWritingHere = (): boolean => document.hasFocus() && isTypingTarget(document.activeElement);

/** Where `pressed` stands over the page drawn in `pane`, as parts of its width; none where they do not meet, as with a tab
 *  beside another that the bar is not over. */
export const underOf = (pressed: Element, pane: Element | null | undefined): LocalBrowserBarUnder | undefined => {
    const over = pane?.getBoundingClientRect();
    if (over === undefined || over.width === 0) {
        return undefined;
    }
    const { left, right } = pressed.getBoundingClientRect();
    const part = (at: number): number => Math.min(1, Math.max(0, (at - over.left) / over.width));
    return { from: part(left), to: part(right) };
};
