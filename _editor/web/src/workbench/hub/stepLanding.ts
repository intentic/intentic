import { inject, type Ref, watch } from "vue";
import { routeLocationKey } from "vue-router";
import { holdInPane } from "./settingAnchor";

// Drawn and on screen: a page may hold a step it has already drawn hidden behind its outline until every read answers
// (<Await>), and a hidden element takes neither a scroll nor focus. The test DOM has no such check and hides nothing.
const visible = (element: HTMLElement): boolean => element.checkVisibility?.() ?? true;

/**
 * Lands on a step an address names by its own anchor (`#sandbox-rebuild`, `#sandbox-update-action`): it is brought to the
 * middle of its pane and its button focused, or the step itself where it is a sentence. Watched rather than done once on
 * mount, since such a card draws only once its read answers, after the router's own scroll found nothing to scroll to.
 * Injected rather than `useRoute()`, which is typed as always there: the update card is also drawn where no page is.
 */
export const useStepLanding = (anchor: string, step: Ref<HTMLElement | undefined>): void => {
    const route = inject(routeLocationKey, undefined);
    let arrivedFor: string | undefined;
    watch(
        [() => route?.fullPath, step],
        ([path, element], _was, onCleanup) => {
            if (element === undefined || route?.hash !== `#${anchor}` || arrivedFor === path) {
                return;
            }
            const land = (): void => {
                arrivedFor = path;
                // A real action button, not the command's OS tabs or its copy button, which come first in a command lane.
                (element.querySelector<HTMLElement>(`.p-button:not([disabled])`) ?? element).focus({ preventScroll: true });
                holdInPane(element);
            };
            if (visible(element)) {
                land();
                return;
            }
            const shown = new ResizeObserver(() => {
                if (visible(element)) {
                    shown.disconnect();
                    land();
                }
            });
            shown.observe(element);
            onCleanup(() => shown.disconnect());
        },
        { immediate: true, flush: `post` },
    );
};
