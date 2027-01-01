<!-- GET APPS, in the lanes' place: what the reader already has in another sandbox of theirs, to be copied with its sign-in
     (AppsElsewhere.vue), then every program a source offers, on shelves by kind, each tile answering for one place
     (the sandbox or a computer, picked under "For") how it would run there or why it cannot. A search that finds nothing
     offers what is left: an agent to find and install it, or an installer from this computer. In the sandbox, a search
     also lists Debian's other apps with a window, behind these shelves. A source that could not
     answer is one quiet line; the rest of the catalog stands. -->
<script setup lang="ts">
import { type AppCategory, type AppPlaceInfo, type AppsState, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { type AgentRunChoice, Button, EmptyState, Icon, SearchBar, Section, SegmentedControl, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { RouterLink } from "vue-router";
import { canInstall } from "../../../models/install/installAsk";
import { INSTALLER_TYPES } from "../../../models/install/installers";
import { listingSetUp, WINDOWS_APPS_LISTING } from "../../../workbench/views/listedViews";
import CatalogGrid from "../../../components/catalog/CatalogGrid.vue";
import CatalogSkeleton from "../../../components/catalog/CatalogSkeleton.vue";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import AppsElsewhere from "./AppsElsewhere.vue";
import { useAppsElsewhere } from "./appsElsewhere";
import AppTile from "./AppTile.vue";
import { APPS_ROUTE } from "./appsRoute";
import { archiveProblemWords, blockWords, OS_GLYPHS } from "./appWords";
import { withHit } from "./debianArchive";
import { acceptedFiles, lacksWindows, matcher, shelvesOf, tileAnswer } from "./nativeApps";
import { APP_PRESSES, pressKey } from "./useNativeApps";
import { DEBIAN_ARCHIVE } from "./useDebianArchive";

const t = useT();

const { state, place } = defineProps<{
    /** Undefined while the catalog is read. */
    state: AppsState | undefined;
    /** The place the tiles answer for. */
    place: AppPlaceInfo | undefined;
}>();

const apps = inject(APPS_ROUTE)!;
const presses = inject(APP_PRESSES)!;
const debian = inject(DEBIAN_ARCHIVE)!;

const search = computed({ get: () => apps.search.value, set: (words: string) => (apps.search.value = words) });
const debianHits = computed(() => (place?.place === SANDBOX_PLACE ? debian.view.value.hits : []));
// An installed Debian app may also be in the dock's state. Show its search result just once.
const shelves = computed(() => {
    const found = new Set(debianHits.value.map((hit) => hit.listing.id));
    return state === undefined ? [] : shelvesOf(state.listings.filter((listing) => !found.has(listing.id)), search.value);
});
const debianCount = computed(() => t(`run.apps.debianCount`, { shown: debianHits.value.length, total: debian.view.value.total }));
const debianLine = computed(() => {
    if (place?.place !== SANDBOX_PLACE) {
        return undefined;
    }
    if (debian.view.value.pending) {
        return t(`run.apps.debianListReading`);
    }
    const problem = debian.view.value.problem;
    return problem === undefined ? undefined : archiveProblemWords(problem);
});
const there = useAppsElsewhere(computed(() => state));
// A copy goes into the sandbox, so not while the tiles answer for a computer.
const elsewhere = computed(() => {
    const says = matcher(search.value);
    return place?.place === SANDBOX_PLACE ? there.value.filter(({ app, from }) => says(app.name, from.name)) : [];
});
const nothingFound = computed(
    () => state !== undefined && shelves.value.length === 0 && elsewhere.value.length === 0 && debianHits.value.length === 0 && !debian.view.value.pending && debian.view.value.problem === undefined && search.value.trim() !== ``,
);
const failed = computed(() => (state?.sources ?? []).filter((source) => source.problem !== undefined));

// Each shelf's name, by its own literal key.
const shelfName = (category: AppCategory): string => {
    switch (category) {
        case `chat`:
            return t(`run.apps.shelfChat`);
        case `office`:
            return t(`run.apps.shelfOffice`);
        case `design`:
            return t(`run.apps.shelfDesign`);
        case `media`:
            return t(`run.apps.shelfMedia`);
        case `tools`:
            return t(`run.apps.shelfTools`);
        case `games`:
            return t(`run.apps.shelfGames`);
        case `other`:
            return t(`run.apps.shelfOther`);
    }
};

// The places, each with its OS's glyph, since that decides which builds can run; one taking no press says why.
const placeOptions = computed(() =>
    (state?.places ?? []).map((info) => ({
        value: info.place,
        label: info.label,
        icon: OS_GLYPHS[info.os],
        title: info.block === undefined ? undefined : blockWords(info.block),
    })),
);
const forPlace = computed({ get: () => place?.place ?? ``, set: (next: string) => apps.setFor(next) });

/* ---- Not in the catalog ---------------------------------------------------------------------------------------- */

const picker = ref<HTMLInputElement>();
// A phone has no installer to hand over: what it can install from a file is on the computer the file is on.
const { mobile } = useDevice();
// With a sheet to say what can be done with one, whichever it is.
const accept = computed(() => [...new Set([...acceptedFiles(state), ...(canInstall.value ? INSTALLER_TYPES : [])])].join(`,`));
const askAgent = (run: AgentRunChoice | undefined): void => {
    if (place !== undefined) {
        presses.askInstall(search.value.trim(), place, run);
    }
};
const picked = (event: Event): void => {
    const input = event.target instanceof HTMLInputElement ? event.target : undefined;
    const file = input?.files?.[0];
    if (file !== undefined && place !== undefined) {
        presses.installFile(file, place.place);
    }
    // Cleared, so picking the same file again is a change again.
    if (input !== undefined) {
        input.value = ``;
    }
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SearchBar v-model="search" variant="field" clearable class="min-w-56 flex-1" :placeholder="t(`run.apps.find`)" :aria-label="t(`run.apps.find`)" />
            <span v-if="placeOptions.length > 1" class="flex min-w-0 items-baseline gap-2">
                <span class="text-xs text-muted">{{ t(`run.apps.for`) }}</span>
                <SegmentedControl v-model="forPlace" wrap :options="placeOptions" :aria-label="t(`run.apps.forLabel`)" />
            </span>
            <RouterLink v-if="state !== undefined && lacksWindows(state, place?.place)" :to="listingSetUp(WINDOWS_APPS_LISTING)" :class="ui.textButton({ size: `xs` })">{{ t(`run.apps.addWindows`) }}</RouterLink>
        </div>

        <p v-for="source in failed" :key="source.source" class="flex items-baseline gap-1.5 text-xs text-muted">
            <Icon name="exclamation-triangle" class="text-warning" />
            <span>{{ t(`run.apps.sourceFailed`, { source: source.label, problem: source.problem ?? `` }) }}</span>
        </p>
        <p v-if="debianLine !== undefined && debianHits.length === 0" class="flex items-baseline gap-1.5 text-xs text-muted">
            <Icon v-if="debian.view.value.problem !== undefined" name="exclamation-triangle" class="text-warning" />
            <span>{{ debianLine }}</span>
        </p>

        <CatalogSkeleton v-if="state === undefined" />
        <AppsElsewhere v-if="elsewhere.length > 0" :apps="elsewhere" :searching="search.trim() !== ``" />

        <Section v-for="shelf in shelves" :key="shelf.category" :label="shelfName(shelf.category)">
            <CatalogGrid>
                <AppTile
                    v-for="listing in shelf.listings"
                    :key="listing.id"
                    :listing="listing"
                    :answer="tileAnswer(state!, listing, place!)"
                    :place-os="place?.os ?? `linux`"
                    @click="apps.openApp(listing.id)"
                />
            </CatalogGrid>
        </Section>

        <Section v-if="state !== undefined && place !== undefined && debianHits.length > 0" :label="t(`run.apps.fromDebian`)">
            <template #info>
                <span class="text-xs tabular-nums text-muted" role="status">{{ debianCount }}</span>
            </template>
            <CatalogGrid roomy>
                <AppTile
                    v-for="found in debianHits"
                    :key="found.listing.id"
                    :listing="found.listing"
                    :answer="tileAnswer(withHit(state, found), found.listing, place)"
                    :place-os="place.os"
                    @click="apps.openApp(found.listing.id)"
                />
            </CatalogGrid>
            <div v-if="debianHits.length < debian.view.value.total" class="flex flex-wrap items-center justify-center gap-2 pt-3">
                <span v-if="debianLine !== undefined" role="status" class="text-xs text-muted">{{ debianLine }}</span>
                <Button tier="boring" size="small" :loading="debian.view.value.pending" :label="t(`run.apps.debianMore`)" @click="debian.more()" />
            </div>
        </Section>

        <EmptyState
            v-if="nothingFound"
            size="page"
            class="py-10"
            :title="t(`run.apps.notInCatalog`, { name: search.trim() })"
        >
            <template #actions>
                <StartAgentButton tier="accent" :label="t(`run.apps.askAgentInstall`)" @run="askAgent" />
                <Button
                    v-if="accept !== `` && !mobile"
                    tier="boring"
                    size="small"
                    :label="t(`run.apps.installFromFile`)"
                    :loading="place !== undefined && presses.pending(pressKey.file(place.place))"
                    @click="picker?.click()"
                />
                <input ref="picker" type="file" class="hidden" :accept="accept" @change="picked" />
            </template>
        </EmptyState>
    </div>
</template>
