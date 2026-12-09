import { computed, inject, ref, watch, type WritableComputedRef } from "vue";
import { routeLocationKey } from "vue-router";
import { z } from "zod";
import { settingKey, storedJson, storeJson } from "@intentic/ui/storage";

// How much of one settings section is drawn: `simple` is the few choices most readers make, `advanced` adds the tuning
// behind them (a Tools section's measurement tables and per-cleaner rows, a computer's every access switch). One choice
// per section, kept in this browser, so opening one section's detail does not unfold every other. Simple until asked:
// the first reader is deciding the broad answer, not tuning it.

export type DetailLevel = `simple` | `advanced`;

// The account's setting, kept across sign-out like the theme (@intentic/ui/storage).
const KEY = settingKey(`intentic:agent-tools-detail`);

// A stored map this build cannot read is dropped whole: the worst it costs is Simple again.
const StoredSchema = z.record(z.string(), z.enum([`simple`, `advanced`]));

// One map for the page, read once: every section's switch writes through it.
// allow(module-state): this browser's section detail preferences, shared across sandboxes like the theme
const stored = ref<Record<string, DetailLevel>>(storedJson(KEY, StoredSchema) ?? {});

const write = (section: string, level: DetailLevel): void => {
    stored.value = { ...stored.value, [section]: level };
    storeJson(KEY, stored.value);
};

/**
 * The detail level of one section. `anchors` are the `data-setting` ids that only Advanced draws: a search answer
 * landing on one (`#setting-<id>`) opens Advanced for this visit, so the card it names is there to land on.
 */
export const useDetailLevel = (section: string, anchors: readonly string[] = []): WritableComputedRef<DetailLevel> => {
    // Injected rather than `useRoute()`, which is typed as always there: a section mounted with no router (a test, a
    // design kit) has no address to land on, and is simply not landed on.
    const route = inject(routeLocationKey, undefined);
    const landed = ref(false);
    watch(
        () => route?.hash,
        (hash) => {
            if (anchors.some((id) => hash === `#setting-${id}`)) {
                landed.value = true;
            }
        },
        { immediate: true },
    );
    return computed<DetailLevel>({
        get: () => (landed.value ? `advanced` : (stored.value[section] ?? `simple`)),
        set: (level) => {
            landed.value = false;
            write(section, level);
        },
    });
};
