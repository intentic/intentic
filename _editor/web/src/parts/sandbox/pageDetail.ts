import { computed, type ComputedRef, type FunctionalComponent, h, inject, provide, type WritableComputedRef } from "vue";
import { useHubHead } from "../../workbench/hub/hubHead";
import DetailSwitch from "./DetailSwitch.vue";
import { type AdvancedAnchors, type DetailLevel, PAGE_DETAIL, storedDetail } from "./detailLevel";

// ONE SIMPLE | ADVANCED SWITCH FOR A WHOLE PAGE (2026-12-19). A settings page adopts it by calling `usePageDetail` in its
// own setup: the page gets one level, kept in this browser under its name; every section under it that asks
// `useDetailLevel` follows it, and their own switches draw nothing; and the switch itself is drawn beside the page's
// title, through the hub's head (workbench/hub/hubHead.ts). A page drawn outside a hub gets `hosted: false` and draws
// `<DetailSwitch v-model="level" page />` near its own title.
//
// ONE RULE ON EVERY PAGE THAT HAS ONE: Simple is the few answers most owners change; Advanced adds every other switch,
// tool and record. A page whose Advanced would add nothing for this reader (a member's Activity, a maker's Appearance)
// says so with `shown`, and no switch is drawn: a press that changes nothing on screen is not offered.

export interface PageDetailModel {
    readonly level: WritableComputedRef<DetailLevel>;
    readonly advanced: ComputedRef<boolean>;
    /** A hub draws the switch beside the page's title; false: the page draws it. */
    readonly hosted: boolean;
    /** Opens Advanced for this visit without storing it: a link named something only Advanced draws. */
    readonly land: () => void;
    /** Whether the switch is offered: false where Advanced would add nothing for this reader (`shown`). */
    readonly offered: ComputedRef<boolean>;
}

/**
 * The page's one switch. `page` names where its level is kept; `label` names the page for a screen reader; `anchors`
 * are the `data-setting` ids only Advanced draws (or a test for them), which a search answer landing on opens Advanced
 * for that visit.
 */
export const usePageDetail = (
    page: string,
    label: () => string,
    anchors: AdvancedAnchors = [],
    options: { readonly shown?: () => boolean } = {},
): PageDetailModel => {
    const detail = storedDetail(`page:${page}`, anchors);
    provide(PAGE_DETAIL, detail);
    const offered = computed(options.shown ?? (() => true));
    const Controls: FunctionalComponent = () =>
        offered.value
            ? h(DetailSwitch, {
                  modelValue: detail.level.value,
                  "onUpdate:modelValue": (next: DetailLevel) => {
                      detail.level.value = next;
                  },
                  label: label(),
                  page: true,
              })
            : null;
    const hosted = useHubHead(Controls);
    return { level: detail.level, advanced: computed(() => detail.level.value === `advanced`), hosted, land: detail.land, offered };
};

/**
 * Whether the page this part stands on is drawn Advanced: for a part deep in a page that adopted `usePageDetail`. A part
 * drawn with no such page around it (a test, the design kit, another page that embeds it) draws everything.
 */
export const usePageAdvanced = (): ComputedRef<boolean> => {
    const page = inject(PAGE_DETAIL, undefined);
    return computed(() => page === undefined || page.level.value === `advanced`);
};

/**
 * Turns the page this part stands on to Advanced, kept as its switch keeps it: for a press on a Simple summary of what
 * only Advanced lists (an access's "3 connections · 1 AI account"). With no such page around the part, everything is
 * drawn already and the press changes nothing.
 */
export const useOpenAdvanced = (): (() => void) => {
    const page = inject(PAGE_DETAIL, undefined);
    return () => {
        if (page !== undefined) {
            page.level.value = `advanced`;
        }
    };
};
