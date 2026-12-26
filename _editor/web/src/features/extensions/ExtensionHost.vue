<script setup lang="ts">
import { allLoaded } from "@intentic/extension-api";
import { Button, EmptyState, provideSplitArea } from "@intentic/ui";
import { extensionTitleOf } from "@intentic/extension-manifest";
import { computed, ref, watch, watchEffect } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { useExtensions } from "../../models/extensions/useExtensions";
import { usePanels } from "../../models/extensions/usePanels";
import { detectActivations } from "../../workbench/views/registry";
import { extensionsLoaded } from "../../workbench/views/extensionStatuses";
import ExtensionView from "../../core-views/ExtensionView.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page, routeSegment } from "../../lib/routes/links";
import { splitAreaOf } from "../../workbench/area/areaPlaces";
import { useInboxPlaces } from "../inbox/inboxArea";

const t = useT();

/* Hosts one extension activation (/ext/:ext/:key?): re-runs the registry's detection over the live repo facts and capability manifest. */

const route = useRoute();
const router = useRouter();
const { panels, loaded: panelsRead } = usePanels();
const { capabilities, loaded: capabilitiesRead } = useCapabilities();
const { extensions } = useExtensions();

const ext = computed(() => String(route.params[`ext`]));
// A singleton view links to /ext/<id> with no key segment (extensionPath drops the redundant key === id); resolve the
// absent segment back to the view id, the same value the builder collapsed.
const key = computed(() => (route.params[`key`] ? String(route.params[`key`]) : ext.value));

// The area this view is a page of (the Inbox and its sources' boards), docked beside the rail by the view's <SplitView> on
// every one of its pages alike (workbench/area/).
provideSplitArea(splitAreaOf(useInboxPlaces(() => ({ view: ext.value, key: key.value }))));

const disabledOwner = computed(() =>
    extensions.value.find((extension) => !extension.enabled && (extension.manifest.contributes?.views ?? []).some((view) => view.id === ext.value)),
);

const found = computed(() =>
    detectActivations(panels.value, capabilities.value).find(
        ({ extension, activation }) => extension.id === ext.value && activation.key === key.value,
    ),
);

// The repos and capabilities views are detected from, as one read. Only its answer, with every extension run, can say a
// view is not here: before that a view not found yet is only late (the rail's own test for a missing tile, ShellDesktop's
// railSettled), and a read that failed is said as a failure, never as "nothing here" about a view it could not look for.
const facts = computed(() => allLoaded([panelsRead.value, capabilitiesRead.value]));
const factsFailed = computed(() => (facts.value.state === `failed` ? facts.value : undefined));
const settled = computed(() => extensionsLoaded.value && facts.value.state === `ready`);
// Named from the address before the activation is found, the same name ExtensionView defaults to after, so the
// remembered page is drawn from the first frame of the wait to the view's own.
const imprint = computed(() => `ext:${ext.value}/${key.value}`);

// Settled, read, and still nobody's view: not a wait, not a failure, not an extension switched off.
const gone = computed(() => settled.value && !found.value && !disabledOwner.value && !factsFailed.value);
// The view this address names, in the sandbox it names, once it was on screen: a view that goes while it is looked at
// (its repo removed) says so in place rather than moving the reader off it.
const identity = computed(() => `${routeSegment(route) ?? ``}/${ext.value}/${key.value}`);
const shownAt = ref<string>();
watchEffect(() => {
    if (found.value) {
        shownAt.value = identity.value;
    }
});
// ARRIVING ON A VIEW THAT IS NOT THERE LANDS ON THE BOARD (2026-12-14). A switch along the rail keeps the section on
// screen (models/sandbox/sandboxScreen.ts `sameViewIn`), and an extension's view is the one section the other sandbox
// may not have; a stale link is the same arrival. "Nothing here" is a dead end the reader has to click out of, so the
// address is replaced with the sandbox's Agents board, in the same frame, the page held as a wait until it lands.
const leaving = computed(() => gone.value && shownAt.value !== identity.value);
watch(
    leaving,
    (leave) => {
        if (leave) {
            void router.replace(here(page.agents(), route));
        }
    },
    { immediate: true },
);
</script>

<template>
    <!-- Mounted through the whole wait, found or not yet, so its placeholder is one wait rather than two that each
         restart their reveal delay. -->
    <ExtensionView
        v-if="found || leaving || (!settled && !disabledOwner && !factsFailed)"
        :extension="found?.extension"
        :activation="found?.activation"
        :imprint="imprint"
        :waiting="!settled || leaving"
    />
    <EmptyState v-else-if="factsFailed" tone="danger" :title="t(`extensions.extensionHost.couldntFindViews`)" :line="factsFailed.error" class="h-full">
        <template v-if="factsFailed.retry" #actions>
            <Button size="small" tier="accent" :label="t(`ui.action.tryAgain`)" @click="factsFailed.retry()" />
        </template>
    </EmptyState>
    <EmptyState
        v-else-if="disabledOwner"
        icon="extensions"
        :title="t(`extensions.extensionHost.switchedOff`, { manifest: extensionTitleOf(disabledOwner.manifest) })"
        class="h-full"
    >
        <template #actions>
            <Button
                :as="RouterLink"
                :to="here(page.sandboxSettings(`extensions`, { query: { view: `installed` } }))"
                size="small"
                tier="accent"
                :label="t(`extensions.extensionHost.turnBackOnIn`)"
            />
        </template>
    </EmptyState>
    <EmptyState v-else :title="t(`extensions.extensionHost.nothingHereViewsContent`)" class="h-full" />
</template>
