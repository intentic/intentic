<script setup lang="ts">
import { EmptyState } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import StandingGrants from "../StandingGrants.vue";
import { useStandingGrants } from "../useStandingGrants";
import ScreenBrowserSites from "./ScreenBrowserSites.vue";
import { hasScreenBrowser, useScreenBrowserAccess } from "./useScreenBrowserAccess";

// ACCESS ▸ ALLOWED: what conversations were allowed past their role or area, and the yeses that name no conversation,
// each taken back here. The Needs you inbox's Allowed tab until 2026-10-12, then the foot of the one Access page, where a
// yes nobody was looking for sat under nine other groups. A part of its own now, with its count on the tab, so a standing
// exception is seen without scrolling for it.
// (2026-12-08) Above them, for the owner alone, the sites agents may use in the browser this sandbox shows on the owner's
// screen: a standing yes too, and the place every refusal in that browser names. (2026-12-23) Only once there is such a
// browser: an empty list for one never opened told every owner that agents could not use "your browser".

const t = useT();
const { isOwner } = useTier();
const { conversations, ownerWide, unreadable } = useStandingGrants();
// A daemon from before the list has no route for it, and nothing to show.
// allow(compat-untagged): the browser-access routes ship after v1.443.0, in a release not yet tagged to name here
const browserSites = computed(() => isOwner.value && supportsRoute(`system.screenBrowserAccess`));
const { access } = useScreenBrowserAccess(browserSites);
const screenBrowser = computed(() => browserSites.value && hasScreenBrowser(access.value));
// The list draws nothing while nothing stands; the part says so instead of opening blank.
const empty = computed(
    () =>
        conversations.value.length === 0 &&
        ownerWide.value.length === 0 &&
        unreadable.value.length === 0 &&
        (!screenBrowser.value || (access.value?.sites.length ?? 0) === 0),
);
</script>

<template>
    <div class="flex flex-col gap-6">
        <ScreenBrowserSites v-if="screenBrowser" />
        <EmptyState v-if="empty" icon="shield" :title="t(`sandbox.sandboxAccess.allowedEmpty`)" :line="t(`sandbox.sandboxAccess.allowedEmptyLine`)" class="py-10" />
        <StandingGrants v-else />
    </div>
</template>
