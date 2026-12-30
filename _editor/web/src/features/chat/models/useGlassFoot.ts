import { onScopeDispose, readonly, type Ref, ref, watch } from "vue";

/** The height of the footer lying over the model list, so the list can run on under its glass by as much. */
export const useGlassFoot = (): { readonly foot: Ref<HTMLElement | undefined>; readonly height: Readonly<Ref<number>> } => {
    const foot = ref<HTMLElement>();
    const height = ref(0);
    const resized = new ResizeObserver(() => {
        height.value = foot.value?.offsetHeight ?? 0;
    });
    watch(
        foot,
        (el) => {
            resized.disconnect();
            if (el !== undefined && el !== null) {
                height.value = el.offsetHeight;
                resized.observe(el);
            }
        },
        { flush: `post` },
    );
    onScopeDispose(() => resized.disconnect());
    return { foot, height: readonly(height) };
};
