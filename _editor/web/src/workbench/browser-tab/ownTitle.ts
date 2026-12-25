import { onScopeDispose, readonly, shallowRef, watch } from "vue";

const title = shallowRef<string>();

/** What the page on screen calls itself, over the name its route goes by; the shell writes it on the browser's tab. */
export const ownTitle = readonly(title);

/** Names the tab after what is shown for as long as this scope lives: a document is found by its title among the others. */
export const useOwnTitle = (said: () => string | undefined): void => {
    watch(said, (now) => (title.value = now), { immediate: true });
    onScopeDispose(() => (title.value = undefined));
};
