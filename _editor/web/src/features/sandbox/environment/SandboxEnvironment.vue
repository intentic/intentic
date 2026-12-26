<script setup lang="ts">
import { Await, ui } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import EnginesCard from "./EnginesCard.vue";
import EnvironmentCard from "./EnvironmentCard.vue";
import EnvironmentOverlayOutline from "./EnvironmentOverlayOutline.vue";
import ExportCard from "../access/ExportCard.vue";
import ImportCard from "../access/ImportCard.vue";
import StateCopyCard from "./StateCopyCard.vue";
import { useT } from "@intentic/ui/i18n";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The Sandbox hub's Environment tab: what this sandbox is (overlay, engines), then moving it. Moving is split by
// direction (out/in), not by artifact, since each artifact is a choice inside a direction rather than its own card.
// The overlay sits above both, since a bundle's last step is the rebuild it hands you.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is what the sandbox has and what waits
// for a yes, and each engine's version with its update; Advanced adds the recipe itself, where each engine takes its
// versions from and the way back, the copy of its conversations a computer may keep, and moving the sandbox out or in. A
// link to the Publish row ("no repository to push this work to") lands on the way out, so it opens Advanced for the visit.

const t = useT();
const detail = usePageDetail(`environment`, () => t(`sandbox.words.environment`), [`environment-state-copy`, `environment-export`, `environment-import`]);
const { advanced, level } = detail;
const route = useRoute();
watch(
    () => route.hash,
    (hash) => {
        if (hash === `#${PUBLISH_ANCHOR}`) {
            detail.land();
        }
    },
    { immediate: true },
);

const { proposal, pending, applied, loaded, nixProfile } = useEnvironment();
const empty = computed(() => !proposal.value && !pending.value && !applied.value && !nixProfile.value);
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.words.environment`)" />
        </div>
        <!-- The card draws nothing until the overlay is read, and the empty-state sentence must not speak for an unread one:
             both wait as they last looked in this sandbox, as a card's shape before either has been seen. -->
        <Await
            :of="loaded"
            :imprint="advanced ? `sandbox.environment.overlay.advanced` : `sandbox.environment.overlay`"
            :label="t(`sandbox.sandboxEnvironment.readingSandboxsEnvironment`)"
        >
            <EnvironmentCard />
            <div v-if="empty" :class="ui.emptyState('py-10')">{{ t(`sandbox.sandboxEnvironment.noEnvironmentChangesYet`) }}</div>
            <!-- Until it has been seen once: the card an applied environment draws, the same outline the wait for this page's
                 code draws (EnvironmentOverlayOutline.vue, in EnvironmentOutline.vue). -->
            <template #fallback>
                <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxEnvironment.readingSandboxsEnvironment`)">
                    <EnvironmentOverlayOutline />
                </div>
            </template>
        </Await>

        <!-- The environment row sits below the overlay and separates installed from available states. -->
        <EnginesCard />

        <!-- Of the two ways to move it, out is drawn first: that's the one an owner reaches for while still holding this sandbox. -->
        <template v-if="advanced">
            <StateCopyCard />
            <ExportCard />
            <ImportCard />
        </template>
    </div>
</template>
