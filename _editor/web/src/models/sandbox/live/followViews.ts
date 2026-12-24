import { type MaybeRefOrGetter, onScopeDispose, shallowRef, type ShallowRef, toValue, watch } from "vue";

/**
 * What `views` yields for `id`, read while the calling component lives and started afresh, from `empty`, when `id`
 * changes; `undefined` reads nothing. The one before is ended by its signal, and nothing it still says is shown.
 */
export const followViews = <View>(
    id: MaybeRefOrGetter<string | undefined>,
    empty: View,
    views: (id: string, signal: AbortSignal) => AsyncIterable<View>,
): ShallowRef<View> => {
    const view = shallowRef(empty) as ShallowRef<View>;
    let run: AbortController | undefined;
    watch(
        () => toValue(id),
        async (followed) => {
            run?.abort();
            view.value = empty;
            if (followed === undefined) {
                return;
            }
            const { signal } = (run = new AbortController());
            for await (const next of views(followed, signal)) {
                if (signal.aborted) {
                    return;
                }
                view.value = next;
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => run?.abort());
    return view;
};
