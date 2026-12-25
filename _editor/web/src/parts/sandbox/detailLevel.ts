import { computed, inject, type InjectionKey, ref, watch, type WritableComputedRef } from "vue";
import { routeLocationKey } from "vue-router";
import { z } from "zod";
import { settingKey, storedJson, storeJson } from "@intentic/ui/storage";

// How much of a settings surface is drawn: `simple` is the few choices most readers make, `advanced` adds the tuning
// behind them (a Tools section's measurement tables and per-cleaner rows, a computer's every access switch). Kept in this
// browser, simple until asked: the first reader is deciding the broad answer, not tuning it.
//
// ONE SWITCH PER PAGE (2026-12-19). A page that adopts it (pageDetail.ts `usePageDetail`) has one Simple | Advanced
// switch beside its title, and every section on it follows that one: a section's own `useDetailLevel` answers the page's
// level, and its own `DetailSwitch` draws nothing. A section on a page that has not adopted it keeps a switch of its own,
// as every section had until then (a computer's access, drawn in a dialog).

export type DetailLevel = `simple` | `advanced`;

// The account's setting, kept across sign-out like the theme (@intentic/ui/storage).
const KEY = settingKey(`intentic:agent-tools-detail`);

// A stored map this build cannot read is dropped whole: the worst it costs is Simple again.
const StoredSchema = z.record(z.string(), z.enum([`simple`, `advanced`]));

// One map for every page and section, read once: every switch writes through it. A page's own level is kept under
// `page:<name>`, beside the sections' keys.
// allow(module-state): this browser's detail preferences, shared across sandboxes like the theme
const stored = ref<Record<string, DetailLevel>>(storedJson(KEY, StoredSchema) ?? {});

const write = (key: string, level: DetailLevel): void => {
    stored.value = { ...stored.value, [key]: level };
    storeJson(KEY, stored.value);
};

/** The page a section stands on, when that page has one switch for all of them (pageDetail.ts). */
export interface PageDetail {
    readonly level: WritableComputedRef<DetailLevel>;
    /** Opens Advanced for this visit, without storing it: a search answer landed on a card only Advanced draws. */
    readonly land: () => void;
}
export const PAGE_DETAIL: InjectionKey<PageDetail> = Symbol(`pageDetail`);

/** What only Advanced draws, by `data-setting` id or by a control's own anchor: a list, or a test for a page where nearly every card is one. */
export type AdvancedAnchors = readonly string[] | ((id: string) => boolean);

// A card is named `#setting-<id>`; a control with an anchor of its own (`#sandbox-update-action`) is named by that.
const NAMED = /^#(?:setting-)?(.+)$/;

// Calls `land` once the address names one of `anchors`, now or later. Injected rather than `useRoute()`,
// which is typed as always there: a section mounted with no router (a test, a design kit) has no address to land on.
const landOn = (anchors: AdvancedAnchors, land: () => void): void => {
    const route = inject(routeLocationKey, undefined);
    const advancedOnly = typeof anchors === `function` ? anchors : (id: string) => anchors.includes(id);
    watch(
        () => route?.hash,
        (hash) => {
            const id = NAMED.exec(hash ?? ``)?.[1];
            if (id !== undefined && advancedOnly(id)) {
                land();
            }
        },
        { immediate: true },
    );
};

/** A level stored under `key`, opened to Advanced for this visit while the address names one of `anchors`. */
export const storedDetail = (key: string, anchors: AdvancedAnchors = []): PageDetail => {
    const landed = ref(false);
    const land = (): void => {
        landed.value = true;
    };
    landOn(anchors, land);
    const level = computed<DetailLevel>({
        get: () => (landed.value ? `advanced` : (stored.value[key] ?? `simple`)),
        set: (next) => {
            landed.value = false;
            write(key, next);
        },
    });
    return { level, land };
};

/**
 * The detail level of one section. `anchors` are the `data-setting` ids that only Advanced draws: a search answer
 * landing on one (`#setting-<id>`) opens Advanced for this visit, so the card it names is there to land on. On a page
 * with one switch for all its sections, that switch's level, which the same landing opens.
 */
export const useDetailLevel = (section: string, anchors: readonly string[] = []): WritableComputedRef<DetailLevel> => {
    const page = inject(PAGE_DETAIL, undefined);
    if (page !== undefined) {
        landOn(anchors, page.land);
        return page.level;
    }
    return storedDetail(section, anchors).level;
};
