import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { useSearchOptions } from "../../../models/workspace/search/useSearchOptions";
import { mounting } from "../../../testing/mounting";
import type { ExplorerSearchBox } from "./useExplorerSearch";

const { default: ExplorerSearchBar } = await import("./ExplorerSearchBar.vue");
const mount = mounting();

it(`brings the pattern switches and the files to include with Text, and Esc clears the query back to Name`, async () => {
    const filter = ref(`needle`);
    const scope = ref<"name" | "text">(`name`);
    const search: ExplorerSearchBox = {
        filter,
        scope,
        contentMode: computed(() => scope.value === `text`),
        options: useSearchOptions(),
        clear: () => {
            filter.value = ``;
            scope.value = `name`;
        },
        results: { searching: computed(() => false), pending: computed(() => false) },
    };
    const el = mount(ExplorerSearchBar, { search }, { plugins: [(app) => app.use(PrimeVue)] });
    const drawn = () => [el.querySelectorAll(`input`).length, el.querySelectorAll(`[aria-pressed]`).length];
    const byName = drawn();
    scope.value = `text`;
    await nextTick();
    const byText = drawn();
    el.querySelector(`input`)?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }));
    await nextTick();

    expect([byName, byText, filter.value, scope.value]).toEqual([[1, 0], [2, 3], ``, `name`]);
});
