import type { PageBar } from "@intentic/ui";
import { computed, effectScope, nextTick, onScopeDispose, readonly, ref, shallowRef, watch } from "vue";
import { nativeBarKept, nativeTakesBack, rememberBar, tellNative } from "./nativeApp";

// THE BAR THE ANDROID APP DRAWS OVER A PAGE, with its way back and the page's name: over a place opened from More or a
// sheet, and over a page opened from a conversation. A tab of the app's dock stands under none, and heads itself as in a
// browser. The app says whether one is up (`intenticEmbed.setBar`, `&bar=1` on a load), and is told the name its page's
// head goes by, which that head then does not draw (<PageHeader>, pageBack.ts `PageBar`). A screen that is a bar of its
// own, an open file's with its name and presses, or a dialog's with its name and its X, takes the app's down instead
// (`useOwnBar`).

interface Head {
    readonly name: () => string;
    readonly own: boolean;
}

const up = ref(nativeBarKept());
// In the order they were mounted: the page's own head before any inside it.
const heads = shallowRef<readonly Head[]>([]);

const stand = (head: Head): (() => void) => {
    heads.value = [...heads.value, head];
    return () => {
        heads.value = heads.value.filter((each) => each !== head);
    };
};

const said = computed(() => (up.value ? { title: heads.value[0]?.name() ?? ``, own: heads.value.some((head) => head.own) } : undefined));

const tell = (): void => {
    if (said.value !== undefined && nativeTakesBack()) {
        tellNative({ kind: `head`, ...said.value });
    }
};

/** Whether the app draws its bar over the page now. */
export const nativeBarUp = readonly(up);

/** The app raised its bar over the page, or took it down with the tab it showed next. */
export const setNativeBar = (on: boolean): void => {
    up.value = on;
    rememberBar(on);
};

/** What the kit's heads read (`providePageBar`, ShellMobile.vue). */
export const nativePageBar: PageBar = {
    up: computed(() => up.value),
    offer: (name) => {
        const head: Head = { name, own: false };
        return { held: computed(() => heads.value[0] === head), withdraw: stand(head) };
    },
};

/** A screen that heads itself whole, way out included: the app's bar goes while this scope lives, and `shown` says so. */
export const useOwnBar = (shown: () => boolean = () => true): void => {
    let gone: (() => void) | undefined;
    const fold = (): void => {
        gone?.();
        gone = undefined;
    };
    watch(
        shown,
        (now) => {
            fold();
            gone = now ? stand({ name: () => ``, own: true }) : undefined;
        },
        { immediate: true, flush: `sync` },
    );
    onScopeDispose(fold);
};

/** Tells the app the page's head as it changes; installed once, with the router's half (router/nativeHandoff.ts). */
export const installNativeBar = (): { readonly settled: () => void } => {
    effectScope(true).run(() => {
        watch(() => [said.value?.title, said.value?.own], tell, { flush: `post` });
    });
    // Said again once a page has drawn, changed or not: the app forgets the last page's name as it opens another.
    return { settled: () => void nextTick(tell) };
};
