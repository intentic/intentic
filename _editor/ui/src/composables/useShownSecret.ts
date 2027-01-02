import { onScopeDispose, watch } from "vue";

/* A SECRET ON THE SCREEN. Intentic OS can keep the last minutes of the screen for the agents its owner lets see it, and keeps
   nothing while a password can be read. A field that shows its dots says so by itself; what else shows a secret says it here
   (_devices/page-looks/src/shown/shown.ts hears it). */

const SAYS = `data-shows-secret`;
let showing = 0;

const count = (by: 1 | -1): void => {
    showing += by;
    document.documentElement.toggleAttribute(SAYS, showing > 0);
};

/** Says that a secret can be read for as long as `shown` is true and whoever asked is there. */
export function useShownSecret(shown: () => boolean): void {
    let said = false;
    const say = (now: boolean): void => {
        if (now !== said) {
            said = now;
            count(now ? 1 : -1);
        }
    };
    watch(shown, say, { immediate: true, flush: `sync` });
    onScopeDispose(() => say(false));
}
