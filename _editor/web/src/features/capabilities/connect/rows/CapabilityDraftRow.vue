<script setup lang="ts">
import { ROW_BLOCK_PAD, Row, useRowDensity } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { CapabilityMark } from "../../../../models/capabilities/tiles";
import ConnectionMark from "../../../../parts/capabilities/ConnectionMark.vue";

// A connection not added yet, drawn as the open row it will become: the same head and its form under one rule, at the
// top of the list where Add put it. Not a <DisclosureRow>: it has nothing to fold, and a stray press on its head must
// not close it and throw away what was typed. The head previews the name being typed into the form below, so what is
// being made is visible before it exists, and says when it is being made: the daemon lists it half way through, and
// this row stands for it until it works.

const t = useT();

const { name, connecting = false } = defineProps<{
    /** The name the connection will be saved under, as the form below repairs it; empty until there is one. */
    name: string;
    /** The tile's own mark, which its row starts from. */
    mark: CapabilityMark;
    /** Its save is running. */
    connecting?: boolean;
}>();

const tier = useRowDensity(() => undefined);
const state = computed(() => (connecting ? t(`capabilities.connectSteps.connecting`) : t(`capabilities.capabilityDraftRow.notAddedYet`)));
</script>

<template>
    <div data-capability-draft>
        <Row lead="face">
            <!-- Its mark, quiet, and a dot with no state yet, where a saved row shows whether it works. -->
            <template #lead="{ mark: size }">
                <ConnectionMark :mark="mark" :name="name" :size="size" :busy="connecting" :label="state" />
            </template>
            <template #title>
                <span v-if="name">{{ name }}</span>
                <span v-else class="text-muted">{{ t(`capabilities.capabilityDraftRow.newConnection`) }}</span>
            </template>
            <template #meta>{{ state }}</template>
        </Row>
        <div class="border-t border-line-subtle" :class="ROW_BLOCK_PAD[tier]">
            <slot />
        </div>
    </div>
</template>
