import { computed, type ComputedRef, type FunctionalComponent, h, provide, type WritableComputedRef } from "vue";
import { useHubHead } from "../../workbench/hub/hubHead";
import DetailSwitch from "./DetailSwitch.vue";
import { type AdvancedAnchors, type DetailLevel, PAGE_DETAIL, storedDetail } from "./detailLevel";

// ONE SIMPLE | ADVANCED SWITCH FOR A WHOLE PAGE (2026-12-19). A settings page adopts it by calling `usePageDetail` in its
// own setup: the page gets one level, kept in this browser under its name; every section under it that asks
// `useDetailLevel` follows it, and their own switches draw nothing; and the switch itself is drawn beside the page's
// title, through the hub's head (workbench/hub/hubHead.ts). A page drawn outside a hub gets `hosted: false` and draws
// `<DetailSwitch v-model="level" page />` near its own title.

export interface PageDetailModel {
    readonly level: WritableComputedRef<DetailLevel>;
    readonly advanced: ComputedRef<boolean>;
    /** A hub draws the switch beside the page's title; false: the page draws it. */
    readonly hosted: boolean;
    /** Opens Advanced for this visit without storing it: a link named something only Advanced draws. */
    readonly land: () => void;
}

/**
 * The page's one switch. `page` names where its level is kept; `label` names the page for a screen reader; `anchors`
 * are the `data-setting` ids only Advanced draws (or a test for them), which a search answer landing on opens Advanced
 * for that visit.
 */
export const usePageDetail = (page: string, label: () => string, anchors: AdvancedAnchors = []): PageDetailModel => {
    const detail = storedDetail(`page:${page}`, anchors);
    provide(PAGE_DETAIL, detail);
    const Controls: FunctionalComponent = () =>
        h(DetailSwitch, {
            modelValue: detail.level.value,
            "onUpdate:modelValue": (next: DetailLevel) => {
                detail.level.value = next;
            },
            label: label(),
            page: true,
        });
    const hosted = useHubHead(Controls);
    return { level: detail.level, advanced: computed(() => detail.level.value === `advanced`), hosted, land: detail.land };
};
