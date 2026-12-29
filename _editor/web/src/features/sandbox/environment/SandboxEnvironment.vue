<script setup lang="ts">
import { Await, ui } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import EnginesCard from "./EnginesCard.vue";
import EnvironmentCard from "./EnvironmentCard.vue";
import EnvironmentHardware from "./EnvironmentHardware.vue";
import EnvironmentOverlayOutline from "./EnvironmentOverlayOutline.vue";
import CopyDoor from "../../../parts/copies/CopyDoor.vue";
import ExportCard from "../access/ExportCard.vue";
import StateCopyCard from "./StateCopyCard.vue";
import { useT } from "@intentic/ui/i18n";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The Sandbox hub's Environment tab: what this sandbox is (overlay, engines), then taking it out of here. Bringing things
// in from another sandbox, live or from a file, is a page opened from here (copy/SandboxCopy.vue): its door stands right
// under what the sandbox has, the list it adds to, and not at the foot, a screen of engines further down.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is what the sandbox has and what waits
// for a yes, and each engine's version with its update; Advanced adds the recipe itself, the hardware it needs (in Simple
// too once this computer lacks some), where each engine takes its versions from and the way back, the copy of its
// conversations a computer may keep, and moving the sandbox out. A link to the Publish row ("no repository to push this
// work to") lands on the way out, so it opens Advanced for the visit.

const t = useT();
const detail = usePageDetail(`environment`, () => t(`sandbox.words.environment`), [`environment-hardware`, `environment-state-copy`, `environment-export`]);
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

const { state, proposal, pending, applied, loaded, nixProfile } = useEnvironment();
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

        <EnvironmentHardware v-if="advanced || state?.hardware?.lacks.length" />

        <CopyDoor :advanced="advanced" />

        <!-- The environment row sits below the overlay and separates installed from available states. -->
        <EnginesCard />

        <template v-if="advanced">
            <StateCopyCard />
            <ExportCard />
        </template>
    </div>
</template>
