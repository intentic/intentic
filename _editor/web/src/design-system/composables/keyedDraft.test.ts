import "@intentic/testing/dom";
import { useKeyedDraft } from "@intentic/ui";
import { effectScope, ref } from "vue";

/* What the memory and knowledge panes rely on and neither could pin (extensions have no runner for a kit composable either). */
it(`keeps one draft per selection, and forgets the one that is cleared`, () => {
    const selected = ref<string | undefined>(`a`);
    const scope = effectScope();
    const { draft, hasDraft } = scope.run(() => useKeyedDraft(selected))!;

    draft.value = `half a correction`;
    selected.value = `b`;
    expect(draft.value).toBeUndefined();

    draft.value = `another`;
    selected.value = `a`;
    expect(draft.value).toBe(`half a correction`);
    expect(hasDraft(`b`)).toBe(true);

    // `undefined` is "not editing", not "editing nothing": the key goes, so a picker stops saying "Unsaved".
    draft.value = undefined;
    expect(hasDraft(`a`)).toBe(false);

    scope.stop();
});
