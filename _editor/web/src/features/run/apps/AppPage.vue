<!-- ONE APP'S PAGE, in Get apps' place: its mark, what it is and who makes it, the builds that exist with the version
     and size of the one asked about; where another sandbox of the reader's has it, one row to copy that one, sign-in and all;
     then "Where it can run", a row for every place (AppPlaceRow) with the way it would
     run there and the one press it takes; then what a run in a sandbox showed, with its date and pictures. The page's one
     accent is a strip's press where one waits on the reader, else Install on the place Get apps was answering for, else on
     the first that can take it. -->
<script setup lang="ts">
import type { AppFit, AppListing, AppPlace, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { Button, EmptyState, Icon, Row, RowGroup, SandboxLogo, Section, SkeletonRows } from "@intentic/ui";
import { formatBytes, formatDate } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import AppMark from "./AppMark.vue";
import AppPlaceRow from "./AppPlaceRow.vue";
import { copyAppLink, useAppsElsewhere } from "./appsElsewhere";
import { OS_GLYPHS, osName } from "./appWords";
import { listingSetUp, WINDOWS_APPS_LISTING } from "../../../workbench/views/listedViews";
import { checkedFit, downloadSize, lacksWindows, placeRows, recommendedPlace, rowAsks } from "./nativeApps";

const t = useT();

const { state, listing, wanted } = defineProps<{
    /** Undefined while the catalog is read. */
    state: AppsState | undefined;
    /** Undefined when no source offers that id (an old link). */
    listing: AppListing | undefined;
    /** The place Get apps was answering for. */
    wanted: AppPlace | undefined;
    /** Debian's list is still being read for an id the catalog does not have. */
    reading?: boolean;
    /** Why that read failed, in place of "isn't in the catalog". */
    missing?: string;
}>();

const rows = computed(() => (state === undefined || listing === undefined ? [] : placeRows(state, listing.id)));

const elsewhere = useAppsElsewhere(computed(() => state));
const there = computed(() =>
    listing === undefined ? undefined : elsewhere.value.find(({ app }) => app.listing === listing.id || app.name.toLocaleLowerCase() === listing.name.toLocaleLowerCase()),
);

// The way each place's row shows, once the reader picked one other than the source's.
const picks = ref<Record<AppPlace, string | undefined>>({});
const pickedFit = (place: AppPlace): AppFit | undefined => {
    const fits = rows.value.find((row) => row.place.place === place)?.fits ?? [];
    return fits.find((fit) => `${fit.source}:${fit.build}` === picks.value[place]) ?? fits[0];
};
// One accent on the page: a strip that waits on the reader keeps it, else Install (or Open, once it is there) where it
// was asked for.
const recommended = computed(() => (rows.value.some((row) => rowAsks(row, pickedFit(row.place.place))) ? undefined : recommendedPlace(rows.value, wanted)));

// The head's facts: the builds there are, the version where a copy is installed, the download for the place asked about.
const version = computed(() => {
    const versioned = rows.value.filter((row) => row.installed?.version !== undefined);
    return (versioned.find((row) => row.place.place === wanted) ?? versioned[0])?.installed?.version;
});
const size = computed(() => (state === undefined || listing === undefined ? undefined : downloadSize(state, listing.id, wanted ?? recommended.value)));

// What a run in a sandbox showed: the way the sandbox's row shows, when that one was run, else any run on record.
const checked = computed((): AppFit | undefined => {
    if (state === undefined || listing === undefined) {
        return undefined;
    }
    const shown = pickedFit(`sandbox`);
    return shown !== undefined && (shown.checked !== undefined || shown.shots.length > 0) ? shown : checkedFit(state, listing.id);
});
const checkedOn = computed(() => {
    const run = checked.value?.checked;
    if (run === undefined) {
        return undefined;
    }
    const at = Date.parse(run.at);
    return t(`run.apps.checkedOn`, { on: run.on, date: Number.isNaN(at) ? run.at : formatDate(at) });
});
</script>

<template>
    <div class="flex flex-col gap-7">
        <RowGroup v-if="reading || state === undefined">
            <template #label><span class="skeleton inline-block h-2 w-24 align-middle" /></template>
            <SkeletonRows :rows="3" description control />
        </RowGroup>

        <EmptyState v-else-if="listing === undefined" size="page" :title="missing ?? t(`run.apps.notListed`)" />

        <template v-else>
            <div class="flex items-center gap-4">
                <AppMark :inset="rows.some((row) => row.fits.some((fit) => fit.archive !== undefined))" :mark="listing.mark" :name="listing.name" :size="56" />
                <div class="flex min-w-0 flex-col gap-1.5">
                    <p class="text-sm text-content">
                        {{ listing.publisher === undefined ? listing.summary : t(`run.apps.byPublisher`, { summary: listing.summary, publisher: listing.publisher }) }}
                    </p>
                    <p class="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted">
                        <span v-for="build in listing.builds" :key="build" class="flex items-baseline gap-1">
                            <Icon :name="OS_GLYPHS[build]" />{{ osName(build) }}
                        </span>
                        <span v-if="version !== undefined" class="tabular-nums">{{ version }}</span>
                        <span v-if="size !== undefined" class="tabular-nums">{{ formatBytes(size) }}</span>
                    </p>
                </div>
            </div>

            <RowGroup v-if="there">
                <Row :title="t(`run.apps.inSandboxSignedIn`, { name: there.from.name })" data-app-elsewhere>
                    <template #lead><SandboxLogo :image="there.from.image ?? null" :name="there.from.name" :size="20" /></template>
                    <template #control>
                        <Button :as="RouterLink" :to="copyAppLink(there)" tier="boring" size="small" :label="t(`run.apps.copyHere`)" />
                    </template>
                </Row>
            </RowGroup>

            <RowGroup :label="t(`run.apps.whereItCanRun`)">
                <AppPlaceRow
                    v-for="row in rows"
                    :key="row.place.place"
                    v-model:pick="picks[row.place.place]"
                    :row="row"
                    :listing="listing"
                    :recommended="row.place.place === recommended"
                    :windows="lacksWindows(state, row.place.place) ? listingSetUp(WINDOWS_APPS_LISTING) : undefined"
                />
            </RowGroup>

            <Section v-if="checked !== undefined" :label="t(`run.apps.checkedInSandbox`)">
                <template v-if="checkedOn !== undefined" #info>
                    <span class="text-xs text-muted">{{ checkedOn }}</span>
                </template>
                <div v-if="checked.shots.length > 0" class="flex flex-wrap items-start gap-2">
                    <img
                        v-for="(shot, index) in checked.shots"
                        :key="index"
                        :src="shot"
                        :alt="t(`run.apps.shotAlt`, { name: listing.name, number: index + 1 })"
                        class="block max-h-80 max-w-full rounded-lg border border-line object-contain"
                        loading="lazy"
                    />
                </div>
            </Section>
        </template>
    </div>
</template>
